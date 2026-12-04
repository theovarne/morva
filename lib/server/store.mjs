import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ServiceError, unavailable } from './errors.mjs';
import { readLimitedText } from './http.mjs';

function collision() { throw new ServiceError(409, 'IDEMPOTENCY_CONFLICT', 'This submission identifier already belongs to different signed content.'); }
function result(specimen, receipt) { return { specimen, receipt }; }
const REDIS_FORMAT = 'milono.redis.specimen.v2';
function encodeSpecimen(specimen) {
  const { archive, ...metadata } = specimen;
  return { ...metadata, storage_format: REDIS_FORMAT, archive_json: JSON.stringify({ ...archive, checkpoints: [] }), checkpoints_json: archive.checkpoints.map(checkpoint => JSON.stringify(checkpoint)) };
}
function normalizeSpecimen(specimen) {
  if (specimen?.storage_format === REDIS_FORMAT) {
    const { storage_format, archive_json, checkpoints_json, ...metadata } = specimen;
    const archive = JSON.parse(archive_json);
    const emptyTable = checkpoints_json && typeof checkpoints_json === 'object' && !Array.isArray(checkpoints_json) && Object.keys(checkpoints_json).length === 0;
    if (!Array.isArray(checkpoints_json) && !emptyTable) throw new Error('Invalid registry attachment encoding');
    const attachments = Array.isArray(checkpoints_json) ? checkpoints_json : [];
    archive.checkpoints = attachments.map(text => JSON.parse(text));
    return normalizeSpecimen({ ...metadata, archive });
  }
  // Redis Lua cjson encodes an empty table as {}, even when it originated as
  // []. Restore only the schema's known attachment arrays at the boundary.
  if (specimen?.archive) for (const key of ['ownership_proofs', 'checkpoints']) {
    const value = specimen.archive[key];
    if (value && !Array.isArray(value) && Object.keys(value).length === 0) specimen.archive[key] = [];
  }
  return specimen;
}

// Shared transaction rules. SQLite calls this while holding BEGIN IMMEDIATE;
// the Redis implementation mirrors the same checks in a single EVAL below.
function transition(command, current, prior, challenge, collection) {
  if (prior) { if (prior.fingerprint !== command.fingerprint) collision(); return { duplicate: true }; }
  if (command.kind === 'genesis') {
    if (current) throw new ServiceError(409, 'SPECIMEN_EXISTS', 'This specimen already has a registered birth.');
    if (!challenge || challenge.used || challenge.expires_at_ms <= command.now || JSON.stringify(challenge.payload) !== JSON.stringify(command.challenge_payload)) throw new ServiceError(409, 'CHALLENGE_UNAVAILABLE', 'The ownership challenge has expired or was already used.');
    if (!collection || collection.used_by) throw new ServiceError(409, 'SOURCE_UNAVAILABLE', 'This source collection is unavailable or already registered.');
  } else {
    if (!current) throw new ServiceError(404, 'ARCHIVE_NOT_FOUND', 'No registered archive was found.');
    if (command.kind === 'event' && (current.head.record_hash !== command.expected_head || current.head.sequence + 1 !== command.specimen.head.sequence)) throw new ServiceError(409, 'HEAD_CONFLICT', 'The registered history changed. Reload the current head before signing another event.');
  }
  return { duplicate: false };
}

