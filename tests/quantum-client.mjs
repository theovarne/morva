// These controlled doubles test client orchestration only. Real cryptography and
// hostile-file parsing are exercised separately in quantum-protocol.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveController, ViewOperation } from '../dist/assets/archive-store-source.mjs';

const ID = 'milono:' + 'a'.repeat(64);
const KEY = 'e'.repeat(64);
const HASH = { GENESIS: 'b'.repeat(64), TUN: 'c'.repeat(64), WAKE: 'd'.repeat(64) };
const copy = value => structuredClone(value);
function record(type, sequence) {
  return {
    payload: {
      record_type: type, sequence, specimen_id: ID, state: type === 'TUN' ? 'TUN' : 'ACTIVE',
      created_at: `2026-12-04T00:0${sequence + 1}:00.000Z`,
      previous_record_hash: sequence ? HASH[sequence === 1 ? 'GENESIS' : 'TUN'] : null,
      genesis_record_hash: sequence ? HASH.GENESIS : null,
      data: type === 'GENESIS' ? { public_key: KEY } : { reason: 'user_requested' },
    },
    envelope: { signature: 'test-double-only-' + type }, record_hash: HASH[type],
  };
}
const GENESIS = record('GENESIS', 0), TUN = record('TUN', 1), WAKE = record('WAKE', 2);
function archive(records = [GENESIS]) { return { schema_version: 'milono.archive.v1', specimen_id: ID, records: copy(records), ownership_proofs: [], checkpoints: [] }; }
function head(value) {
  const last = value.records.at(-1);
  return { specimen_id: value.specimen_id, record_hash: last.record_hash, sequence: last.payload.sequence, genesis_record_hash: value.records[0].record_hash, registered_at: '2026-12-04T00:04:00.000Z' };
}
function verification(value, options = {}) {
  const valid = !value.corrupt && (!options.expectedSpecimenId || options.expectedSpecimenId === value.specimen_id)
    && (!options.expectedGenesisHash || options.expectedGenesisHash === value.records[0].record_hash)
    && (!options.expectedPublicKey || options.expectedPublicKey === value.records[0].payload.data.public_key);
  return { valid, checks: [{ id: 'signatures', status: valid ? 'pass' : 'fail', message: valid ? 'Controlled test verifier' : 'Imported signature invalid' }], body: { vector: [1, 2, 3] } };
}
class DeviceDB {
  constructor(items = []) { this.saved = new Map(items.map(item => [item.id, copy(item)])); this.puts = []; this.fail = () => false; }
  async all() { return [...this.saved.values()].map(copy); }
  async get(id) { return copy(this.saved.get(id)); }
  async put(item) {
    this.puts.push(copy(item));
    if (this.fail(item, this.puts.length)) throw new Error('Device read-back failed.');
    this.saved.set(item.id, copy(item)); return copy(item);
  }
}
function setup({ itemOverrides = {}, dbFail, cryptoOverride, controllerOptions = {} } = {}) {
  const publicArchive = archive();
  const item = { id: ID, archive: publicArchive, encryptedKey: { schema_version: 'encrypted-test-double', ciphertext: 'not-a-real-backup' }, verification: verification(publicArchive), registeredHead: head(publicArchive), registeredFresh: true, registryCheckedAt: '2026-12-04T00:04:00.000Z', reference: false, draft: false, pending: null, uncertain: false, savedAt: '2026-12-04T00:04:00.000Z', ...itemOverrides };
  const db = new DeviceDB([item]); if (dbFail) db.fail = dbFail;
  const cryptoCalls = [], walletCalls = [], apiCalls = [];
  const crypto = { async call(method, args = {}) {
    cryptoCalls.push({ method, args: copy(args) });
    if (cryptoOverride) { const custom = await cryptoOverride(method, args); if (custom !== undefined) return custom; }
    if (method === 'verify') return verification(args.archive, args.options);
    if (method === 'parse') return JSON.parse(args.text);
    if (method === 'restore') return { handle: 'restored-key-handle', publicKey: KEY };
    if (method === 'lock') return { locked: true };
    if (method === 'event') return copy(args.input.type === 'TUN' ? TUN : WAKE);
    if (method === 'createSigner') return { handle: 'created-key-handle', publicKey: KEY };
    if (method === 'genesis') return copy(GENESIS);
    if (method === 'protect') return { schema_version: 'encrypted-test-double', ciphertext: 'encrypted-public-test-fixture' };
    if (method === 'fingerprint') return 'f'.repeat(64);
    if (method === 'binding') return '0'.repeat(15712);
    throw new Error('Unexpected worker operation in orchestration test: ' + method);
  } };
  const wallet = {
    subscribe() { return () => {}; },
    getState() { return { connected: true, address: '11111111111111111111111111111111', network: 'solana:devnet' }; },
    async signBinding(payload) { walletCalls.push({ method: 'signBinding', payload: copy(payload) }); return '0'.repeat(128); },
    async checkpoint(input) { walletCalls.push({ method: 'checkpoint', input: copy(input) }); return { signature: 'test-only-transaction', status: 'pending' }; },
  };
  const controller = new ArchiveController({ crypto, db, wallet, ...controllerOptions });
  controller.health = { registry: { available: true }, source: { available: true } };
  controller.items = [item]; controller.current = item; controller.handle = 'existing-key-handle'; controller.keyId = ID;
  const server = { archive: archive() };
  let handler = async (op, body) => {
    if (op === 'archive') return { archive: copy(server.archive), head: head(server.archive) };
    if (op === 'head') return head(server.archive);
    if (op === 'receipt') throw Object.assign(new Error('Receipt not found.'), { status: 404 });
    if (op === 'health') return { registry: { available: true }, source: { available: true }, network: 'solana:devnet' };
    if (op === 'genesis') {
      server.archive = archive([body.record]);
      server.archive.ownership_proofs = [{ payload: { wallet: wallet.getState().address } }];
      return { archive: copy(server.archive), head: head(server.archive), receipt: { idempotency_key: body.idempotency_key, record_hash: body.record.record_hash } };
    }
    if (op === 'event') {
      server.archive = archive([...server.archive.records, body.record]);
      return { archive: copy(server.archive), head: head(server.archive), receipt: { idempotency_key: body.idempotency_key, record_hash: body.record.record_hash } };
    }
    if (op === 'source') return { source: { sample_bytes: '0'.repeat(64) } };
    if (op === 'challenge') return { payload: { specimen_id: ID } };
    throw new Error('Unexpected API operation in orchestration test: ' + op);
  };
  controller.api = async (op, body, query) => {
    apiCalls.push({ op, body: body === undefined ? undefined : copy(body), serialized: body ? JSON.stringify(body) : null, query: copy(query) });
    return handler(op, body, query);
  };
  return { controller, item, db, server, cryptoCalls, walletCalls, apiCalls, setAPI(callback) { handler = callback; }, signCount() { return cryptoCalls.filter(call => ['event', 'genesis', 'binding'].includes(call.method)).length; } };
}
const unknownResponse = () => Object.assign(new Error('Response lost after request.'), { uncertain: true });
const password = ['public', 'orchestration', 'test', 'password'].join('-');
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function reference(idDigit, hashDigit) {
  const id = 'milono:' + idDigit.repeat(64), value = identifiedArchive(id, hashDigit.repeat(64));
  return { id, archive: value, verification: verification(value), reference: true };
}
function identifiedArchive(id, genesisHash, records = [GENESIS]) {
  const value = archive(records); value.specimen_id = id;
  value.records[0].record_hash = genesisHash;
  for (const entry of value.records) entry.payload.specimen_id = id;
  return value;
}
function catalogFetch(entries) {
  return async path => {
    if (path === '/references/index.json') return { json: async () => entries.map(({ archive: _archive, ...entry }) => copy(entry)) };
    const entry = entries.find(candidate => path === '/references/' + candidate.file);
    if (!entry) throw new Error('Unknown reference file');
    return { json: async () => copy(entry.archive) };
  };
}

