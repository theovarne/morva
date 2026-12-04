import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSQLiteStore, createConfiguredStore, createRedisStore, COMMIT_LUA, READ_LUA } from '../lib/server/store.mjs';
import { strictJSON } from '../lib/server/json.mjs';
import { createLfdProvider } from '../lib/server/qrng.mjs';
import { createRpc, validateRpcInput } from '../lib/server/rpc.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'milono-registry-'));
  const store = await createSQLiteStore(join(directory, 'archive.sqlite'));
  t.after(async () => { try { store.close(); } catch {} await rm(directory, { recursive: true, force: true }); });
  return { store, directory };
}
const specimen = (hash, sequence = 0) => ({ head: { record_hash: hash, sequence }, archive: { records: [{ record_hash: hash }], checkpoints: [], ownership_proofs: [] }, public_key: 'fixed-birth-key' });
async function birth(store, overrides = {}) {
  const challenge = { payload: { nonce: 'one-time', domain: 'test' }, expires_at_ms: Date.now() + 300000, used: false };
  await store.put('challenge', 'one-time', challenge); await store.put('collection', 'collection', { source: { sample: 'test-only' }, used_by: null });
  return { kind: 'genesis', id: 'specimen', nonce: 'one-time', challenge_payload: challenge.payload, collection_id: 'collection', fingerprint: 'birth-content', specimen: specimen('birth'), receipt: { idempotency_key: 'genesis_submission_key', fingerprint: 'birth-content', specimen_id: 'specimen', record_hash: 'birth' }, now: Date.now(), ...overrides };
}

test('SQLite birth atomically consumes challenge and source; persisted receipts survive reopen', async t => {
  const { store, directory } = await fixture(t);
  const command = await birth(store); const first = await store.commit(command);
  assert.equal(first.specimen.head.record_hash, 'birth');
  assert.equal((await store.get('challenge', 'one-time')).used, true);
  assert.equal((await store.get('collection', 'collection')).used_by, 'specimen');
  assert.deepEqual(await store.commit(command), first);
  await assert.rejects(() => store.commit({ ...command, fingerprint: 'changed' }), { code: 'IDEMPOTENCY_CONFLICT' });
  store.close(); const reopened = await createSQLiteStore(join(directory, 'archive.sqlite'));
  t.after(() => reopened.close());
  assert.equal((await reopened.get('receipt', 'genesis_submission_key')).record_hash, 'birth');
  assert.equal((await reopened.get('specimen', 'specimen')).public_key, 'fixed-birth-key');
});

test('concurrent CAS accepts one branch, retains checkpoint attachment, and supports lost response recovery', async t => {
  const { store } = await fixture(t); await store.commit(await birth(store));
  const event = suffix => ({ kind: 'event', id: 'specimen', expected_head: 'birth', fingerprint: suffix, specimen: specimen(suffix, 1), receipt: { idempotency_key: `event_submission_${suffix}`, fingerprint: suffix, specimen_id: 'specimen', record_hash: suffix }, now: Date.now() });
  const a = event('A'), b = event('B');
  const outcomes = await Promise.allSettled([store.commit(a), store.commit(b)]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(x => x.status === 'rejected').reason.code, 'HEAD_CONFLICT');
  // Deliberately discard the winning response. The persistent receipt is the
  // recovery evidence; no new signature or new idempotency identifier is used.
  const receipt = await store.get('receipt', a.receipt.idempotency_key); assert.equal(receipt.record_hash, 'A');
  const checkpoint = { signature: 'confirmed-test-attachment' };
  await store.commit({ kind: 'checkpoint', id: 'specimen', fingerprint: 'checkpoint', checkpoint, receipt: { idempotency_key: 'checkpoint_key', fingerprint: 'checkpoint', specimen_id: 'specimen' } });
  const c = { ...event('C'), expected_head: 'A', specimen: specimen('C', 2) };
  await store.commit(c);
  assert.deepEqual((await store.get('specimen', 'specimen')).archive.checkpoints, [checkpoint]);
  assert.equal((await store.commit(a)).receipt.record_hash, 'A');
  assert.equal((await store.commit(a)).specimen.head.record_hash, 'C');
});

test('expired/replayed challenges fail before any write; storage errors cannot return success', async t => {
  const { store } = await fixture(t); const command = await birth(store);
  await store.put('challenge', 'one-time', { payload: command.challenge_payload, expires_at_ms: command.now, used: false });
  await assert.rejects(() => store.commit(command), { code: 'CHALLENGE_UNAVAILABLE' });
  assert.equal(await store.get('specimen', 'specimen'), null); assert.equal(await store.get('receipt', command.receipt.idempotency_key), null);
  await store.put('challenge', 'one-time', { payload: command.challenge_payload, expires_at_ms: command.now + 10000, used: false });
  await store.commit(command);
  await assert.rejects(() => store.commit({ ...command, id: 'second-specimen', fingerprint: 'new', receipt: { ...command.receipt, idempotency_key: 'second_submission_key' } }), { code: 'CHALLENGE_UNAVAILABLE' });
  store.close(); await assert.rejects(() => store.get('specimen', 'specimen'));
});