export async function createSQLiteStore(filename) {
  const { DatabaseSync } = await import('node:sqlite');
  const path = resolve(filename); await mkdir(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS quantum_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER);');
  const read = db.prepare('SELECT value, expires FROM quantum_kv WHERE key=?');
  const write = db.prepare('INSERT INTO quantum_kv(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires=excluded.expires');
  const key = (kind, id) => `${kind}:${id}`;
  const get = (kind, id, now = Date.now()) => { const row = read.get(key(kind, id)); return row && (!row.expires || row.expires > now) ? JSON.parse(row.value) : null; };
  const put = (kind, id, value, ttl = null, now = Date.now()) => write.run(key(kind, id), JSON.stringify(value), ttl ? now + ttl * 1000 : null);
  function transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const answer = fn(); db.exec('COMMIT'); return answer; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  return {
    kind: 'sqlite', available: true, path,
    async ping() { db.prepare('SELECT 1').get(); return true; },
    async get(kind, id) { return get(kind, id); },
    async put(kind, id, value, { ttlSeconds = null, nx = false } = {}) {
      return transaction(() => { if (nx && get(kind, id)) return false; put(kind, id, value, ttlSeconds); return true; });
    },
    async quota(id, limit, seconds, now = Date.now()) {
      return transaction(() => {
        const bucket = get('quota', id, now) || { count: 0, until: now + seconds * 1000 };
        if (bucket.count >= limit) return false;
        bucket.count++; put('quota', id, bucket, Math.max(1, Math.ceil((bucket.until - now) / 1000)), now); return true;
      });
    },
    async commit(command) {
      return transaction(() => {
        const current = get('specimen', command.id), prior = get('receipt', command.receipt.idempotency_key);
        const challenge = command.nonce ? get('challenge', command.nonce) : null;
        const collection = command.collection_id ? get('collection', command.collection_id) : null;
        const { duplicate } = transition(command, current, prior, challenge, collection);
        if (duplicate) return result(current, prior);
        let specimen = command.specimen;
        if (command.kind === 'checkpoint') {
          specimen = current;
          if (!specimen.archive.checkpoints.some(c => c.signature === command.checkpoint.signature)) specimen.archive.checkpoints.push(command.checkpoint);
        } else if (command.kind === 'event') {
          // Preserve checkpoint attachments added after the optimistic read.
          specimen.archive.checkpoints = current.archive.checkpoints;
        }
        if (specimen.archive.checkpoints.length > 512 || Buffer.byteLength(JSON.stringify(specimen.archive)) > 10 * 1024 * 1024) throw new ServiceError(413, 'ARCHIVE_LIMIT', 'This archive exceeds the supported attachment or file limit.');
        if (command.kind === 'genesis') {
          put('challenge', command.nonce, { ...challenge, used: true });
          put('collection', command.collection_id, { ...collection, used_by: command.id });
        }
        put('specimen', command.id, specimen); put('receipt', command.receipt.idempotency_key, command.receipt);
        return result(specimen, command.receipt);
      });
    },
    close() { db.close(); }
  };
}