test('lost response followed by unlock and stale refresh retains exact pending bytes and never re-signs', async () => {
  const h = setup(); let attempts = 0;
  h.setAPI(async (op, body) => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
    if (op === 'receipt') throw Object.assign(new Error('Receipt not found.'), { status: 404 });
    if (op === 'event') {
      if (++attempts === 1) throw unknownResponse();
      h.server.archive = archive([GENESIS, body.record]);
      return { archive: copy(h.server.archive), head: head(h.server.archive), receipt: { idempotency_key: body.idempotency_key, record_hash: body.record.record_hash } };
    }
    throw new Error('Unexpected API operation');
  });
  await assert.rejects(h.controller.transition('TUN'), /Response lost/);
  const pending = JSON.stringify(h.controller.current.pending);
  assert.equal(h.controller.current.uncertain, true);
  assert.equal(h.signCount(), 1);
  await h.controller.unlock(password);
  assert.equal(JSON.stringify(h.controller.current.pending), pending);
  assert.equal(h.controller.current.uncertain, true);
  await h.controller.refreshRegisteredHead();
  assert.equal(JSON.stringify(h.controller.current.pending), pending);
  await assert.rejects(h.controller.transition('TUN'), /Resolve the pending/);
  assert.equal(h.signCount(), 1);
  await h.controller.retry();
  const requests = h.apiCalls.filter(call => call.op === 'event');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].serialized, requests[1].serialized);
  assert.ok(h.apiCalls.findIndex(call => call.op === 'receipt') < h.apiCalls.findLastIndex(call => call.op === 'event'));
  assert.equal(h.controller.current.pending, null);
  assert.equal(h.controller.current.uncertain, false);
  assert.equal(h.controller.current.archive.records.at(-1).record_hash, HASH.TUN);
  assert.equal(h.signCount(), 1);
});

test('accepted but lost submission retries its original idempotency key even when registry has newer successors', async () => {
  const h = setup(); let attempts = 0;
  h.setAPI(async (op, body) => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
    if (op === 'receipt') return { archive: copy(h.server.archive), head: head(h.server.archive), receipt: { idempotency_key: h.controller.current.pending.request.idempotency_key, record_hash: HASH.TUN } };
    if (op === 'event') {
      if (++attempts === 1) { h.server.archive = archive([GENESIS, body.record, WAKE]); throw unknownResponse(); }
      return { archive: copy(h.server.archive), head: head(h.server.archive), receipt: { idempotency_key: body.idempotency_key, record_hash: HASH.TUN } };
    }
    throw new Error('Unexpected API operation');
  });
  await assert.rejects(h.controller.transition('TUN'), /Response lost/);
  const fixed = copy(h.controller.current.pending);
  await h.controller.retry();
  const requests = h.apiCalls.filter(call => call.op === 'event');
  assert.equal(requests.length, 1, 'Receipt-confirmed acceptance must not POST the same event again');
  assert.equal(requests[0].body.idempotency_key, fixed.request.idempotency_key);
  assert.equal(h.apiCalls.find(call => call.op === 'receipt').query.id, fixed.request.idempotency_key);
  assert.equal(h.controller.current.receipt.record_hash, HASH.TUN);
  assert.equal(h.controller.current.registeredHead.record_hash, HASH.WAKE);
  assert.equal(h.controller.current.archive.records.at(-1).payload.state, 'ACTIVE');
  assert.equal(h.controller.current.pending, null);
  assert.equal(h.signCount(), 1);
});

test('a definite event rejection retains rejected bytes, synchronizes the fresh head and waits for a new user action', async () => {
  const h = setup();
  const competingTun = copy(TUN); competingTun.record_hash = '9'.repeat(64);
  h.setAPI(async op => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
    if (op === 'event') {
      h.server.archive = archive([GENESIS, competingTun]);
      throw Object.assign(new Error('The registered head changed.'), { status: 409, uncertain: false });
    }
    throw new Error('Unexpected API operation');
  });
  await assert.rejects(h.controller.transition('TUN'), /head changed/);
  const rejected = copy(h.controller.current.pending);
  assert.equal(h.controller.current.definitiveFailure, true);
  await h.controller.retry();
  assert.deepEqual(h.controller.current.rejectedSubmission, rejected);
  assert.equal(h.controller.current.pending, null);
  assert.equal(h.controller.current.uncertain, false);
  assert.equal(h.controller.current.definitiveFailure, false);
  assert.equal(h.controller.current.registeredHead.record_hash, competingTun.record_hash);
  assert.equal(h.controller.current.archive.records.at(-1).payload.state, 'TUN');
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 1);
  assert.equal(h.signCount(), 1, 'A definite rejection may reopen review, but must not automatically sign a replacement event');
});

