// Bounded I-JSON parser. Duplicate decoded property names must be rejected before JSON.parse loses them.
export class ProtocolError extends Error {
  constructor(code, message, path = '$') {
    super(`${message} (${path})`);
    this.name = 'ProtocolError';
    this.code = code;
    this.path = path;
  }
}

const utf8 = new TextEncoder();
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);
export function validUnicode(value, path = '$') {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new ProtocolError('UNICODE', 'Unpaired Unicode surrogate', path);
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new ProtocolError('UNICODE', 'Unpaired Unicode surrogate', path);
  }
}

export function assertJsonValue(value, { maxDepth = 24, maxNodes = 200000, maxStringBytes = 20000 } = {}) {
  let count = 0;
  const ancestors = new Set();
  function visit(item, path, depth) {
    if (++count > maxNodes || depth > maxDepth) throw new ProtocolError('LIMIT', 'JSON nesting or item limit exceeded', path);
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      validUnicode(item, path);
      if (utf8.encode(item).length > maxStringBytes) throw new ProtocolError('LIMIT', 'String exceeds the supported length', path);
      return;
    }
    if (typeof item === 'number') {
      if (!Number.isSafeInteger(item) || Object.is(item, -0)) throw new ProtocolError('NUMBER', 'Only safe integers, excluding negative zero, are supported', path);
      return;
    }
    if (typeof item !== 'object') throw new ProtocolError('TYPE', 'Unsupported JSON value', path);
    if (ancestors.has(item)) throw new ProtocolError('TYPE', 'Cyclic JSON value', path);
    const prototype = Object.getPrototypeOf(item);
    if (Array.isArray(item) && prototype !== Array.prototype) throw new ProtocolError('TYPE', 'Custom array prototypes are unsupported', path);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) throw new ProtocolError('TYPE', 'Only plain JSON objects are supported', path);
    if (Object.getOwnPropertySymbols(item).length) throw new ProtocolError('TYPE', 'Symbol keys are unsupported', path);
    ancestors.add(item);
    const descriptors = Object.getOwnPropertyDescriptors(item);
    if (Array.isArray(item)) {
      if (item.length > maxNodes) throw new ProtocolError('LIMIT', 'Array item limit exceeded', path);
      for (let i = 0; i < item.length; i++) {
        const d = descriptors[i];
        if (!d || !Object.hasOwn(d, 'value')) throw new ProtocolError('TYPE', 'Sparse arrays and accessors are unsupported', path);
        visit(d.value, `${path}[${i}]`, depth + 1);
      }
      if (Object.keys(item).some(key => !/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)) throw new ProtocolError('TYPE', 'Custom array properties are unsupported', path);
    } else {
      for (const [key, d] of Object.entries(descriptors)) {
        validUnicode(key, path);
        if (unsafeKeys.has(key) || key.length > 256) throw new ProtocolError('FIELD', 'Unsafe or oversized property name', path);
        if (!d.enumerable || !Object.hasOwn(d, 'value')) throw new ProtocolError('TYPE', 'Accessors and hidden properties are unsupported', path);
        visit(d.value, `${path}.${key}`, depth + 1);
      }
    }
    ancestors.delete(item);
  }
  visit(value, '$', 0);
  return value;
}

export function parseStrictJson(text, { maxBytes = 10 * 1024 * 1024, maxDepth = 24, maxNodes = 200000, maxStringBytes = 20000 } = {}) {
  if (typeof text !== 'string') throw new ProtocolError('TYPE', 'Import must be JSON text');
  if (text.length > maxBytes || utf8.encode(text).length > maxBytes) throw new ProtocolError('LIMIT', 'JSON exceeds the supported byte limit');
  let position = 0, count = 0;
  const fail = (message, code = 'JSON') => { throw new ProtocolError(code, message, `$@${position}`); };
  const whitespace = () => { while (/[\x20\t\r\n]/.test(text[position] || '\0')) position++; };
  function string() {
    const start = position++;
    while (position < text.length) {
      const c = text.charCodeAt(position++);
      if (c === 34) {
        let value;
        try { value = JSON.parse(text.slice(start, position)); } catch { fail('Invalid JSON string'); }
        validUnicode(value);
        if (utf8.encode(value).length > maxStringBytes) fail('String exceeds supported length', 'LIMIT');
        return value;
      }
      if (c < 32) fail('Unescaped control character');
      if (c === 92) {
        const escape = text[position++];
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(position, position + 4))) fail('Invalid Unicode escape');
          position += 4;
        } else if (!['"', '\\', '/', 'b', 'f', 'n', 'r', 't'].includes(escape)) fail('Invalid JSON escape');
      }
    }
    fail('Unterminated JSON string');
  }
  function value(depth) {
    if (++count > maxNodes || depth > maxDepth) fail('JSON nesting or item limit exceeded', 'LIMIT');
    whitespace();
    const c = text[position];
    if (c === '"') return string();
    if (c === '{') {
      position++; whitespace();
      const result = Object.create(null), seen = new Set();
      if (text[position] === '}') { position++; return result; }
      while (true) {
        whitespace();
        if (text[position] !== '"') fail('Object key must be a string');
        const key = string();
        if (seen.has(key)) fail('Duplicate JSON property', 'DUPLICATE_KEY');
        if (unsafeKeys.has(key) || key.length > 256) fail('Unsafe or oversized property name', 'FIELD');
        seen.add(key); whitespace();
        if (text[position++] !== ':') fail('Expected colon');
        result[key] = value(depth + 1); whitespace();
        const ending = text[position++];
        if (ending === '}') return result;
        if (ending !== ',') fail('Expected comma or closing object');
      }
    }
    if (c === '[') {
      position++; whitespace();
      const result = [];
      if (text[position] === ']') { position++; return result; }
      while (true) {
        result.push(value(depth + 1)); whitespace();
        const ending = text[position++];
        if (ending === ']') return result;
        if (ending !== ',') fail('Expected comma or closing array');
      }
    }
    for (const [word, result] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(word, position)) { position += word.length; return result; }
    }
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(position));
    if (match) {
      const token = match[0]; position += token.length;
      if (!/^-?(?:0|[1-9]\d*)$/.test(token) || token === '-0') fail('Only integer number literals are supported', 'NUMBER');
      const result = Number(token);
      if (!Number.isSafeInteger(result)) fail('Unsafe JSON integer', 'NUMBER');
      return result;
    }
    fail('Invalid JSON value');
  }
  const result = value(0); whitespace();
  if (position !== text.length) fail('Unexpected trailing JSON data');
  return result;
}