test('Vercel and production reject local/ephemeral fallback when cloud credentials are absent', async () => {
  await assert.rejects(() => createConfiguredStore({ VERCEL: '1', MILONO_SQLITE_PATH: '/tmp/should-not-create.sqlite' }), { code: 'REGISTRY_UNAVAILABLE', status: 503 });
  await assert.rejects(() => createConfiguredStore({ NODE_ENV: 'production' }), { status: 503 });
  await assert.rejects(() => createConfiguredStore({ VERCEL: '1', UPSTASH_REDIS_REST_URL: 'https://example.invalid' }), { status: 503 });
  await assert.rejects(() => createConfiguredStore({ UPSTASH_REDIS_REST_URL: 'https://example.invalid' }), { status: 503, reasonCode: 'REGISTRY_CONFIG_INCOMPLETE' });
});

test('provider-injected KV REST pairs configure the same Redis store without mixing or ephemeral fallback', async () => {
  const configured = await createConfiguredStore({ VERCEL: '1', KV_REST_API_URL: 'https://fixture.invalid', KV_REST_API_TOKEN: 'fixture' });
  assert.equal(configured.kind, 'redis'); configured.close();
  await assert.rejects(() => createConfiguredStore({ VERCEL: '1', KV_REST_API_URL: 'https://fixture.invalid' }), { reasonCode: 'REGISTRY_CONFIG_INCOMPLETE' });
  await assert.rejects(() => createConfiguredStore({ VERCEL: '1', UPSTASH_REDIS_REST_URL: 'https://fixture.invalid', KV_REST_API_TOKEN: 'fixture' }), { reasonCode: 'REGISTRY_CONFIG_INCOMPLETE' });
  await assert.rejects(() => createConfiguredStore({ VERCEL: '1', UPSTASH_REDIS_REST_TOKEN: 'fixture', KV_REST_API_URL: 'https://fixture.invalid', KV_REST_API_TOKEN: 'fixture' }), { reasonCode: 'REGISTRY_CONFIG_INCOMPLETE' });
});

test('strict bounded JSON rejects duplicates, unsafe numbers, prototype fields, bad Unicode and depth', () => {
  assert.deepEqual(strictJSON('{"ok":[1,true,null,"x"]}'), { ok: [1, true, null, 'x'] });
  for (const text of ['{"a":1,"a":2}', '{"a":{"x":1,"x":2}}', '{"__proto__":{}}', '{"n":9007199254740993}', '{"n":-0}', '{"n":1.2}', '{"n":1.0}', '{"n":1e0}', '{"x":"\\ud800"}', '[1,]', '[1] true', '['.repeat(40) + '0' + ']'.repeat(40)]) assert.throws(() => strictJSON(text));
  assert.throws(() => strictJSON('{"x":"12345"}', 4), { status: 413 });
});

test('LfD adapter uses only fixed 32-byte endpoint, no fake receipt, and fails closed', async () => {
  const calls = []; const sample = 'ab'.repeat(32);
  const provider = createLfdProvider({ clock: () => new Date('2026-12-04T00:00:00.000Z'), fetchImpl: async (url, options) => { calls.push([url, options]); return new Response(JSON.stringify({ length: 32, qrn: sample })); } });
  const source = await provider.collect(); assert.equal(source.sample_bytes, sample); assert.equal(source.provider_receipt, null); assert.equal(source.collected_at, '2026-12-04T00:00:00.000Z');
  assert.equal(calls[0][0], 'https://lfdr.de/qrng_api/qrng?length=32&format=HEX'); assert.equal(calls[0][1].redirect, 'error');
  for (const data of [{ length: 31, qrn: sample }, { length: 32, qrn: '00' }, { length: 32, qrn: 'gg'.repeat(32) }]) {
    const bad = createLfdProvider({ fetchImpl: async () => new Response(JSON.stringify(data)) }); await assert.rejects(() => bad.collect(), { status: 503 }); assert.equal(bad.status().available, false);
  }
  await assert.rejects(() => createLfdProvider({ fetchImpl: async () => { throw new Error('offline'); } }).collect(), { code: 'SOURCE_UNAVAILABLE' });
});

test('RPC whitelist, input costs and configured network are enforced before transaction submission', async () => {
  for (const [method, params] of [['requestAirdrop', []], ['getTransaction', ['https://localhost']], ['getLatestBlockhash', [{ commitment: 'processed' }]], ['sendTransaction', ['A'.repeat(2000), { encoding: 'base64' }]], ['getSignatureStatuses', [new Array(9).fill('1'.repeat(88))]]]) assert.throws(() => validateRpcInput(method, params), { status: 400 });
  const methods = [];
  const rpc = createRpc({ expectedGenesisHash: 'devnet-only', fetchImpl: async (_url, options) => { const method = JSON.parse(options.body).method; methods.push(method); return new Response(JSON.stringify({ result: 'mainnet' })); } });
  await assert.rejects(() => rpc('sendTransaction', [Buffer.from('transaction').toString('base64'), { encoding: 'base64' }]), { code: 'RPC_WRONG_NETWORK' });
  assert.deepEqual(methods, ['getGenesisHash']);
});