test('a definitely rejected genesis with registry 404 keeps its key and signed birth while renewing ownership only after unlock', async () => {
  const oldSubmission = { op: 'genesis', request: { record: copy(GENESIS), ownership: { payload: { nonce: 'old-challenge' }, wallet_signature: 'old-wallet-proof', pq_signature: 'old-specimen-proof' }, idempotency_key: 'old-submission-identifier-0001' } };
  const h = setup({ itemOverrides: { draft: true, pending: copy(oldSubmission), definitiveFailure: true, operationId: oldSubmission.request.idempotency_key } });
  h.controller.handle = null; h.controller.keyId = null;
  h.setAPI(async (op, body) => {
    if (op === 'archive') throw Object.assign(new Error('Birth has not been registered.'), { status: 404 });
    if (op === 'challenge') return { payload: { specimen_id: ID, nonce: 'renewed-challenge' } };
    if (op === 'genesis') return { archive: archive(), head: head(archive()), receipt: { record_hash: HASH.GENESIS, idempotency_key: body.idempotency_key } };
    throw new Error('Unexpected API operation');
  });
  await assert.rejects(h.controller.retry(), /Unlock this draft/);
  assert.deepEqual(h.controller.current.rejectedSubmission, oldSubmission);
  assert.equal(h.apiCalls.filter(call => call.op === 'challenge').length, 0);
  assert.equal(h.cryptoCalls.filter(call => call.method === 'createSigner').length, 0);
  await h.controller.unlock(password);
  await h.controller.retry();
  const request = h.apiCalls.find(call => call.op === 'genesis').body;
  assert.deepEqual(request.record, GENESIS);
  assert.notEqual(request.idempotency_key, oldSubmission.request.idempotency_key);
  assert.equal(request.ownership.payload.nonce, 'renewed-challenge');
  assert.equal(h.cryptoCalls.filter(call => ['createSigner', 'genesis', 'event'].includes(call.method)).length, 0);
  assert.equal(h.cryptoCalls.filter(call => call.method === 'binding').length, 1);
  assert.equal(h.controller.current.draft, false);
});

test('failed durable pending save prevents both the initial submit and every retry from reaching the registry', async () => {
  const h = setup({ dbFail: item => Boolean(item.pending) });
  await assert.rejects(h.controller.transition('TUN'), /Device read-back failed/);
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 0);
  assert.equal(h.controller.current.archive.records.at(-1).record_hash, HASH.GENESIS);
  assert.equal(h.signCount(), 1);
  await assert.rejects(h.controller.retry(), /Device read-back failed/);
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 0, 'Never POST signed bytes that failed the durable pending-save barrier');
  assert.equal(h.signCount(), 1);
  assert.equal(h.controller.activities.some(activity => activity.message.startsWith('Registered ')), false);
});

test('registry acceptance survives device-save failure and a second failed refresh cannot clear the save warning', async () => {
  const h = setup({ dbFail: item => item.archive?.records.length > 1 && !item.pending });
  await assert.rejects(h.controller.transition('TUN'), /Device read-back failed/);
  assert.equal(h.controller.current.archive.records.at(-1).record_hash, HASH.TUN, 'An accepted registry head is not rolled back to the old device head');
  assert.equal(h.controller.current.registeredHead.record_hash, HASH.TUN);
  assert.equal(h.controller.current.saveUnconfirmed, true);
  assert.equal(h.controller.activities.some(activity => activity.message.startsWith('Registered ')), false);
  await assert.rejects(h.controller.transition('WAKE'), /Resolve the pending/);
  await assert.rejects(h.controller.retry(), /Device read-back failed/);
  assert.equal(h.controller.current.saveUnconfirmed, true, 'Unsuccessful device read-back must keep the save-unconfirmed gate');
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 1);
  assert.equal(h.signCount(), 1);
});

test('malformed or invalid public imports preserve the current valid archive and its local copy', async () => {
  const h = setup(); const previous = h.controller.current, durable = await h.db.get(ID);
  await assert.rejects(h.controller.importPublic('not JSON'));
  assert.equal(h.controller.current, previous);
  const corrupted = archive(); corrupted.corrupt = true;
  await assert.rejects(h.controller.importPublic(JSON.stringify(corrupted)), /signature invalid/);
  assert.equal(h.controller.current, previous);
  assert.deepEqual(await h.db.get(ID), durable);
  const checks = h.cryptoCalls.filter(call => call.method === 'verify');
  assert.equal(checks.at(-1).args.options.expectedGenesisHash, HASH.GENESIS);
  assert.equal(h.controller.busy, false);
});

test('a public-only import remains read-only even if an old signer handle is still present', async () => {
  const h = setup(); h.controller.items = [];
  await h.controller.importPublic(JSON.stringify(archive()));
  assert.equal(h.controller.current.reference, true);
  assert.equal(h.controller.current.imported, true);
  assert.equal(h.controller.current.encryptedKey, undefined);
  await assert.rejects(h.controller.transition('TUN'), /read-only/);
  await assert.rejects(h.controller.unlock(password), /matching encrypted key backup/);
  assert.equal(h.signCount(), 0);
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 0);
});

