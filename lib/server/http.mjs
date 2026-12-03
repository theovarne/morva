// Bound the stream while receiving it, not after response.text() has already
// allocated an arbitrarily large buffer. A controlled upstream can still fail.
export async function readLimitedText(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (declared > maxBytes) { await response.body?.cancel?.(); throw new Error('Upstream response limit'); }
  if (!response.body?.getReader) {
    const text = await response.text(); if (Buffer.byteLength(text) > maxBytes) throw new Error('Upstream response limit'); return text;
  }
  const reader = response.body.getReader(); let size = 0; const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > maxBytes) { await reader.cancel(); throw new Error('Upstream response limit'); }
      chunks.push(Buffer.from(value));
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } finally { reader.releaseLock(); }
}