// KEYS: specimen, receipt, challenge, collection. Never expires registered
// archives, receipts or consumed nonces. All condition checks precede writes.
export const COMMIT_LUA = `
local c=cjson.decode(ARGV[1])
local function read(k) local v=redis.call('GET',k); if v then return cjson.decode(v) end; return nil end
-- Never send signed JSON through cjson. Some compatible engines drop null
-- members and empty-array types. Only unsigned transaction metadata is decoded.
-- The lexical helpers preserve legacy JSON tokens exactly during migration.
local function white(s,i) while s:sub(i,i):match('%s') do i=i+1 end; return i end
local function finish(s,i)
 local ch=s:sub(i,i)
 if ch=='"' then
  i=i+1
  while i<=#s do local x=s:sub(i,i); if x=='\\\\' then i=i+2 elseif x=='"' then return i+1 else i=i+1 end end
 elseif ch=='{' or ch=='[' then
  local close=ch=='{' and '}' or ']'; i=white(s,i+1)
  while s:sub(i,i)~=close do
   if s:sub(i,i)==',' or s:sub(i,i)==':' then i=white(s,i+1) else local e=finish(s,i); if e<=i then error('invalid stored JSON') end; i=white(s,e) end
   if i>#s then error('invalid stored JSON') end
  end
  return i+1
 else
  while i<=#s and not s:sub(i,i):match('[%s,%]%}]') do i=i+1 end
  return i
 end
 error('invalid stored JSON')
end
local function member(s,name)
 if s:sub(1,1)~='{' then error('invalid stored JSON object') end
 local i=white(s,2)
 while s:sub(i,i)~='}' do
  local e=finish(s,i); if e<=i then error('invalid stored JSON member') end
  local key=cjson.decode(s:sub(i,e-1)); i=white(s,e)
  if s:sub(i,i)~=':' then error('invalid stored JSON') end
  local a=white(s,i+1); local b=finish(s,a); if b<=a then error('invalid stored JSON value') end
  if key==name then return s:sub(a,b-1),a,b end
  i=white(s,b); if s:sub(i,i)==',' then i=white(s,i+1) end
  if i>#s then error('invalid stored JSON object') end
 end
 error('missing stored JSON member')
end
local function array(s)
 if s:match('^%{%s*%}$') then return {} end
 if s:sub(1,1)~='[' then error('invalid stored attachment array') end
 local out={}; local i=white(s,2)
 while s:sub(i,i)~=']' do
  local e=finish(s,i); if e<=i then error('invalid stored attachment value') end
  table.insert(out,s:sub(i,e-1)); i=white(s,e)
  if s:sub(i,i)==',' then i=white(s,i+1) end
  if i>#s then error('invalid stored attachment array') end
 end
 return out
end
local function envelope(raw,value)
 if value.storage_format=='milono.redis.specimen.v2' then return value end
 local archive=member(raw,'archive'); local checkpoints,a,b=member(archive,'checkpoints')
 return {storage_format='milono.redis.specimen.v2',head=value.head,wallet=value.wallet,public_key=value.public_key,
  archive_json=archive:sub(1,a-1)..'[]'..archive:sub(b),checkpoints_json=array(checkpoints)}
end
local current_raw=redis.call('GET',KEYS[1]); local prior_raw=redis.call('GET',KEYS[2])
local current=current_raw and cjson.decode(current_raw) or nil
local prior=prior_raw and cjson.decode(prior_raw) or nil
if prior then
 if prior.fingerprint~=c.fingerprint then return cjson.encode({error='IDEMPOTENCY_CONFLICT'}) end
 return cjson.encode({specimen_json=current_raw,receipt_json=prior_raw})
end
local challenge=nil; local collection=nil
if c.kind=='genesis' then
 if current then return cjson.encode({error='SPECIMEN_EXISTS'}) end
 challenge=read(KEYS[3]); collection=read(KEYS[4])
 if not challenge or challenge.used or challenge.expires_at_ms<=c.now then return cjson.encode({error='CHALLENGE_UNAVAILABLE'}) end
 for k,v in pairs(c.challenge_payload) do if challenge.payload[k]~=v then return cjson.encode({error='CHALLENGE_UNAVAILABLE'}) end end
 if not collection or (collection.used_by~=nil and collection.used_by~=cjson.null) then return cjson.encode({error='SOURCE_UNAVAILABLE'}) end
else
 if not current then return cjson.encode({error='ARCHIVE_NOT_FOUND'}) end
 if c.kind=='event' and (current.head.record_hash~=c.expected_head or current.head.sequence+1~=c.specimen.head.sequence) then return cjson.encode({error='HEAD_CONFLICT'}) end
end
if current then current=envelope(current_raw,current) end
local specimen=c.specimen
if c.kind=='checkpoint' then
 specimen=current
 local seen=false; for _,p in ipairs(specimen.checkpoints_json) do if cjson.decode(p).signature==c.checkpoint.signature then seen=true end end
 if not seen then table.insert(specimen.checkpoints_json,c.checkpoint_json) end
elseif c.kind=='event' then specimen.checkpoints_json=current.checkpoints_json end
local bytes=#specimen.archive_json
for _,p in ipairs(specimen.checkpoints_json) do bytes=bytes+#p end
bytes=bytes+math.max(0,#specimen.checkpoints_json-1)
if #specimen.checkpoints_json>512 or bytes>10485760 then return cjson.encode({error='ARCHIVE_LIMIT'}) end
local specimen_json=cjson.encode(specimen)
local writes={KEYS[1],specimen_json,KEYS[2],c.receipt_json}
if c.kind=='genesis' then
 challenge.used=true; collection.used_by=c.id
 table.insert(writes,KEYS[3]); table.insert(writes,cjson.encode(challenge))
 table.insert(writes,KEYS[4]); table.insert(writes,cjson.encode(collection))
end
redis.call('MSET',unpack(writes))
return cjson.encode({specimen_json=specimen_json,receipt_json=c.receipt_json})
`;