test('text key-backup restoration retains original text and exports it without double JSON encoding', async t => {
  const h = setup(); h.controller.items = [];
  await h.controller.importPublic(JSON.stringify(archive()));
  const raw = '{\n  "schema_version": "encrypted-test-double",\n  "ciphertext": "public-test-value"\n}\n';
  await h.controller.unlock(password, raw);
  assert.equal(h.cryptoCalls.find(call => call.method === 'restore').args.backup, raw);
  assert.equal(h.controller.current.encryptedKey, raw);
  let captured, link, clicked = false;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement(type) { assert.equal(type, 'a'); return link = { click() { clicked = true; } }; } } });
  t.after(() => previousDocument ? Object.defineProperty(globalThis, 'document', previousDocument) : delete globalThis.document);
  t.mock.method(URL, 'createObjectURL', blob => { captured = blob; return 'blob:controlled-orchestration-test'; });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0; });
  h.controller.exportBackup();
  assert.equal(clicked, true);
  assert.match(link.download, /^qunorin-[a-f0-9]{12}-encrypted-key\.json$/);
  assert.equal(await captured.text(), raw);
  assert.equal(typeof JSON.parse(await captured.text()), 'object');
});

test('draft, unknown, unsaved, unsynchronized or other-owner records cannot invoke wallet checkpoint signing', async () => {
  for (const itemOverrides of [
    { draft: true }, { registeredHead: undefined }, { uncertain: true }, { saveUnconfirmed: true },
    { registeredHead: { record_hash: HASH.TUN } }, { pending: { op: 'event', request: { record: TUN } } },
  ]) {
    const h = setup({ itemOverrides });
    await assert.rejects(h.controller.anchor(), /synchronized registered archive/);
    assert.equal(h.walletCalls.filter(call => call.method === 'checkpoint').length, 0);
    assert.equal(h.apiCalls.filter(call => call.op === 'checkpoint').length, 0);
    assert.equal(h.controller.busy, false);
  }
  const h = setup();
  h.controller.current.archive.ownership_proofs = [{ payload: { wallet: '11111111111111111111111111111112' } }];
  assert.notEqual(h.controller.wallet.getState().address, h.controller.current.archive.ownership_proofs[0].payload.wallet);
  await assert.rejects(h.controller.anchor(), /wallet bound to this specimen/);
  assert.equal(h.walletCalls.filter(call => call.method === 'checkpoint').length, 0);
  assert.equal(h.apiCalls.filter(call => call.op === 'checkpoint').length, 0);
  assert.equal(h.db.puts.length, 0);
  assert.equal(h.controller.busy, false);
});

test('a public reference checkpoint can be freshly verified without wallet, registry POST or persistence', async () => {
  const publicArchive = archive();
  const checkpoint = { network: 'solana:devnet', signature: '4'.repeat(88), wallet: '11111111111111111111111111111111', specimen_id: ID, record_hash: HASH.GENESIS };
  publicArchive.checkpoints = [checkpoint];
  const independentCalls = [];
  const rpc = async () => { throw new Error('Only the injected independent verifier may use this RPC double'); };
  const confirmed = { valid: true, status: 'confirmed', signature: checkpoint.signature, recordHash: checkpoint.record_hash, slot: 123 };
  const h = setup({
    itemOverrides: { archive: publicArchive, reference: true, imported: true, encryptedKey: undefined, registeredHead: undefined },
    controllerOptions: { checkpointRpc: rpc, checkpointVerifier: async input => { independentCalls.push(input); return confirmed; } },
  });
  h.controller.wallet.getState = () => ({ connected: false, address: null, network: 'solana:devnet' });
  h.db.fail = () => true;
  h.setAPI(async () => { throw new Error('A public checkpoint inspection must not call the registry'); });
  const before = JSON.stringify(h.controller.current.archive);
  const result = await h.controller.checkCheckpoint();
  assert.deepEqual(result, confirmed);
  assert.equal(independentCalls.length, 1);
  assert.deepEqual(independentCalls[0], { rpc, signature: checkpoint.signature, wallet: checkpoint.wallet, specimenId: ID, recordHash: HASH.GENESIS, network: 'solana:devnet' });
  assert.equal(h.controller.current.checkedCheckpoint, confirmed);
  assert.equal(h.controller.current.freshCheckpoint.status, 'confirmed');
  assert.ok(Number.isFinite(Date.parse(h.controller.current.freshCheckpoint.checkedAt)));
  assert.equal(h.controller.current.reference, true);
  assert.equal(JSON.stringify(h.controller.current.archive), before);
  assert.equal(h.db.puts.length, 0);
  assert.equal(h.apiCalls.length, 0);
  assert.equal(h.walletCalls.length, 0);
  assert.equal(h.signCount(), 0);
});

test('a restored personal archive checks its public checkpoint attachment read-only while an existing attempt stays authoritative', async () => {
  const value = archive();
  const owner = '11111111111111111111111111111111';
  value.ownership_proofs = [{ payload: { wallet: owner } }];
  value.checkpoints = [{ network: 'solana:devnet', signature: '4'.repeat(88), wallet: '11111111111111111111111111111112', specimen_id: ID, record_hash: HASH.GENESIS }];
  const independent = [];
  const h = setup({ itemOverrides: { archive: value }, controllerOptions: { checkpointVerifier: async input => { independent.push(input); return { valid: false, status: 'rejected', reason: 'Wallet signer does not match the bound owner.' }; } } });
  h.controller.wallet.getState = () => ({ connected: false, address: null, network: 'solana:devnet' });
  const before = JSON.stringify(h.controller.current.archive);
  const checked = await h.controller.checkCheckpoint();
  assert.equal(checked.status, 'rejected');
  assert.equal(independent[0].wallet, owner, 'A mutable attachment cannot redefine the ownership verifier context');
  assert.equal(independent[0].recordHash, HASH.GENESIS);
  assert.equal(h.walletCalls.length, 0); assert.equal(h.apiCalls.length, 0); assert.equal(h.db.puts.length, 0);
  assert.equal(JSON.stringify(h.controller.current.archive), before);
  const attempt = { signature: '5'.repeat(88), status: 'status_unknown', specimenId: ID, recordHash: HASH.GENESIS };
  h.controller.current.checkpointPending = copy(attempt);
  let received;
  h.controller.wallet.checkCheckpoint = async pending => { received = copy(pending); return { ...pending, valid: false, status: 'pending' }; };
  await h.controller.checkCheckpoint();
  assert.deepEqual(received, attempt);
  assert.equal(independent.length, 1, 'An original pending attempt cannot be silently replaced by an archive attachment');
  assert.equal(h.walletCalls.length, 0); assert.equal(h.apiCalls.length, 0); assert.equal(h.signCount(), 0);
});