test('Redis REST sends one EVAL for all commit conditions and reports transport failure as 503', async () => {
  const requests = [];
  const redis = createRedisStore({ url: 'https://redis.example.invalid', token: 'test-token-not-secret', fetchImpl: async (_url, request) => { const args = JSON.parse(request.body); requests.push(args); return new Response(JSON.stringify({ result: JSON.stringify({ specimen_json: JSON.stringify({ archive: { checkpoints: {}, ownership_proofs: [] } }), receipt_json: '{}' }) })); } });
  await redis.commit({ id: 'test', receipt: { idempotency_key: 'test-id' } });
  assert.equal(requests[0][0], 'EVAL'); assert.equal(requests[0][1], COMMIT_LUA); assert.equal(requests[0][2], '4');
  const broken = createRedisStore({ url: 'https://redis.example.invalid', token: 'test-token', fetchImpl: async () => { throw new Error('offline'); } });
  await assert.rejects(() => broken.put('collection', 'x', {}), { status: 503 });
});

test('Redis codec preserves signed JSON through a provider cjson that drops nulls and array types', async () => {
  const lossy = value => {
    if (Array.isArray(value)) return value.length ? value.map(item => item === null ? null : lossy(item)) : {};
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null).map(([k, v]) => [k, lossy(v)]));
    return value;
  };
  const archive = {
    schema_version: 'fixture', specimen_id: 'fixture',
    records: [{ payload: { previous_record_hash: null, genesis_record_hash: null, data: { source: { provider_receipt: { nested: null, array: [], object: {}, string: 'null [] {}', escaped: '\\"}[]', integer: 9007199254740991 } } } }, signature: 'public-fixture' }],
    ownership_proofs: [], checkpoints: [{ signature: 'checkpoint-fixture', block_time: null }]
  };
  assert.notDeepEqual(lossy(archive), archive, 'fixture must reproduce the cloud failure');
  let stored;
  const store = createRedisStore({ url: 'https://fixture.invalid', token: 'fixture-only', fetchImpl: async (_url, request) => {
    const args = JSON.parse(request.body);
    if (args[1] === READ_LUA) return new Response(JSON.stringify({ result: stored }));
    const c = lossy(JSON.parse(args.at(-1)));
    stored = JSON.stringify(lossy(c.specimen));
    return new Response(JSON.stringify({ result: JSON.stringify({ specimen_json: stored, receipt_json: c.receipt_json }) }));
  } });
  const command = { id: 'fixture', specimen: { head: { sequence: 0 }, archive }, receipt: { idempotency_key: 'fixture-submission', nullable: null } };
  const accepted = await store.commit(command);
  assert.deepEqual(accepted.specimen.archive, archive);
  assert.deepEqual(accepted.receipt, command.receipt);
  assert.deepEqual((await store.get('specimen', 'fixture')).archive, archive);
  assert.equal(Object.hasOwn(accepted.specimen, 'storage_format'), false, 'internal codec cannot leak into public specimen');
});

test('registry reads use primary-routed EVAL instead of potentially stale replica GET', async () => {
  const calls = [];
  const store = createRedisStore({ url: 'https://redis.example.invalid', token: 'test-only', fetchImpl: async (_url, request) => { const args = JSON.parse(request.body); calls.push(args); return new Response(JSON.stringify({ result: args[0] === 'GET' ? null : JSON.stringify({ record_hash: 'accepted' }) })); } });
  assert.deepEqual(await store.get('receipt', 'known-submission'), { record_hash: 'accepted' });
  assert.deepEqual(calls[0], ['EVAL', READ_LUA, '1', 'milono:quantum:v1:receipt:known-submission']);
});

test('Redis failure diagnostics distinguish authentication, rate limits and transport without provider details', async () => {
  const marker = 'DO_NOT_EXPOSE_FIXTURE';
  for (const [status, expected] of [[401, 'REGISTRY_AUTH_FAILED'], [403, 'REGISTRY_AUTH_FAILED'], [429, 'REGISTRY_RATE_LIMITED'], [500, 'REGISTRY_UNREACHABLE']]) {
    const store = createRedisStore({ url: 'https://fixture.invalid', token: marker, fetchImpl: async () => new Response(marker, { status }) });
    await assert.rejects(() => store.ping(), error => error.status === 503 && error.reasonCode === expected && !error.message.includes(marker));
  }
  const denied = createRedisStore({ url: 'https://fixture.invalid', token: marker, fetchImpl: async () => new Response(JSON.stringify({ error: marker })) });
  await assert.rejects(() => denied.ping(), { reasonCode: 'REGISTRY_COMMAND_FAILED', status: 503 });
  const offline = createRedisStore({ url: 'https://fixture.invalid', token: marker, fetchImpl: async () => { throw new Error(marker); } });
  await assert.rejects(() => offline.ping(), error => error.reasonCode === 'REGISTRY_UNREACHABLE' && !error.message.includes(marker));
});
