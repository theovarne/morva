import test from 'node:test';
import assert from 'node:assert/strict';
import { configuredService, sendJSON } from '../api/quantum.mjs';
import { Writable, Readable, PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';

test('Node server imports with CommonJS require(ESM) interop disabled as on Vercel', () => {
  const url = new URL('../lib/server/service.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--no-experimental-require-module', '--input-type=module', '-e', `await import(${JSON.stringify(url)})`], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
});

test('configured preview without cloud storage honestly reports unavailable', async () => {
  const service = await configuredService({ VERCEL: '1', VERCEL_URL: 'milono-test.vercel.app' });
  const health = await service.handle({ op: 'health', origin: 'https://milono-test.vercel.app' });
  assert.equal(health.status, 200); assert.equal(health.body.registry.available, false);
  assert.equal(health.body.registry.reason_code, 'REGISTRY_CONFIG_MISSING');
  const rejected = await service.handle({ method: 'POST', op: 'genesis', body: {} });
  assert.equal(rejected.status, 503); assert.equal(rejected.body.error.reason_code, 'REGISTRY_CONFIG_MISSING');
});

test('configuration diagnostics distinguish missing, partial and invalid storage without revealing values', async t => {
  const logs = []; t.mock.method(console, 'warn', message => logs.push(message));
  const marker = 'DO_NOT_EXPOSE_FIXTURE';
  for (const [env, expected] of [
    [{ VERCEL: '1' }, 'REGISTRY_CONFIG_MISSING'],
    [{ VERCEL: '1', UPSTASH_REDIS_REST_TOKEN: marker }, 'REGISTRY_CONFIG_INCOMPLETE'],
    [{ VERCEL: '1', UPSTASH_REDIS_REST_URL: `http://fixture.invalid/?credential=${marker}`, UPSTASH_REDIS_REST_TOKEN: marker }, 'REGISTRY_CONFIG_INVALID']
  ]) {
    const service = await configuredService(env);
    const health = await service.handle({ op: 'health' });
    const challenge = await service.handle({ method: 'POST', op: 'challenge', body: {} });
    assert.equal(health.body.registry.available, false); assert.equal(health.body.registry.reason_code, expected);
    assert.equal(challenge.status, 503); assert.equal(challenge.body.error.reason_code, expected);
    assert.equal(JSON.stringify({ health, challenge }).includes(marker), false);
  }
  assert.equal(logs.length, 3);
  for (const line of logs) {
    assert.equal(line.includes(marker), false); assert.equal(line.includes('UPSTASH_'), false); assert.equal(line.includes('http'), false);
    assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ['event', 'reason_code']);
  }
});

test('large archive replies actually stream past 4.5MB with intact UTF-8 JSON', async () => {
  const chunks = []; let flushed = false;
  const destination = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); setImmediate(callback); } });
  destination.setHeader = () => {}; destination.flushHeaders = () => { flushed = true; };
  const value = { public_archive: '水熊虫'.repeat(600000) };
  await sendJSON(destination, 200, value);
  assert.equal(flushed, true); assert.ok(chunks.length > 70); assert.equal(destination.statusCode, 200);
  assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString('utf8')), value);
});

test('HTTP boundary preserves raw JSON and rejects cost/origin/query/encoding violations', async t => {
  const oldVercel = process.env.VERCEL; process.env.VERCEL = '1';
  t.after(() => { if (oldVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = oldVercel; });
  const { default: handler } = await import(`../api/quantum.mjs?http-test=${Date.now()}`);
  async function invoke(overrides) {
    const req = overrides[Symbol.asyncIterator] ? overrides : { method: 'POST', url: '/api/quantum?op=challenge', body: '{}', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:6100' }, ...overrides };
    const headers = {}; const res = { statusCode: 0, setHeader: (k, v) => { headers[k] = v; }, end(value) { this.value = JSON.parse(value); } };
    await handler(req, res); return { status: res.statusCode, body: res.value, headers };
  }
  assert.equal((await invoke({ body: '{"wallet":"a","wallet":"b"}' })).status, 400);
  assert.equal((await invoke({ body: { wallet: 'already parsed loses duplicate-key evidence' } })).status, 400);
  assert.equal((await invoke({ body: Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]) })).body.error.code, 'INVALID_UTF8');
  assert.equal((await invoke({ body: JSON.stringify({ padding: 'x'.repeat(5000) }) })).status, 413);
  assert.equal((await invoke({ url: '/api/quantum?op=challenge&op=rpc' })).status, 400);
  assert.equal((await invoke({ url: '/api/quantum?op=challenge&endpoint=http://127.0.0.1' })).status, 400);
  assert.equal((await invoke({ headers: { origin: 'https://attacker.invalid', 'content-type': 'application/json' } })).status, 403);
  assert.equal((await invoke({ headers: { origin: 'http://127.0.0.1:6100', 'content-type': 'text/plain' } })).status, 415);
  const health = await invoke({ method: 'GET', url: '/api/quantum?op=health' });
  assert.equal(health.status, 200); assert.equal(health.headers['Cache-Control'], 'no-store'); assert.equal(health.body.registry.available, false);
  let getterReads = 0;
  async function platformReplay(raw) {
    // Reproduce @vercel/node 29's addHelpers/readBody/restoreBody boundary:
    // upstream already consumed IncomingMessage, then restores read/on via a
    // PassThrough and installs a lazy JSON.parse getter. No helper is invoked.
    const req = Readable.from([Buffer.from(raw)]); for await (const _chunk of req) { /* platform buffer */ }
    const replay = new PassThrough(); const on = replay.on.bind(replay), originalOn = req.on.bind(req);
    req.read = replay.read.bind(replay); req.on = req.addListener = (event, callback) => event === 'data' || event === 'end' ? on(event, callback) : originalOn(event, callback);
    replay.write(Buffer.from(raw)); replay.end();
    Object.assign(req, { method: 'POST', url: '/api/quantum?op=challenge', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:6100' } });
    Object.defineProperty(req, 'body', { configurable: true, get() { getterReads++; return JSON.parse(raw); } });
    return invoke(req);
  }
  assert.equal((await platformReplay('{}')).status, 503);
  assert.equal((await platformReplay('{"wallet":"a","wallet":"b"}')).status, 400);
  assert.equal(getterReads, 0);
});