test('select rechecks device bytes instead of trusting a cached verification result', async () => {
  const h = setup(); const previous = h.controller.current;
  const corrupt = { ...copy(h.item), id: ID + '-corrupted-device-copy', archive: { ...archive(), corrupt: true }, verification: { valid: true } };
  h.controller.items.push(corrupt);
  await assert.rejects(h.controller.select(corrupt.id), /failed verification/);
  assert.equal(h.controller.current, previous);
  assert.equal(h.cryptoCalls.filter(call => call.method === 'verify').length, 1);
});

test('repeated clicks during an unresolved submission do not generate or submit a second record', async () => {
  const h = setup(); let begin, finish;
  const submissionStarted = new Promise(resolve => { begin = resolve; });
  const submissionResponse = new Promise(resolve => { finish = resolve; });
  h.setAPI(async op => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
    if (op === 'event') { begin(); return submissionResponse; }
    throw new Error('Unexpected API operation');
  });
  const first = h.controller.transition('TUN');
  await submissionStarted;
  await assert.rejects(h.controller.transition('TUN'), /Wait for the current operation/);
  assert.equal(h.signCount(), 1);
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 1);
  const accepted = archive([GENESIS, TUN]);
  finish({ archive: accepted, head: head(accepted), receipt: { record_hash: HASH.TUN } });
  await first;
  assert.equal(h.controller.current.archive.records.at(-1).record_hash, HASH.TUN);
});

test('manifest birth anchors survive initialize, reference selection, explicit verify and known-reference import', async () => {
  const h = setup(); h.db.saved.clear();
  const otherId = 'milono:' + '1'.repeat(64), otherHash = '2'.repeat(64);
  h.controller.fetch = catalogFetch([
    { label: 'Reference A', file: 'reference-a.json', id: ID, genesis_hash: HASH.GENESIS, archive: archive() },
    { label: 'Reference B', file: 'reference-b.json', id: otherId, genesis_hash: otherHash, archive: identifiedArchive(otherId, otherHash) },
  ]);
  await h.controller.initialize();
  assert.equal(h.controller.current.id, ID);
  assert.equal(h.controller.state().unlocked, false);
  const referenceA = h.controller.references[0];
  await h.controller.select(otherId);
  const validCurrent = h.controller.current;
  const foreignId = 'milono:' + '7'.repeat(64), foreignHash = '8'.repeat(64);
  referenceA.archive = identifiedArchive(foreignId, foreignHash);
  referenceA.id = foreignId; // Even replacement of an item's reported id cannot replace its manifest anchor.
  await assert.rejects(h.controller.select(foreignId), /failed verification/);
  assert.equal(h.controller.current, validCurrent);
  const result = await h.controller.verify(referenceA.archive);
  assert.equal(result.valid, false);
  const explicit = h.cryptoCalls.filter(call => call.method === 'verify').at(-1);
  assert.equal(explicit.args.options.expectedSpecimenId, ID);
  assert.equal(explicit.args.options.expectedGenesisHash, HASH.GENESIS);
  const substitutedBirth = archive(); substitutedBirth.records[0].record_hash = foreignHash;
  await assert.rejects(h.controller.importPublic(JSON.stringify(substitutedBirth)), /signature invalid/);
  assert.equal(h.controller.current, validCurrent);
});

test('unknown imports get no self-reported identity anchor while a known local birth keeps its saved key and hash', async () => {
  const h = setup();
  const known = h.controller.verificationOptions(h.item);
  assert.deepEqual(known, { expectedSpecimenId: ID, expectedGenesisHash: HASH.GENESIS, expectedPublicKey: KEY });
  const unknownId = 'milono:' + '5'.repeat(64), unknownHash = '6'.repeat(64);
  const unknown = identifiedArchive(unknownId, unknownHash);
  await h.controller.importPublic(JSON.stringify(unknown));
  assert.deepEqual(h.cryptoCalls.filter(call => call.method === 'verify').at(-1).args.options, {});
  assert.equal(h.controller.current.reference, true);
  const before = h.controller.current;
  const forgedKnown = archive(); forgedKnown.records[0].payload.data.public_key = '0'.repeat(64);
  await assert.rejects(h.controller.importPublic(JSON.stringify(forgedKnown)), /signature invalid/);
  assert.equal(h.controller.current, before);
  assert.deepEqual(h.controller.verificationOptions(h.item), known);
});

test('personal creation and TUN reopen locally with a locked key despite offline reference or registry, then unlock-sync and WAKE', async () => {
  const h = setup(); h.db.saved.clear(); h.controller.items = [];
  const referenceId = 'milono:' + '1'.repeat(64), referenceHash = '2'.repeat(64);
  h.controller.fetch = catalogFetch([{ file: 'reference-a.json', id: referenceId, genesis_hash: referenceHash, archive: identifiedArchive(referenceId, referenceHash) }]);
  await h.controller.initialize();
  await h.controller.create(password);
  const born = copy(h.controller.current.archive.records[0]);
  await h.controller.transition('TUN');
  const sealed = copy(h.controller.current.archive);
  assert.equal((await h.db.all()).find(item => item.kind === 'personal-selection').specimen_id, ID);
  const reopened = new ArchiveController({ crypto: h.controller.crypto, db: h.db, wallet: h.controller.wallet, fetch: async () => { throw new Error('Offline static reference fetch'); } });
  const offlineRequests = [];
  reopened.api = async op => { offlineRequests.push(op); throw new Error('Registry offline'); };
  await reopened.initialize();
  assert.deepEqual(reopened.current.archive, sealed);
  assert.equal(reopened.current.id, ID);
  assert.equal(reopened.current.archive.records.at(-1).payload.state, 'TUN');
  assert.equal(reopened.state().unlocked, false);
  assert.equal(reopened.handle, null);
  assert.equal(reopened.keyId, null);
  assert.deepEqual(offlineRequests, ['health'], 'Opening saved bytes must not require a registered-head read');
  assert.equal((await reopened.verify()).valid, true);
  assert.deepEqual(offlineRequests, ['health']);
  assert.equal(reopened.capabilities().wake.allowed, false);
  assert.equal(reopened.capabilities().exportPublic.allowed, true);
  assert.equal(reopened.capabilities().exportBackup.allowed, true);
  reopened.api = h.controller.api;
  reopened.health = { registry: { available: true }, source: { available: false, checked_at: null } };
  await reopened.unlock(password);
  assert.equal(reopened.state().unlocked, true);
  assert.equal(reopened.current.registeredHead.record_hash, HASH.TUN);
  await reopened.transition('WAKE');
  assert.deepEqual(reopened.current.archive.records[0], born);
  assert.deepEqual(reopened.current.archive.records.map(record => record.payload.record_type), ['GENESIS', 'TUN', 'WAKE']);
  assert.equal(reopened.current.archive.specimen_id, ID);
});

