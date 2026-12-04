import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../lib/server/service.mjs';
import { createSQLiteStore } from '../lib/server/store.mjs';
import { createGenesis, createEvent, generateKeyPair, canonicalize, publicKeyFingerprint, signBinding, verifyArchive, sha256Hex } from '../lib/protocol.mjs';
import { encodeBase58, NETWORK, DEVNET_GENESIS_HASH, buildCheckpointTransaction } from '../lib/solana.mjs';

// All entropy in this suite is explicitly a non-quantum test fixture. The
// independently collected LfD samples are documented separately, never mocked
// into a live result or used as evidence that these tests contacted hardware.
test('real SLH+wallet registration rejects bad bindings and survives CAS, lost responses and restart', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'milono-server-test-'));
  let store = await createSQLiteStore(join(directory, 'registry.sqlite'));
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  let now = Date.now(); const clock = () => new Date(now);
  const source = { provider_name: 'TEST FIXTURE — not a quantum source', endpoint_id: 'test-only', collected_at: clock().toISOString(), sample_bytes: '01'.repeat(32), sample_digest: await sha256Hex(new Uint8Array(32).fill(1)), collection_id: 'test-only-source-collection', provider_receipt: null };
  const provider = { collect: async () => structuredClone(source), status: () => ({ available: true, message: 'Test fixture only' }) };
  const options = () => ({ store, sourceProvider: provider, clock, publicOrigin: 'http://127.0.0.1:6100' });
  let service = createService(options());
  const request = (op, body, target = service) => target.handle({ method: 'POST', op, body, origin: 'http://127.0.0.1:6100', ip: 'test' });
  const sourceReply = await service.handle({ op: 'source', ip: 'test' }); assert.equal(sourceReply.status, 200);
  const keys = await generateKeyPair(); const genesis = await createGenesis({ source, publicKey: keys.publicKey, nonce: '23'.repeat(32), createdAt: clock().toISOString() }, keys.secretKey);
  const walletKeys = generateKeyPairSync('ed25519'); const address = encodeBase58(walletKeys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
  const challengeBody = { wallet: address, network: NETWORK, specimen_id: genesis.payload.specimen_id, genesis_record_hash: genesis.record_hash, public_key_fingerprint: await publicKeyFingerprint(keys.publicKey) };
  assert.equal((await request('challenge', { ...challengeBody, network: 'solana:mainnet' })).status, 400);
  assert.equal((await request('challenge', challengeBody, createService({ ...options(), publicOrigin: 'https://unrelated.invalid' }))).status, 403);
  const challenge = await request('challenge', challengeBody); assert.equal(challenge.status, 200);
  const payload = challenge.body;
  const ownership = { payload, wallet_signature: sign(null, Buffer.from(canonicalize(payload)), walletKeys.privateKey).toString('hex'), pq_signature: await signBinding(payload, keys.secretKey) };
  const body = { record: genesis, ownership, idempotency_key: 'test_genesis_submission_001' };
  now += 300001;
  assert.equal((await request('genesis', body)).body.error.code, 'CHALLENGE_EXPIRED'); now -= 300001;
  const wrongDomain = structuredClone(body); wrongDomain.ownership.payload.domain = 'attacker.invalid';
  assert.equal((await request('genesis', wrongDomain)).body.error.code, 'BINDING_MISMATCH');
  const wrongWallet = structuredClone(body); wrongWallet.ownership.payload.wallet = encodeBase58(new Uint8Array(32).fill(2));
  assert.equal((await request('genesis', wrongWallet)).body.error.code, 'CHALLENGE_UNAVAILABLE');
  const badSig = structuredClone(body); badSig.ownership.wallet_signature = '00'.repeat(64);
  assert.equal((await request('genesis', badSig)).body.error.code, 'OWNERSHIP_SIGNATURE_INVALID');
  // Use another client bucket for fault cases; successful submissions retain the
  // exact signed bytes and identifier rather than producing replacement keys.
  const request2 = (op, value, target = service) => target.handle({ method: 'POST', op, body: value, origin: 'http://127.0.0.1:6100', ip: 'fault-test' });
  await store.put('collection', source.collection_id, { source: { ...source, provider_name: 'different collection content' }, used_by: null });
  assert.equal((await request2('genesis', body)).body.error.code, 'SOURCE_COLLECTION_MISMATCH');
  await store.put('collection', source.collection_id, { source, used_by: null });
  const failedStore = { ...store, commit: async () => { throw new Error('disk failed'); } };
  assert.equal((await request2('genesis', body, createService({ ...options(), store: failedStore }))).status, 503);
  assert.equal(await store.get('specimen', genesis.payload.specimen_id), null); assert.equal((await store.get('challenge', payload.nonce)).used, false);
  const saved = await request2('genesis', body); assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.archive.ownership_proofs.length, 1); assert.equal((await verifyArchive(saved.body.archive)).valid, true);
  assert.equal((await request2('genesis', body)).status, 200);
  const collision = structuredClone(body); collision.ownership.wallet_signature = '01'.repeat(64);
  assert.equal((await request2('genesis', collision)).body.error.code, 'IDEMPOTENCY_CONFLICT');
  const replay = { ...body, idempotency_key: 'test_replay_submission_001' };
  assert.equal((await request2('genesis', replay)).body.error.code, 'CHALLENGE_UNAVAILABLE');
  const receipt = await service.handle({ op: 'receipt', query: { id: body.idempotency_key } }); assert.equal(receipt.status, 200); assert.equal(receipt.body.receipt.record_hash, genesis.record_hash); assert.equal('fingerprint' in receipt.body.receipt, false);
  assert.equal((await service.handle({ op: 'receipt', query: { id: 'unknown_submission_identifier' } })).status, 404);
  now += 1000;
  const tun = await createEvent({ archive: saved.body.archive, type: 'TUN', createdAt: clock().toISOString() }, keys.secretKey);
  const eventBody = { specimen_id: genesis.payload.specimen_id, record: tun, expected_head_hash: genesis.record_hash, idempotency_key: 'test_tun_submission_001' };
  const wrongKey = structuredClone(eventBody); wrongKey.record.payload.signer_key_id = '00'.repeat(32);
  assert.equal((await request2('event', wrongKey)).body.error.code, 'EVENT_LINK_INVALID');
  const submissions = await Promise.all([request2('event', eventBody), service.handle({ method: 'POST', op: 'event', body: { ...eventBody, idempotency_key: 'test_tun_submission_002' }, ip: 'second-tab' })]);
  assert.deepEqual(submissions.map(x => x.status).sort(), [200, 409]);
  // Throw away the accepted response and recover solely through its idempotent
  // receipt/current head after restarting the service and SQLite connection.
  const acceptedBody = submissions[0].status === 200 ? eventBody : { ...eventBody, idempotency_key: 'test_tun_submission_002' };
  store.close(); store = await createSQLiteStore(join(directory, 'registry.sqlite')); service = createService(options());
  const recovered = await service.handle({ op: 'receipt', query: { id: acceptedBody.idempotency_key } }); assert.equal(recovered.status, 200); assert.equal(recovered.body.head.record_hash, tun.record_hash);
  assert.equal((await request2('event', acceptedBody)).status, 200);
  now += 1000;
  const wake = await createEvent({ archive: recovered.body.archive, type: 'WAKE', createdAt: clock().toISOString() }, keys.secretKey);
  const wakeReply = await service.handle({ method: 'POST', op: 'event', body: { specimen_id: genesis.payload.specimen_id, record: wake, expected_head_hash: tun.record_hash, idempotency_key: 'test_wake_submission_001' }, ip: 'wake-tab' });
  assert.equal(wakeReply.status, 200, JSON.stringify(wakeReply.body)); assert.equal(wakeReply.body.head.sequence, 2); assert.equal(wakeReply.body.archive.records.at(-1).payload.state, 'ACTIVE');
  assert.equal((await verifyArchive(wakeReply.body.archive, { expectedPublicKey: keys.publicKey, expectedGenesisHash: genesis.record_hash })).valid, true);
  // Real Ed25519 transaction bytes, with explicit mocked RPC evidence. This
  // checks the backend attachment path; it is not a live devnet confirmation.
  const tx = buildCheckpointTransaction({ wallet: address, specimenId: genesis.payload.specimen_id, recordHash: genesis.record_hash, blockhash: encodeBase58(new Uint8Array(32).fill(4)), lastValidBlockHeight: 100 });
  const txSig = sign(null, tx.serializeMessage(), walletKeys.privateKey); tx.addSignature(tx.feePayer, txSig);
  const proxied = [];
  const proxy = createService({ ...options(), rpc: async (method, params) => { proxied.push({ method, params }); return encodeBase58(txSig); } });
  const walletParams = [tx.serialize().toString('base64'), { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2, minContextSlot: 42 }];
  assert.equal((await proxy.handle({ method: 'POST', op: 'rpc', body: { method: 'sendTransaction', params: walletParams }, ip: 'wallet-rpc-test' })).status, 200);
  assert.equal(proxied[0].params[1].minContextSlot, 42);
  for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '42']) {
    const params = [walletParams[0], { ...walletParams[1], minContextSlot: invalid }];
    assert.equal((await proxy.handle({ method: 'POST', op: 'rpc', body: { method: 'sendTransaction', params }, ip: 'wallet-rpc-test' })).status, 400);
  }
  assert.equal(proxied.length, 1);
  const txSignature = encodeBase58(txSig); const message = tx.compileMessage();
  const evidence = { slot: 42, blockTime: Math.floor(now / 1000), version: 'legacy', meta: { err: null }, transaction: { signatures: [txSignature], message: { header: message.header, accountKeys: message.accountKeys.map(k => k.toBase58()), recentBlockhash: message.recentBlockhash, instructions: message.instructions } } };
  let mode = 'pending';
  const checkpointService = createService({ ...options(), rpc: async method => {
    if (method === 'getGenesisHash') return mode === 'wrong-network' ? 'mainnet' : DEVNET_GENESIS_HASH;
    if (method === 'getSignatureStatuses') return { value: mode === 'pending' ? [null] : [{ slot: 42, err: mode === 'failed' ? { InstructionError: [0, 'error'] } : null, confirmationStatus: 'confirmed' }] };
    if (method === 'getTransaction') return mode === 'pending' ? null : evidence;
    throw new Error('unexpected test RPC method');
  } });
  const checkpointBody = { specimen_id: genesis.payload.specimen_id, record_hash: genesis.record_hash, signature: txSignature, network: NETWORK };
  const checkpointRequest = () => checkpointService.handle({ method: 'POST', op: 'checkpoint', body: checkpointBody, ip: 'checkpoint-test' });
  assert.equal((await checkpointRequest()).body.status, 'pending');
  assert.equal((await store.get('specimen', genesis.payload.specimen_id)).archive.checkpoints.length, 0);
  mode = 'failed'; assert.equal((await checkpointRequest()).status, 422);
  mode = 'wrong-network'; assert.equal((await checkpointRequest()).status, 422);
  mode = 'confirmed'; const checkpointReply = await checkpointRequest();
  assert.equal(checkpointReply.status, 200, JSON.stringify(checkpointReply.body)); assert.equal(checkpointReply.body.status, 'confirmed');
  assert.equal(checkpointReply.body.archive.checkpoints.length, 1); assert.equal(checkpointReply.body.archive.checkpoints[0].record_hash, genesis.record_hash);
  assert.equal(checkpointReply.body.receipt.sequence, 0); assert.equal(checkpointReply.body.head.sequence, 2);
  assert.equal((await verifyArchive(checkpointReply.body.archive)).valid, true);
  now += 600000;
  // Old challenge expiration does not invalidate an already registered proof.
  assert.equal((await request2('genesis', body)).status, 200);
  assert.equal((await verifyArchive((await service.handle({ op: 'archive', query: { id: genesis.payload.specimen_id } })).body)).valid, true);
});

