import { SITE_CONFIG } from './site-config.js';
import { WalletController } from './wallet-source.mjs';
import { confirmCheckpoint, createRpcClient } from '../../lib/solana.mjs';

export const easternTime = value => value ? new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short',
}).format(new Date(value)) : '—';
export const shortHash = (value, n = 12) => value ? `${value.slice(0, n)}…${value.slice(-6)}` : '—';
export const bytesOf = value => new TextEncoder().encode(JSON.stringify(value)).length;

class CryptoWorker {
  constructor() {
    this.worker = new Worker(new URL('./crypto-worker.js', import.meta.url), { type: 'module' });
    this.pending = new Map();
    this.worker.onmessage = ({ data }) => {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      data.error ? pending.reject(Object.assign(new Error(data.error.message), { code: data.error.code })) : pending.resolve(data.result);
    };
    this.worker.onerror = () => {
      for (const pending of this.pending.values()) pending.reject(new Error('The signing worker stopped. Unlock your key to continue.'));
      this.pending.clear();
    };
  }
  call(method, args) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, method, args });
    });
  }
}

class LocalArchiveDB {
  constructor() { this.promise = null; }
  open() {
    return this.promise ||= new Promise((resolve, reject) => {
      const request = indexedDB.open('milono.quantum-archive.v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('items', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('Device storage could not be opened.'));
    });
  }
  async run(mode, perform) {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction('items', mode);
      const request = perform(tx.objectStore('items'));
      let value;
      request.onsuccess = () => { value = request.result; };
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(new Error('Device storage did not confirm the save.'));
    });
  }
  async get(id) { return this.run('readonly', store => store.get(id)); }
  async all() { return this.run('readonly', store => store.getAll()); }
  async put(item) {
    await this.run('readwrite', store => store.put(item));
    const saved = await this.get(item.id);
    if (JSON.stringify(saved) !== JSON.stringify(item)) throw new Error('Saved data did not match the device read-back.');
    return saved;
  }
}