test('unknown signed submissions outrank remembered selection and pending checkpoints on reopen', async () => {
  const h = setup();
  const first = copy(h.item);
  first.pending = { op: 'event', request: { record: copy(TUN), idempotency_key: 'fixed-unknown-request-0001', expected_head_hash: HASH.GENESIS, specimen_id: ID } };
  first.uncertain = true;
  const secondId = 'milono:' + '4'.repeat(64), secondHash = '5'.repeat(64);
  const second = { ...copy(h.item), id: secondId, archive: identifiedArchive(secondId, secondHash), checkpointPending: { status: 'pending' }, savedAt: '2026-12-04T23:00:00.000Z' };
  h.db.saved = new Map([[first.id, first], [second.id, second], ['selected', { id: 'metadata:personal-selection:v1', kind: 'personal-selection', specimen_id: secondId }]]);
  const referenceId = 'milono:' + '6'.repeat(64), referenceHash = '7'.repeat(64);
  h.controller.fetch = catalogFetch([{ file: 'reference-a.json', id: referenceId, genesis_hash: referenceHash, archive: identifiedArchive(referenceId, referenceHash) }]);
  let checkpointRestores = 0; h.controller.wallet.restoreCheckpoint = () => { checkpointRestores++; };
  await h.controller.initialize();
  assert.equal(h.controller.current.id, ID);
  assert.deepEqual(h.controller.current.pending, first.pending);
  assert.equal(h.controller.current.uncertain, true);
  assert.equal(h.controller.state().unlocked, false);
  assert.equal(checkpointRestores, 0);
  assert.equal(h.controller.capabilities().retry.allowed, true);
  assert.equal(h.controller.capabilities().seal.allowed, false);
});

test('a persisted matching registry head is stale after reopening and only a fresh successful check reopens checkpoint signing', async () => {
  const value = archive(); value.ownership_proofs = [{ payload: { wallet: '11111111111111111111111111111111' } }];
  const h = setup({ itemOverrides: { archive: value } });
  h.server.archive = copy(value);
  const referenceId = 'milono:' + '1'.repeat(64), referenceHash = '2'.repeat(64);
  const reopened = new ArchiveController({ crypto: h.controller.crypto, db: h.db, wallet: h.controller.wallet, fetch: catalogFetch([{ file: 'reference-a.json', id: referenceId, genesis_hash: referenceHash, archive: identifiedArchive(referenceId, referenceHash) }]) });
  reopened.api = h.controller.api;
  await reopened.initialize();
  assert.equal(reopened.current.id, ID);
  assert.equal(reopened.current.registeredHead.record_hash, HASH.GENESIS);
  assert.equal(reopened.current.registeredFresh, false);
  assert.equal(reopened.capabilities().anchor.allowed, false);
  await reopened.verify();
  assert.equal(reopened.current.registeredFresh, false, 'Local signature verification is not a registry freshness query');
  await assert.rejects(reopened.anchor(), /synchronized registered archive/);
  assert.equal(h.walletCalls.length, 0);
  await reopened.checkLatest();
  assert.equal(reopened.current.registeredFresh, true);
  assert.ok(Number.isFinite(Date.parse(reopened.current.registryCheckedAt)));
  assert.equal(reopened.capabilities().anchor.allowed, true);
});

test('receipt lookup failure keeps the exact unknown request without another POST or signature', async () => {
  const h = setup();
  h.setAPI(async (op) => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
    if (op === 'event') throw unknownResponse();
    if (op === 'receipt') throw Object.assign(new Error('Receipt service unavailable'), { status: 503, uncertain: true });
    throw new Error('Unexpected API operation');
  });
  await assert.rejects(h.controller.transition('TUN'), /Response lost/);
  const fixed = JSON.stringify(h.controller.current.pending);
  await assert.rejects(h.controller.retry(), /Receipt service unavailable/);
  assert.equal(JSON.stringify(h.controller.current.pending), fixed);
  assert.equal(h.apiCalls.filter(call => call.op === 'event').length, 1);
  assert.equal(h.signCount(), 1);
});

