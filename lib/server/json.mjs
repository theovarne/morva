import { ServiceError } from './errors.mjs';

// JSON.parse alone silently accepts duplicate names. This bounded parser checks
// the actual JSON token stream before an object can reach the signature layer.
export function strictJSON(text, maxBytes = 10 * 1024 * 1024) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) throw new ServiceError(413, 'INPUT_TOO_LARGE', 'Input exceeds the supported size.');
  let at = 0, nodes = 0;
  const fail = () => { throw new ServiceError(400, 'INVALID_JSON', 'JSON contains invalid, duplicate, or unsupported fields.'); };
  const ws = () => { while (/[\t\n\r ]/.test(text[at] || '\0')) at++; };
  function string() {
    const start = at++;
    while (at < text.length) {
      const c = text[at++];
      if (c === '\\') { at++; continue; }
      if (c === '"') {
        let value; try { value = JSON.parse(text.slice(start, at)); } catch { fail(); }
        for (let i = 0; i < value.length; i++) {
          const n = value.charCodeAt(i);
          if (n >= 0xd800 && n <= 0xdbff) { if (++i >= value.length || value.charCodeAt(i) < 0xdc00 || value.charCodeAt(i) > 0xdfff) fail(); }
          else if (n >= 0xdc00 && n <= 0xdfff) fail();
        }
        return value;
      }
    }
    fail();
  }
  function value(depth = 0) {
    if (depth > 32 || ++nodes > 350000) fail();
    ws();
    if (text[at] === '"') return string();
    if (text[at] === '{') {
      at++; ws(); const out = {}, keys = new Set();
      if (text[at] === '}') { at++; return out; }
      while (at < text.length) {
        ws(); if (text[at] !== '"') fail(); const key = string();
        if (keys.has(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) fail();
        keys.add(key); ws(); if (text[at++] !== ':') fail(); out[key] = value(depth + 1); ws();
        const end = text[at++]; if (end === '}') return out; if (end !== ',') fail();
      }
      fail();
    }
    if (text[at] === '[') {
      at++; ws(); const out = []; if (text[at] === ']') { at++; return out; }
      while (at < text.length) { out.push(value(depth + 1)); ws(); const end = text[at++]; if (end === ']') return out; if (end !== ',') fail(); }
      fail();
    }
    for (const [token, v] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(token, at)) { at += token.length; return v; }
    }
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
    if (!m) fail(); at += m[0].length; const n = Number(m[0]);
    // All archive and RPC inputs in v1 use safe integers, no floating ambiguity.
    if (/[.eE]/.test(m[0]) || !Number.isSafeInteger(n) || Object.is(n, -0)) fail(); return n;
  }
  const out = value(); ws(); if (at !== text.length) fail(); return out;
}