export class ArchiveController extends EventTarget {
  constructor(options = {}) {
    super();
    this.crypto = options.crypto || new CryptoWorker();
    this.db = options.db || new LocalArchiveDB();
    this.wallet = options.wallet || new WalletController({ persistCheckpoint: attempt => this.persistCheckpoint(attempt) });
    this.checkpointVerifier = options.checkpointVerifier || confirmCheckpoint;
    this.checkpointRpc = options.checkpointRpc || createRpcClient();
    this.references = [];
    this.items = [];
    this.current = null;
    this.handle = null;
    this.keyId = null;
    this.busy = false;
    this.health = null;
    this.message = 'Opening reference archive…';
    this.activities = [];
    this.wallet.subscribe?.(() => this.emit());
  }
  emit(message) {
    if (message) this.message = message;
    this.dispatchEvent(new Event('change'));
  }
  state() {
    const archive = this.current?.archive;
    const record = archive?.records.at(-1);
    return {
      current: this.current, archive, record, body: this.current?.verification?.body,
      wallet: this.wallet.getState(), busy: this.busy, message: this.message,
      items: this.items, references: this.references, health: this.health,
      unlocked: Boolean(this.handle && archive && this.keyId === archive.specimen_id), activities: this.activities,
      network: SITE_CONFIG.network,
    };
  }
  async api(op, body, query = {}) {
    const url = new URL('/api/quantum', location.origin);
    url.searchParams.set('op', op);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    let response;
    try {
      response = await fetch(url, {
        method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(op === 'source' ? 25000 : 90000),
      });
    } catch {
      throw Object.assign(new Error('The archive service could not confirm the request.'), { uncertain: true });
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error?.message || data.message || 'The archive service is unavailable.'), { status: response.status, code: data.error?.code || data.code, uncertain: response.status >= 500 });
    return data;
  }
  async initialize() {
    try {
      this.items = (await this.db.all()).filter(item => item.archive);
    } catch (error) { this.storageError = error.message; }
    const manifest = await fetch('/references/index.json').then(response => response.json());
    this.references = await Promise.all(manifest.map(async entry => {
      const archive = await fetch(`/references/${entry.file}`).then(response => response.json());
      const verification = await this.crypto.call('verify', { archive, options: { expectedSpecimenId: entry.id, expectedGenesisHash: entry.genesis_hash } });
      if (!verification.valid) throw new Error('The reference archive failed verification.');
      return { ...entry, id: archive.specimen_id, archive, verification, reference: true };
    }));
    this.current = this.references[0];
    const pending = this.items.find(item => item.pending);
    if (pending) {
      const checked = await this.crypto.call('verify', { archive: pending.archive });
      if (checked.valid) { pending.verification = checked; this.current = pending; }
    }
    const checkpoint = this.items.find(item => item.checkpointPending && ['approval_pending', 'pending', 'status_unknown'].includes(item.checkpointPending.status));
    if (checkpoint) {
      const checked = await this.crypto.call('verify', { archive: checkpoint.archive });
      if (checked.valid) { checkpoint.verification = checked; this.current = checkpoint; this.wallet.restoreCheckpoint?.(checkpoint.checkpointPending); }
    }
    this.emit('Reference archive opened. Select an event or inspect its public genome.');
    await this.refreshHealth();
  }
  async refreshHealth() {
    try { this.health = await this.api('health'); }
    catch { this.health = { registry: { available: false }, source: { available: false }, network: SITE_CONFIG.network }; }
    this.emit();
  }
  async select(id) {
    if (this.busy) throw new Error('Wait for the current archive operation before changing specimens.');
    const item = [...this.references, ...this.items].find(candidate => candidate.id === id);
    if (!item) throw new Error('Archive not found on this device.');
    const checked = await this.crypto.call('verify', { archive: item.archive });
    if (!checked.valid) throw new Error('This saved archive failed verification. The previous valid view was preserved.');
    item.verification = checked;
    this.current = item;
    this.emit(item.reference ? 'Reference Specimen · read-only archive.' : 'Device archive opened and verified.');
    this.emit();
  }
  async openRegistered(id) {
    if (!/^milono:[0-9a-f]{64}$/.test(id)) throw new Error('Invalid specimen identifier.');
    const local = [...this.references, ...this.items].find(item => item.id === id);
    if (local) return this.select(id);
    return this.task(async () => {
      const remote = await this.api('archive', null, { id });
      const archive = remote.archive || remote;
      const verification = await this.crypto.call('verify', { archive, options: { expectedSpecimenId: id } });
      if (!verification.valid) throw new Error('The requested registered archive failed verification.');
      const head = await this.api('head', null, { id });
      this.current = { id, archive, verification, registeredHead: head, reference: true, imported: true };
      this.emit('Registered public archive opened read-only.');
    });
  }
  async task(operation) {
    if (this.busy) throw new Error('Wait for the current operation to finish.');
    this.busy = true; this.emit();
    try { return await operation(); }
    catch (error) { this.emit(error.message); throw error; }
    finally { this.busy = false; this.emit(); }
  }
  async persist(item) {
    await this.db.put(item);
    const index = this.items.findIndex(saved => saved.id === item.id);
    if (index < 0) this.items.push(item); else this.items[index] = item;
  }
  async create(password) {
    return this.task(async () => {
      if (password.length < 12) throw new Error('Use a key-backup password of at least 12 characters.');
      const wallet = this.wallet.getState();
      if (!wallet.connected) throw new Error('Connect a Solana wallet before creating a specimen.');
      this.emit('Collecting a 32-byte quantum source sample…');
      const sourceResponse = await this.api('source');
      const source = sourceResponse.source || sourceResponse;
      this.emit('Generating the specimen signing key in its worker…');
      const signer = await this.crypto.call('createSigner');
      const createdAt = new Date().toISOString();
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
      this.emit('Signing and checking the genesis record…');
      let record, archive, verification;
      try {
        record = await this.crypto.call('genesis', { handle: signer.handle, input: { source, publicKey: signer.publicKey, nonce, createdAt } });
        archive = { schema_version: 'milono.archive.v1', specimen_id: record.payload.specimen_id, records: [record], ownership_proofs: [], checkpoints: [] };
        verification = await this.crypto.call('verify', { archive });
        if (!verification.valid) throw new Error('Genesis self-verification failed.');
      } catch (error) { await this.crypto.call('lock', { handle: signer.handle }); throw error; }
      let encryptedKey;
      try { encryptedKey = await this.crypto.call('protect', { handle: signer.handle, identity: { specimenId: archive.specimen_id, genesisHash: record.record_hash }, password }); }
      catch (error) { await this.crypto.call('lock', { handle: signer.handle }); throw error; }
      const item = { id: archive.specimen_id, archive, encryptedKey, verification, reference: false, draft: true, savedAt: new Date().toISOString(), operationId: crypto.randomUUID() };
      try { await this.persist(item); }
      catch (error) { await this.crypto.call('lock', { handle: signer.handle }); throw error; }
      if (this.handle) await this.crypto.call('lock', { handle: this.handle });
      this.current = item; this.handle = signer.handle; this.keyId = item.id;
      this.emit('Encrypted key and genesis draft saved on this device. Requesting wallet ownership…');
      return this.bindAndSubmit(item);
    });
  }
  async bindAndSubmit(item) {
    const wallet = this.wallet.getState();
    if (!wallet.connected) throw new Error('Connect the wallet used for this specimen.');
    const genesis = item.archive.records[0];
    const fingerprint = await this.crypto.call('fingerprint', { publicKey: genesis.payload.data.public_key });
    const challengeResponse = await this.api('challenge', {
      wallet: wallet.address, network: SITE_CONFIG.network, specimen_id: item.id,
      genesis_record_hash: genesis.record_hash, public_key_fingerprint: fingerprint,
    });
    const payload = challengeResponse.payload || challengeResponse.challenge || challengeResponse;
    this.emit('Confirm the ownership message in your Solana wallet…');
    const signatureResult = await this.wallet.signBinding(payload);
    const walletSignature = typeof signatureResult === 'string' ? signatureResult : signatureResult.wallet_signature || signatureResult.signature;
    const pqSignature = await this.crypto.call('binding', { handle: this.handle, payload });
    item.pending = { op: 'genesis', request: { record: genesis, ownership: { payload, wallet_signature: walletSignature, pq_signature: pqSignature }, idempotency_key: item.operationId } };
    await this.persist(item);
    return this.submitPending(item);
  }
  async submitPending(item) {
    // Every submission, including retries, requires durable immutable request bytes.
    if (!item.pending) throw new Error('There is no signed submission to retry.');
    await this.persist(item);
    this.emit('Saving the signed record with the archive registry…');
    let result;
    try { result = await this.api(item.pending.op, item.pending.request); }
    catch (error) {
      item.uncertain = Boolean(error.uncertain);
      item.definitiveFailure = Boolean(error.status && error.status < 500);
      await this.persist(item);
      this.emit(item.uncertain ? 'Checking submission · keep this draft open and retry the same signed record.' : error.message);
      throw error;
    }
    const archive = result.archive;
    if (!archive || !archive.records.some(record => record.record_hash === item.pending.request.record.record_hash)) {
      item.uncertain = true;
      await this.persist(item);
      throw Object.assign(new Error('Checking submission · the registry response did not match the signed record.'), { uncertain: true });
    }
    const verification = await this.crypto.call('verify', { archive, options: { expectedSpecimenId: item.id, expectedGenesisHash: item.archive.records[0].record_hash } });
    if (!verification.valid) throw new Error('The returned registered archive failed verification.');
    const saved = { ...item, archive, verification, registeredHead: result.head, receipt: result.receipt, draft: false, uncertain: false, pending: null, savedAt: new Date().toISOString() };
    // The registry result remains authoritative if device read-back fails.
    this.current = saved;
    try { await this.persist(saved); }
    catch (error) { saved.saveUnconfirmed = true; this.emit(`Registered successfully; this device could not save its refreshed copy. ${error.message}`); throw error; }
    this.activity('Registered ' + archive.records.at(-1).payload.record_type);
    this.emit(archive.records.at(-1).payload.record_type + ' registered and read back from this device.');
    return saved;
  }
  async retry() {
    return this.task(async () => {
      const item = this.current;
      if (!item || item.reference) throw new Error('Open a pending device archive first.');
      if (item.pending) {
        if (item.definitiveFailure && !item.uncertain) {
          const failed = item.pending;
          try { await this.refreshRegisteredHead(item); }
          catch (error) { if (failed.op !== 'genesis' || error.status !== 404) throw error; }
          if (!item.pending) return item;
          // A definite rejection plus a fresh head is different from a lost response.
          // Retain the rejected bytes for inspection, then let the user retry from
          // the authoritative state without creating a competing history branch.
          item.rejectedSubmission = failed;
          item.pending = null; item.definitiveFailure = false; item.uncertain = false;
          item.operationId = crypto.randomUUID();
          await this.persist(item);
          if (failed.op === 'genesis') {
            if (!this.handle || this.keyId !== item.id) throw new Error('Unlock this draft’s encrypted key before retrying ownership.');
            return this.bindAndSubmit(item);
          }
          this.emit('Rejected draft retained. Latest registered history synchronized; review its state before signing again.');
          return item;
        }
        // Reuse the original signed bytes and idempotency key even after an unknown response.
        return this.submitPending(item);
      }
      if (item.draft) {
        if (!this.handle || this.keyId !== item.id) throw new Error('Unlock this draft’s encrypted key before retrying ownership.');
        return this.bindAndSubmit(item);
      }
      return this.refreshRegisteredHead(item);
    });
  }
  async refreshRegisteredHead(item = this.current) {
    const remote = await this.api('archive', null, { id: item.id });
    const archive = remote.archive || remote;
    const head = remote.head || await this.api('head', null, { id: item.id });
    const verification = await this.crypto.call('verify', { archive, options: { expectedSpecimenId: item.id, expectedGenesisHash: item.archive.records[0].record_hash } });
    if (!verification.valid) throw new Error('Registered archive identity did not match this device.');
    const pendingHash = item.pending?.request.record.record_hash;
    const pendingAccepted = pendingHash && archive.records.some(record => record.record_hash === pendingHash);
    item.archive = archive; item.verification = verification; item.registeredHead = head;
    if (pendingAccepted) { item.pending = null; item.uncertain = false; item.draft = false; }
    // A stale read is not proof that an uncertain submission failed.
    // Preserve the exact signed bytes and idempotency key until acceptance is established.
    item.saveUnconfirmed = false;
    try { await this.persist(item); }
    catch (error) { item.saveUnconfirmed = true; this.current = item; throw error; }
    this.current = item; this.emit(item.pending ? 'Checking submission · the fixed signed draft is retained for an idempotent retry.' : 'Latest registered history synchronized.');
    return item;
  }
  async transition(type) {
    return this.task(async () => {
      let item = this.current;
      if (!item || item.reference) throw new Error('Reference Specimen is read-only. Open your own archive to sign an event.');
      if (item.pending || item.uncertain || item.draft || item.saveUnconfirmed) throw new Error('Resolve the pending submission before signing another event.');
      if (!this.handle || this.keyId !== item.id) throw new Error('Unlock the matching encrypted key first.');
      item = await this.refreshRegisteredHead(item);
      const checked = await this.crypto.call('verify', { archive: item.archive });
      if (!checked.valid) throw new Error('The saved archive failed verification.');
      const currentState = item.archive.records.at(-1).payload.state;
      if (type === 'TUN' && currentState !== 'ACTIVE' || type === 'WAKE' && currentState !== 'TUN') throw new Error('This state transition is not available.');
      this.emit(type === 'TUN' ? 'Signing the sealed snapshot…' : 'Signing the verified wake event…');
      const record = await this.crypto.call('event', { handle: this.handle, input: { archive: item.archive, type, createdAt: new Date().toISOString() } });
      item.pending = { op: 'event', request: { specimen_id: item.id, record, expected_head_hash: item.archive.records.at(-1).record_hash, idempotency_key: crypto.randomUUID() } };
      await this.persist(item);
      return this.submitPending(item);
    });
  }
  async verify(archive = this.current?.archive) {
    if (!archive) throw new Error('Open an archive first.');
    const result = await this.crypto.call('verify', { archive });
    if (archive === this.current?.archive) this.current.verification = result;
    this.activity(result.valid ? 'Archive verified' : 'Archive rejected'); this.emit(); return result;
  }
  async importPublic(text) {
    return this.task(async () => {
      const archive = await this.crypto.call('parse', { text });
      const known = this.items.find(item => item.id === archive.specimen_id);
      const options = known ? { expectedSpecimenId: known.id, expectedGenesisHash: known.archive.records[0].record_hash } : {};
      const verification = await this.crypto.call('verify', { archive, options });
      if (!verification.valid) throw new Error(verification.checks.find(check => check.status === 'fail')?.message || 'Archive verification failed.');
      // Imported historical copies are separate read-only views, never overwrite a registered head.
      this.imported = { id: archive.specimen_id, archive, verification, imported: true, reference: true };
      this.current = this.imported;
      this.emit('Public archive verified and opened read-only. Importing does not restore signing authority.');
      return verification;
    });
  }
  async unlock(password, backup = this.current?.encryptedKey) {
    return this.task(async () => {
      const item = this.current;
      if (!item || !backup) throw new Error('Choose a matching encrypted key backup.');
      const genesis = item.archive.records[0];
      const restored = await this.crypto.call('restore', {
        backup, password, expectedPublicKey: genesis.payload.data.public_key,
        expectedSpecimenId: item.id, expectedGenesisHash: genesis.record_hash,
      });
      const known = this.items.find(saved => saved.id === item.id);
      const writable = known || { ...item, reference: false, imported: false, encryptedKey: backup, savedAt: new Date().toISOString() };
      // A successful key unlock alone does not commit an event or replace server history.
      if (this.handle) await this.crypto.call('lock', { handle: this.handle });
      this.handle = restored.handle; this.keyId = item.id; this.current = writable;
      if (!writable.draft) await this.refreshRegisteredHead(writable);
      this.emit('Matching key unlocked. Registered history synchronized before signing.');
    });
  }
  async lock() { if (this.handle) await this.crypto.call('lock', { handle: this.handle }); this.handle = null; this.keyId = null; this.emit('Signing key locked.'); }
  async tamper(kind, index = 0) {
    const copy = structuredClone(this.current.archive);
    index = Math.max(0, Math.min(index, copy.records.length - 1));
    if (kind === 'field') copy.records[index].payload.created_at = '2000-01-01T00:00:00.000Z';
    if (kind === 'signature') { const envelope = copy.records[index].envelope; envelope.signature = (envelope.signature[0] === '0' ? '1' : '0') + envelope.signature.slice(1); }
    if (kind === 'gap') copy.records.splice(Math.min(1, copy.records.length - 1), 1);
    if (kind === 'key') { const data = copy.records[0].payload.data; data.public_key = (data.public_key[0] === '0' ? '1' : '0') + data.public_key.slice(1); }
    const result = await this.crypto.call('verify', { archive: copy, options: { expectedSpecimenId: this.current.id, expectedGenesisHash: this.current.archive.records[0].record_hash } });
    this.activity('Checked a tampered copy: ' + kind); return result;
  }
  activity(message) { this.activities.unshift({ message, at: new Date().toISOString() }); this.activities = this.activities.slice(0, 20); }
  download(value, suffix) {
    const blob = new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob);
    link.download = `milono-${this.current.id.slice(-12)}-${suffix}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  exportPublic() { if (!this.current) throw new Error('Open an archive first.'); this.download(this.current.archive, 'public-archive'); this.activity('Public file exported'); this.emit('Public archive exported. Keep a separate copy of your encrypted key backup.'); }
  exportBackup() { if (!this.current?.encryptedKey) throw new Error('This device has no encrypted key backup for this specimen.'); this.download(this.current.encryptedKey, 'encrypted-key'); this.emit('Encrypted key backup exported. Keep its password separately.'); }
  async persistCheckpoint(attempt) {
    const item = this.items.find(saved => saved.id === attempt.specimenId);
    if (!item || item.reference || !item.archive.records.some(record => record.record_hash === attempt.recordHash)) throw new Error('The checkpoint has no matching saved signed record.');
    item.checkpointPending = structuredClone(attempt);
    await this.persist(item);
  }
  async registerCheckpoint(item, transaction) {
    item.checkpointPending = transaction; await this.persist(item);
    if (!transaction.signature || transaction.status !== 'confirmed' || !transaction.valid) {
      this.emit(transaction.reason || 'Solana checkpoint pending · the signed archive is unchanged.');
      return transaction;
    }
    const receipt = await this.api('checkpoint', { specimen_id: item.id, record_hash: transaction.recordHash, signature: transaction.signature, network: SITE_CONFIG.network });
    if (receipt.status !== 'confirmed' && receipt.checkpoint?.status !== 'confirmed') {
      this.emit('Solana checkpoint pending · the record signature is unchanged.'); return receipt;
    }
    await this.refreshRegisteredHead(item);
    item.freshCheckpoint = { status: 'confirmed', checkedAt: new Date().toISOString(), receipt };
    await this.persist(item);
    this.emit('Solana devnet checkpoint confirmed for this exact signed record.'); return receipt;
  }
  async checkCheckpoint() {
    return this.task(async () => {
      const item = this.current;
      if (item?.reference) {
        const checkpoint = item.archive.checkpoints.at(-1);
        if (!checkpoint) throw new Error('This public archive has no checkpoint attachment to check.');
        const result = await this.checkpointVerifier({ rpc: this.checkpointRpc, signature: checkpoint.signature, wallet: checkpoint.wallet, specimenId: item.id, recordHash: checkpoint.record_hash, network: checkpoint.network });
        item.checkedCheckpoint = result;
        item.freshCheckpoint = { status: result.valid && result.status === 'confirmed' ? 'confirmed' : result.status, checkedAt: new Date().toISOString() };
        this.emit(result.valid && result.status === 'confirmed' ? 'Attached Solana devnet checkpoint confirmed by a fresh RPC check.' : result.reason || 'This checkpoint has not been confirmed.');
        return result;
      }
      if (!item?.checkpointPending) throw new Error('There is no saved checkpoint attempt for this archive.');
      const result = await this.wallet.checkCheckpoint(item.checkpointPending);
      return this.registerCheckpoint(item, result);
    });
  }
  async anchor(recordHash) {
    return this.task(async () => {
      const item = this.current;
      if (!item || item.reference || item.pending || item.draft || item.uncertain || item.saveUnconfirmed || item.registeredHead?.record_hash !== item.archive.records.at(-1).record_hash) throw new Error('Open a synchronized registered archive you own before anchoring.');
      const owner = item.archive.ownership_proofs[0]?.payload.wallet;
      if (!owner || this.wallet.getState().address !== owner) throw new Error('Connect the Solana wallet bound to this specimen before anchoring.');
      this.emit('Review the devnet memo transaction in your wallet…');
      const record = recordHash ? item.archive.records.find(entry => entry.record_hash === recordHash) : item.archive.records.at(-1);
      if (!record) throw new Error('Choose a signed record from this registered archive.');
      const transaction = await this.wallet.checkpoint({ specimenId: item.id, recordHash: record.record_hash, record });
      return this.registerCheckpoint(item, transaction);
    });
  }
}