test('capabilities and business guards agree across locked, reference, imported, pending, busy and unavailable states', async () => {
  const h = setup();
  h.item.archive.ownership_proofs = [{ payload: { wallet: h.controller.wallet.getState().address } }];
  const names = ['create', 'seal', 'wake', 'anchor', 'unlock', 'retry', 'checkLatest', 'exportPublic', 'exportBackup'];
  assert.deepEqual(Object.keys(h.controller.capabilities()), names);
  assert.equal(h.controller.capabilities().seal.allowed, true);
  assert.equal(h.controller.capabilities().wake.allowed, false);
  assert.equal(h.controller.capabilities().anchor.allowed, true);
  h.controller.handle = null;
  assert.equal(h.controller.capabilities().seal.allowed, false);
  assert.match(h.controller.capabilities().seal.reason, /Unlock/);
  assert.equal(h.controller.capabilities().anchor.allowed, true, 'Wallet checkpoint authority is independent of an unlocked PQ key');
  await assert.rejects(h.controller.transition('TUN'), /Unlock/);
  h.controller.health.registry.available = false;
  assert.equal(h.controller.capabilities().create.allowed, false);
  assert.equal(h.controller.capabilities().unlock.allowed, false);
  assert.equal(h.controller.capabilities().checkLatest.allowed, true);
  assert.equal(h.controller.capabilities().exportPublic.allowed, true);
  assert.equal(h.controller.capabilities().exportBackup.allowed, true);
  await assert.rejects(h.controller.create(password), /unavailable/);
  h.controller.health.registry.available = true;
  h.controller.health.source = { available: false, checked_at: '2026-12-04T00:00:00.000Z' };
  assert.equal(h.controller.capabilities().create.allowed, true, 'A previous QRNG failure cannot permanently block a fresh on-demand attempt');
  h.controller.current = { ...h.item, reference: true, imported: true, encryptedKey: undefined };
  assert.equal(h.controller.capabilities().unlock.allowed, true, 'Imported views may offer a matching backup-file restoration');
  assert.equal(h.controller.capabilities().seal.allowed, false);
  assert.equal(h.controller.capabilities().exportBackup.allowed, false);
  h.controller.current.imported = false;
  assert.equal(h.controller.capabilities().unlock.allowed, false);
  h.controller.busy = true;
  for (const capability of Object.values(h.controller.state().capabilities)) { assert.equal(capability.allowed, false); assert.match(capability.reason, /Wait/); }
  assert.equal(h.signCount(), 0);
});

test('a rejected backup or mismatched registered genesis preserves the valid item and existing signer', async () => {
  const h = setup({ cryptoOverride: method => { if (method === 'restore') throw new Error('Incorrect backup password'); } });
  const before = h.controller.current, saved = await h.db.get(ID), handle = h.controller.handle;
  await assert.rejects(h.controller.unlock(password), /Incorrect backup/);
  assert.equal(h.controller.current, before);
  assert.equal(h.controller.handle, handle);
  assert.deepEqual(await h.db.get(ID), saved);
  const other = setup();
  const original = other.controller.current;
  other.setAPI(async op => {
    if (op === 'archive') { const value = archive(); value.records[0].record_hash = '0'.repeat(64); return { archive: value, head: head(value) }; }
    throw new Error('Unexpected API operation');
  });
  await assert.rejects(other.controller.unlock(password), /identity did not match/);
  assert.equal(other.controller.current, original);
  assert.equal(other.controller.handle, 'existing-key-handle');
  assert.ok(other.cryptoCalls.some(call => call.method === 'lock' && call.args.handle === 'restored-key-handle'));
});

test('tamper reports the actual changed field or middle record and never changes, saves or signs the original', async () => {
  const h = setup({ cryptoOverride: method => method === 'verify' ? { valid: false, checks: [{ id: 'history', status: 'fail', message: 'Controlled tamper result' }] } : undefined });
  h.controller.current.archive = archive([GENESIS, TUN, WAKE]);
  const original = JSON.stringify(h.controller.current.archive);
  const gap = await h.controller.tamper('gap', 0);
  assert.deepEqual(gap.experiment, { kind: 'gap', index: 1, path: 'records[1]', before: { record_type: 'TUN', sequence: 1, record_hash: HASH.TUN }, after: null, summary: 'Removed interior TUN record at array index 1; the original archive is unchanged.' });
  const field = await h.controller.tamper('field', 2);
  assert.equal(field.experiment.path, 'records[2].payload.created_at');
  assert.notEqual(field.experiment.before, field.experiment.after);
  const signature = await h.controller.tamper('signature', 1);
  assert.equal(signature.experiment.path, 'records[1].envelope.signature');
  assert.notEqual(signature.experiment.before, signature.experiment.after);
  const key = await h.controller.tamper('key', 2);
  assert.equal(key.experiment.index, 0);
  assert.equal(key.experiment.path, 'records[0].payload.data.public_key');
  assert.equal(JSON.stringify(h.controller.current.archive), original);
  assert.equal(h.apiCalls.length, 0); assert.equal(h.db.puts.length, 0); assert.equal(h.signCount(), 0);
  h.controller.current.archive = archive([GENESIS, TUN]);
  await assert.rejects(h.controller.tamper('gap'), /at least three signed records/);
});

test('registry query distinguishes checking, empty, error and found without changing offline integrity', async () => {
  const h = setup(); const original = JSON.stringify(h.item.archive), loading = deferred();
  h.setAPI(async op => op === 'health' ? { registry: { available: true } } : loading.promise);
  const empty = h.controller.checkLatest();
  assert.equal(h.controller.state().registryQuery.status, 'checking');
  loading.reject(Object.assign(new Error('No registered archive found.'), { status: 404 }));
  assert.deepEqual(await empty, { status: 'empty', specimenId: ID });
  assert.equal(h.controller.state().registryQuery.status, 'empty');
  assert.equal(h.controller.state().registryQuery.specimenId, ID);
  assert.equal(JSON.stringify(h.item.archive), original);
  assert.equal(h.item.verification.valid, true);
  h.setAPI(async op => { if (op === 'health') return { registry: { available: true } }; throw Object.assign(new Error('Registry unavailable'), { status: 503 }); });
  await assert.rejects(h.controller.checkLatest(), /Registry unavailable/);
  assert.equal(h.controller.state().registryQuery.status, 'error');
  h.setAPI(async op => op === 'health' ? { registry: { available: true } } : { archive: copy(h.server.archive), head: head(h.server.archive) });
  await h.controller.checkLatest();
  assert.equal(h.controller.state().registryQuery.status, 'found');
  assert.equal(h.controller.busy, false); assert.equal(h.signCount(), 0);
});

test('selection and same-id public import clear transient registry results rather than reviving old errors', async () => {
  const h = setup(), other = reference('1', '2'); h.controller.references = [other];
  h.controller.registryResult(h.item, 'empty', 'No registered archive found for this specimen.');
  await h.controller.select(other.id);
  assert.deepEqual(h.controller.state().registryQuery, { status: 'idle', specimenId: other.id });
  await h.controller.select(ID);
  assert.deepEqual(h.controller.state().registryQuery, { status: 'idle', specimenId: ID });
  h.controller.registryResult(h.item, 'error', 'Previous request failed');
  const revision = h.controller.viewRevision;
  await h.controller.importPublic(JSON.stringify(archive()));
  assert.equal(h.controller.viewRevision, revision + 1);
  assert.deepEqual(h.controller.state().registryQuery, { status: 'idle', specimenId: ID });
  assert.equal(h.controller.current.imported, true); assert.equal(h.signCount(), 0);
});

