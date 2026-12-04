import { createService } from '../lib/server/service.mjs';
import { createConfiguredStore } from '../lib/server/store.mjs';
import { createRpc } from '../lib/server/rpc.mjs';
import { DEVNET_GENESIS_HASH } from '../lib/solana.mjs';
import { strictJSON } from '../lib/server/json.mjs';
import { ServiceError, registryReason } from '../lib/server/errors.mjs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export { createService } from '../lib/server/service.mjs';
export const config = { api: { bodyParser: false }, maxDuration: 60, supportsResponseStreaming: true };
let servicePromise;
export async function configuredService(env = process.env) {
  let store = null, registryReasonCode = null;
  try { store = await createConfiguredStore(env); }
  catch (error) {
    registryReasonCode = registryReason(error, 'REGISTRY_INITIALIZATION_FAILED');
    console.warn(JSON.stringify({ event: 'milono.registry_unavailable', reason_code: registryReasonCode }));
  }
  const publicOrigin = env.MILONO_PUBLIC_ORIGIN || (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : 'http://127.0.0.1:6100');
  const origins = (env.MILONO_ALLOWED_ORIGINS || '').split(',').filter(Boolean);
  return createService({ store, registryReasonCode, publicOrigin, origins, bindingDomain: env.MILONO_BINDING_DOMAIN || null, rpc: createRpc({ url: env.MILONO_DEVNET_RPC_URL, expectedGenesisHash: DEVNET_GENESIS_HASH }) });
}
const BODY_LIMITS = { challenge: 4096, genesis: 128 * 1024, event: 128 * 1024, checkpoint: 4096, rpc: 8192 };
export async function sendJSON(res, status, value) {
  res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (status === 204) { res.end(); return; }
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.byteLength < 1024 * 1024) { res.end(bytes); return; }
  // Buffered Vercel responses stop at 4.5 MB. A large public archive is a real
  // streaming response; clients can keep using response.json() unchanged.
  res.flushHeaders?.();
  async function* chunks() { for (let offset = 0; offset < bytes.length; offset += 65536) yield bytes.subarray(offset, offset + 65536); }
  await pipeline(Readable.from(chunks()), res);
}
function rawUTF8(value) {
  if (typeof value === 'string') return value;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(value); }
  catch { throw new ServiceError(400, 'INVALID_UTF8', 'The JSON request must use valid UTF-8.'); }
}
async function readBody(req, maxBytes) {
  if (Number(req.headers?.['content-length'] || 0) > maxBytes) throw new ServiceError(413, 'INPUT_TOO_LARGE', 'Input exceeds the supported size.');
  if (!String(req.headers?.['content-type'] || '').toLowerCase().startsWith('application/json')) throw new ServiceError(415, 'JSON_REQUIRED', 'Send this request as application/json.');
  // Some local adapters have already read the raw text. Never silently accept a
  // pre-parsed object, which has lost duplicate-key evidence.
  // Vercel's optional helpers install a lazy JSON-parsing getter. Merely
  // reading req.body would discard duplicate-name evidence. Leave that getter
  // untouched and read the raw request/replayed stream instead. A deliberately
  // pre-parsed data property still fails closed.
  const descriptor = Object.getOwnPropertyDescriptor(req, 'body');
  const body = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  if (typeof body === 'string' || Buffer.isBuffer(body)) return strictJSON(rawUTF8(body), maxBytes);
  if (body !== undefined && body !== null) throw new ServiceError(400, 'RAW_JSON_REQUIRED', 'The request must preserve its original JSON bytes.');
  let size = 0; const chunks = [];
  // Node's async iterator may observe the original request's ended state after
  // platform helpers replay the body. The event interface is the supported
  // replay surface in @vercel/node (its readBody/restoreBody implementation).
  await new Promise((resolve, reject) => {
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      const data = Buffer.from(chunk); size += data.length;
      if (size > maxBytes) { settled = true; reject(new ServiceError(413, 'INPUT_TOO_LARGE', 'Input exceeds the supported size.')); return; }
      chunks.push(data);
    });
    req.on('end', () => { if (!settled) { settled = true; resolve(); } });
    req.on('error', () => { if (!settled) { settled = true; reject(new ServiceError(400, 'REQUEST_INTERRUPTED', 'The request body could not be read.')); } });
    req.on('aborted', () => { if (!settled) { settled = true; reject(new ServiceError(400, 'REQUEST_INTERRUPTED', 'The request body was interrupted.')); } });
  });
  return strictJSON(rawUTF8(Buffer.concat(chunks)), maxBytes);
}
export default async function handler(req, res) {
  const send = (status, value) => sendJSON(res, status, value);
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Vary', 'Origin');
  try {
    const service = await (servicePromise ||= configuredService());
    const origin = req.headers?.origin || null;
    if (origin && !service.allowedOrigins.has(origin)) throw new ServiceError(403, 'ORIGIN_FORBIDDEN', 'This origin is not allowed to submit archive operations.');
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); return send(204, null); }
    const url = new URL(req.url, 'http://localhost');
    for (const name of url.searchParams.keys()) if (!['op', 'id'].includes(name) || url.searchParams.getAll(name).length !== 1) throw new ServiceError(400, 'INVALID_QUERY', 'Invalid or duplicate request parameters.');
    const op = url.searchParams.get('op') || 'health';
    const body = req.method === 'POST' ? await readBody(req, BODY_LIMITS[op] || 4096) : null;
    const ip = process.env.VERCEL ? String(req.headers?.['x-forwarded-for'] || 'unknown').split(',')[0].trim() : req.socket?.remoteAddress || 'local';
    const answer = await service.handle({ method: req.method, op, body, query: Object.fromEntries(url.searchParams), origin, ip });
    return send(answer.status, answer.body);
  } catch (error) {
    if (res.headersSent) { res.destroy?.(); return; }
    return send(error instanceof ServiceError ? error.status : 503, { error: { code: error instanceof ServiceError ? error.code : 'SERVICE_UNAVAILABLE', message: error instanceof ServiceError ? error.message : 'Archive services are temporarily unavailable.' } });
  }
}