test('unconfigured registry and storage outage expose actual 503 without in-memory success', async () => {
  const noStore = createService();
  assert.equal((await noStore.handle({ op: 'health' })).body.registry.available, false);
  for (const op of ['source', 'head', 'archive', 'receipt']) assert.equal((await noStore.handle({ op, query: { id: 'test' } })).status, 503);
  assert.equal((await noStore.handle({ op: 'challenge', method: 'POST', body: {} })).status, 503);
  const broken = createService({ store: { available: true, ping: async () => { throw new Error('offline'); }, get: async () => { throw new Error('offline'); } } });
  assert.equal((await broken.handle({ op: 'health' })).body.registry.available, false);
  assert.equal((await broken.handle({ op: 'archive', query: { id: `milono:${'00'.repeat(32)}` } })).status, 503);
});

test('health distinguishes a configured outage and recovery while keeping exception content private', async () => {
  const marker = 'DO_NOT_EXPOSE_FIXTURE'; let online = true;
  const fail = () => { throw Object.assign(new Error(marker), { reasonCode: marker }); };
  const service = createService({ store: { available: true, ping: async () => online ? true : fail(), get: async () => online ? null : fail() } });
  assert.equal((await service.handle({ op: 'health' })).body.registry.reason_code, 'REGISTRY_AVAILABLE');
  online = false;
  const health = await service.handle({ op: 'health' });
  assert.equal(health.body.registry.available, false); assert.equal(health.body.registry.reason_code, 'REGISTRY_UNREACHABLE');
  const archive = await service.handle({ op: 'archive', query: { id: `milono:${'00'.repeat(32)}` } });
  assert.equal(archive.status, 503); assert.equal(archive.body.error.reason_code, 'REGISTRY_UNREACHABLE');
  assert.equal(JSON.stringify({ health, archive }).includes(marker), false);
  online = true;
  assert.equal((await service.handle({ op: 'health' })).body.registry.reason_code, 'REGISTRY_AVAILABLE');
});

test('RPC proxy validates public methods and never accepts arbitrary destination URLs', async () => {
  const calls = []; const service = createService({ rpc: async (...args) => { calls.push(args); return DEVNET_GENESIS_HASH; } });
  assert.equal((await service.handle({ method: 'POST', op: 'rpc', body: { method: 'getGenesisHash', params: [] } })).status, 200);
  assert.equal((await service.handle({ method: 'POST', op: 'rpc', body: { method: 'requestAirdrop', params: [] } })).status, 400);
  assert.equal((await service.handle({ method: 'POST', op: 'rpc', body: { method: 'getGenesisHash', params: [], url: 'http://127.0.0.1' } })).status, 400);
  assert.equal(calls.length, 1);
});