test('a slower earlier selection cannot replace the newer verified selection', async () => {
  const waiting = deferred(), other = reference('1', '2'), latest = reference('3', '4');
  const h = setup({ cryptoOverride: (method, args) => method === 'verify' && args.archive.specimen_id === other.id ? waiting.promise : undefined });
  h.controller.references = [other, latest];
  const stale = assert.rejects(h.controller.select(other.id), { code: 'VIEW_CHANGED' });
  await h.controller.select(latest.id);
  waiting.resolve(verification(other.archive)); await stale;
  assert.equal(h.controller.current, latest); assert.equal(h.controller.state().registryQuery.specimenId, latest.id);
  assert.equal(h.signCount(), 0);
});

test('an in-flight selection cannot overwrite a completed public import', async () => {
  const waiting = deferred(), other = reference('1', '2'), imported = reference('3', '4');
  const h = setup({ cryptoOverride: (method, args) => method === 'verify' && args.archive.specimen_id === other.id ? waiting.promise : undefined });
  h.controller.references = [other];
  const stale = assert.rejects(h.controller.select(other.id), { code: 'VIEW_CHANGED' });
  await h.controller.importPublic(JSON.stringify(imported.archive));
  waiting.resolve(verification(other.archive)); await stale;
  assert.equal(h.controller.current.id, imported.id); assert.equal(h.controller.current.imported, true);
  assert.equal(h.controller.state().registryQuery.status, 'idle'); assert.equal(h.signCount(), 0);
});

test('a delayed registered-head response cannot replace a different selected specimen', async () => {
  const h = setup(), waiting = deferred(), other = reference('1', '2');
  h.controller.references = [other]; h.setAPI(async () => waiting.promise);
  const stale = assert.rejects(h.controller.refreshRegisteredHead(), { code: 'VIEW_CHANGED' });
  await h.controller.select(other.id);
  waiting.resolve({ archive: archive([GENESIS, TUN]), head: head(archive([GENESIS, TUN])) }); await stale;
  assert.equal(h.controller.current, other);
  assert.deepEqual(h.controller.state().registryQuery, { status: 'idle', specimenId: other.id });
  assert.equal(h.db.puts.filter(item => item.archive?.records.length > 1).length, 0);
  assert.equal(h.signCount(), 0);
});

test('a delayed failure from a previous view cannot attach an error to the new selection', async () => {
  const h = setup(), waiting = deferred(), other = reference('1', '2');
  h.controller.references = [other]; h.setAPI(async () => waiting.promise);
  const failed = assert.rejects(h.controller.refreshRegisteredHead(), /Previous service failure/);
  await h.controller.select(other.id);
  waiting.reject(Object.assign(new Error('Previous service failure'), { status: 503 })); await failed;
  assert.deepEqual(h.controller.state().registryQuery, { status: 'idle', specimenId: other.id });
  assert.doesNotMatch(h.controller.message, /Previous service failure/);
});

test('overlapping reads of the same specimen keep the newer verified head', async () => {
  const h = setup(), waiting = deferred(); let calls = 0;
  h.setAPI(async () => ++calls === 1 ? waiting.promise : { archive: archive([GENESIS, TUN, WAKE]), head: head(archive([GENESIS, TUN, WAKE])) });
  const stale = assert.rejects(h.controller.refreshRegisteredHead(), { code: 'VIEW_CHANGED' });
  await h.controller.refreshRegisteredHead();
  waiting.resolve({ archive: archive([GENESIS, TUN]), head: head(archive([GENESIS, TUN])) }); await stale;
  assert.equal(h.controller.current.archive.records.at(-1).record_hash, HASH.WAKE);
  assert.equal(h.controller.state().registryQuery.status, 'found'); assert.equal(h.signCount(), 0);
});

test('an earlier health failure does not invalidate a later view or overwrite a newer service result', async () => {
  const h = setup(), waiting = deferred(), other = reference('1', '2'); let calls = 0;
  other.registeredFresh = true; h.controller.references = [other];
  h.setAPI(async () => ++calls === 1 ? waiting.promise : { registry: { available: true } });
  const previous = h.controller.refreshHealth();
  await h.controller.select(other.id); await h.controller.refreshHealth();
  waiting.reject(new Error('Old health failure')); await previous;
  assert.equal(h.controller.health.registry.available, true); assert.equal(other.registeredFresh, true);
  assert.equal(h.controller.state().registryQuery.status, 'idle');
});

test('a UI file reader cannot adopt an unrelated view while awaiting public file text', async () => {
  const h = setup(), file = deferred(), view = new ViewOperation(h.controller), other = reference('1', '2');
  h.controller.references = [other];
  const read = (async () => { const value = await file.promise; return view.change(() => h.controller.importPublic(value)); })();
  const stale = assert.rejects(read, { code: 'VIEW_CHANGED' });
  await h.controller.select(other.id);
  view.followOwnedView(); // Rendering another view must not rebind the reader.
  assert.equal(view.isCurrent(), false);
  file.resolve(JSON.stringify(archive())); await stale;
  assert.equal(h.controller.current, other);
  assert.equal(h.cryptoCalls.filter(call => call.method === 'parse').length, 0);
});

test('UI view ownership follows its own import task but never another operation', async () => {
  const h = setup(), view = new ViewOperation(h.controller), other = reference('1', '2');
  h.controller.addEventListener('change', () => view.followOwnedView());
  await view.change(() => h.controller.importPublic(JSON.stringify(other.archive)));
  assert.equal(view.isCurrent(), true);
  const third = reference('3', '4');
  await h.controller.importPublic(JSON.stringify(third.archive));
  view.followOwnedView();
  assert.equal(view.isCurrent(), false);
  await assert.rejects(view.change(() => h.controller.select(ID)), { code: 'VIEW_CHANGED' });
  assert.equal(h.controller.current.id, third.id);
});
