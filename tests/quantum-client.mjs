// These controlled doubles test client orchestration only. Real cryptography and
// hostile-file parsing are exercised separately in quantum-protocol.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveController } from '../dist/assets/archive-store-source.mjs';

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
    && (!options.expectedGenesisHash || options.expectedGenesisHash === value.records[0].record_hash);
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
  const item = { id: ID, archive: publicArchive, encryptedKey: { schema_version: 'encrypted-test-double', ciphertext: 'not-a-real-backup' }, verification: verification(publicArchive), registeredHead: head(publicArchive), reference: false, draft: false, pending: null, uncertain: false, savedAt: '2026-12-04T00:04:00.000Z', ...itemOverrides };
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
  controller.items = [item]; controller.current = item; controller.handle = 'existing-key-handle'; controller.keyId = ID;
  const server = { archive: archive() };
  let handler = async (op, body) => {
    if (op === 'archive') return { archive: copy(server.archive), head: head(server.archive) };
    if (op === 'head') return head(server.archive);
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

test('lost response followed by unlock and stale refresh retains exact pending bytes and never re-signs', async () => {
  const h = setup(); let attempts = 0;
  h.setAPI(async (op, body) => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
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
  assert.equal(h.controller.current.pending, null);
  assert.equal(h.controller.current.uncertain, false);
  assert.equal(h.controller.current.archive.records.at(-1).record_hash, HASH.TUN);
  assert.equal(h.signCount(), 1);
});

test('accepted but lost submission retries its original idempotency key even when registry has newer successors', async () => {
  const h = setup(); let attempts = 0;
  h.setAPI(async (op, body) => {
    if (op === 'archive') return { archive: copy(h.server.archive), head: head(h.server.archive) };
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
  assert.equal(requests[1].body.idempotency_key, fixed.request.idempotency_key);
  assert.equal(requests[1].serialized, requests[0].serialized);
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
  const h = setup({ dbFail: item => item.archive.records.length > 1 && !item.pending });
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
  let captured, clicked = false;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement(type) { assert.equal(type, 'a'); return { click() { clicked = true; } }; } } });
  t.after(() => previousDocument ? Object.defineProperty(globalThis, 'document', previousDocument) : delete globalThis.document);
  t.mock.method(URL, 'createObjectURL', blob => { captured = blob; return 'blob:controlled-orchestration-test'; });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0; });
  h.controller.exportBackup();
  assert.equal(clicked, true);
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