const QUOTA_LUA = `local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[2]) end; if n>tonumber(ARGV[1]) then return 0 end; return 1`;
// Deliberately EVAL, not GET/EVAL_RO: authoritative registry reads must run on
// the primary rather than a potentially lagging Upstash read replica.
export const READ_LUA = `return redis.call('GET',KEYS[1])`;
export function createRedisStore({ url, token, prefix = 'milono:quantum:v1:', fetchImpl = fetch }) {
  let endpoint;
  try {
    endpoint = new URL(url);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !token) throw new Error('invalid endpoint');
  } catch { throw unavailable('REGISTRY_CONFIG_INVALID'); }
  const k = (kind, id) => `${prefix}${kind}:${id}`;
  async function command(args) {
    try {
      const response = await fetchImpl(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(10000), redirect: 'error' });
      if (response.status === 401 || response.status === 403) throw unavailable('REGISTRY_AUTH_FAILED');
      if (response.status === 429) throw unavailable('REGISTRY_RATE_LIMITED');
      if (!response.ok) throw unavailable('REGISTRY_UNREACHABLE');
      const text = await readLimitedText(response, 22 * 1024 * 1024);
      const data = JSON.parse(text); if (data.error || !Object.hasOwn(data, 'result')) throw unavailable('REGISTRY_COMMAND_FAILED'); return data.result;
    } catch (error) { if (error instanceof ServiceError) throw error; throw unavailable('REGISTRY_UNREACHABLE'); }
  }
  return {
    kind: 'redis', available: true,
    async ping() { return (await command(['PING'])) === 'PONG'; },
    async get(kind, id) { const v = await command(['EVAL', READ_LUA, '1', k(kind, id)]); return v === null ? null : kind === 'specimen' ? normalizeSpecimen(JSON.parse(v)) : JSON.parse(v); },
    async put(kind, id, value, { ttlSeconds = null, nx = false } = {}) {
      const args = ['SET', k(kind, id), JSON.stringify(kind === 'specimen' ? encodeSpecimen(value) : value)]; if (ttlSeconds) args.push('EX', ttlSeconds); if (nx) args.push('NX'); return (await command(args)) === 'OK';
    },
    async quota(id, limit, seconds) { return (await command(['EVAL', QUOTA_LUA, '1', k('quota', id), String(limit), String(seconds)])) === 1; },
    async commit(c) {
      const encoded = { ...c, ...(c.specimen ? { specimen: encodeSpecimen(c.specimen) } : {}), receipt_json: JSON.stringify(c.receipt), ...(c.checkpoint ? { checkpoint_json: JSON.stringify(c.checkpoint) } : {}) };
      const answer = JSON.parse(await command(['EVAL', COMMIT_LUA, '4', k('specimen', c.id), k('receipt', c.receipt.idempotency_key), k('challenge', c.nonce || '-'), k('collection', c.collection_id || '-'), JSON.stringify(encoded)]));
      if (answer.error) throw new ServiceError(answer.error === 'ARCHIVE_NOT_FOUND' ? 404 : answer.error === 'ARCHIVE_LIMIT' ? 413 : 409, answer.error, 'This submission conflicts with the registered history, consumed challenge or archive limit.');
      return { specimen: normalizeSpecimen(JSON.parse(answer.specimen_json)), receipt: JSON.parse(answer.receipt_json) };
    },
    close() {}
  };
}

export async function createConfiguredStore(env = process.env) {
  // Upstash's Vercel Marketplace guide injects KV_REST_API_*; direct Upstash
  // integrations use UPSTASH_REDIS_REST_*. Treat each as an indivisible pair,
  // never combine one database's URL with another database's credential.
  for (const [url, token] of [[env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN], [env.KV_REST_API_URL, env.KV_REST_API_TOKEN]]) {
    if (url && token) return createRedisStore({ url, token, prefix: env.MILONO_REDIS_PREFIX || 'milono:quantum:v1:' });
    // Partial cloud configuration is never a reason to silently use local disk
    // or fall through to a different database's complete pair.
    if (url || token) throw unavailable('REGISTRY_CONFIG_INCOMPLETE');
  }
  // An ephemeral Vercel filesystem is never a production registry.
  if (env.VERCEL || env.NODE_ENV === 'production') throw unavailable('REGISTRY_CONFIG_MISSING');
  return createSQLiteStore(env.MILONO_SQLITE_PATH || resolve(process.cwd(), '.local/quantum.sqlite'));
}
