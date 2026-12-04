import { SITE_CONFIG } from './site-config.js';
import { WalletController } from './wallet-source.mjs';
import { confirmCheckpoint, createRpcClient } from '../../lib/solana.mjs';

export const easternTime = value => value ? new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short',
}).format(new Date(value)) : '—';
export const shortHash = (value, n = 12) => value ? `${value.slice(0, n)}…${value.slice(-6)}` : '—';
export const bytesOf = value => new TextEncoder().encode(JSON.stringify(value)).length;
const SELECTION_METADATA = 'metadata:personal-selection:v1';
const SPECIMEN_ID = /^milono:[0-9a-f]{64}$/;
const HASH = /^[0-9a-f]{64}$/;
const unresolvedCheckpoint = item => ['approval_pending', 'pending', 'status_unknown'].includes(item?.checkpointPending?.status);
const knownIdentity = archive => Object.freeze({
  expectedSpecimenId: archive?.specimen_id,
  expectedGenesisHash: archive?.records?.[0]?.record_hash,
  expectedPublicKey: archive?.records?.[0]?.payload?.data?.public_key,
});

// A UI operation may follow only a view committed by the controller task it
// synchronously started. Merely rendering another selection never adopts it.
export class ViewOperation {
  constructor(controller) { this.controller = controller; this.revision = controller.viewRevision; this.specimenId = controller.current?.id; this.ownedOperation = null; }
  isCurrent() { return this.revision === this.controller.viewRevision && this.specimenId === this.controller.current?.id; }
  followOwnedView() {
    const owned = this.ownedOperation;
    if (owned && owned === this.controller.operation && owned.viewRevision === this.controller.viewRevision && owned.specimenId === this.controller.current?.id) {
      this.revision = owned.viewRevision; this.specimenId = owned.specimenId;
    }
  }
  async change(action) {
    if (!this.isCurrent()) throw this.controller.staleView();
    const revision = this.revision, previous = this.controller.operation, promise = action();
    const owned = this.controller.operation !== previous && this.controller.operation?.status === 'running' ? this.controller.operation : null;
    this.ownedOperation = owned;
    const result = await promise;
    const committed = owned?.viewRevision ?? revision + 1;
    if (this.controller.viewRevision !== revision && this.controller.viewRevision !== committed) throw this.controller.staleView();
    this.revision = this.controller.viewRevision; this.specimenId = this.controller.current?.id;
    return result;
  }
}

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
    this.fetch = options.fetch || globalThis.fetch.bind(globalThis);
    this.referenceAnchors = new Map();
    this.personalAnchors = new Map();
    this.trustedItems = new WeakMap();
    this.references = [];
    this.items = [];
    this.current = null;
    this.viewRevision = 0;
    this.selectionRequest = 0;
    this.registryRequest = 0;
    this.healthRequest = 0;
    this.registryQuery = { status: 'idle', specimenId: null };
    this.handle = null;
    this.keyId = null;
    this.busy = false;
    this.health = null;
    this.message = 'Opening reference archive…';
    this.activities = [];
    this.operation = null;
    this.wallet.subscribe?.(() => this.emit());
  }
  emit(message) {
    if (message) this.message = message;
    if (message && this.operation?.status === 'running') this.operation.message = message;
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
      capabilities: this.capabilities(), operation: this.operation, storageError: this.storageError || null,
      viewRevision: this.viewRevision, registryQuery: this.registryQuery,
    };
  }
  viewContext() { return { item: this.current, revision: this.viewRevision }; }
  isCurrentView(context) { return context.item === this.current && context.revision === this.viewRevision; }
  staleView() { return Object.assign(new Error('The selected specimen changed. Start this operation again in its current view.'), { code: 'VIEW_CHANGED' }); }
  assertCurrentView(context) { if (!this.isCurrentView(context)) throw this.staleView(); }
  activate(item) {
    this.current = item; this.viewRevision++; this.selectionRequest++; this.registryRequest++;
    this.registryQuery = { status: 'idle', specimenId: item?.id || null };
    if (this.busy && this.operation?.status === 'running') { this.operation.viewRevision = this.viewRevision; this.operation.specimenId = item?.id; }
  }
  registryResult(item, status, message = '') {
    this.registryQuery = { status, specimenId: item.id, message, checkedAt: new Date().toISOString() };
    this.emit();
  }
  capabilities() {
    const item = this.current, archive = item?.archive, record = archive?.records.at(-1);
    const valid = Boolean(archive && item.verification?.valid);
    const personal = Boolean(item && !item.reference);
    const catalogReference = Boolean(item?.reference && !item.imported);
    const key = Boolean(this.handle && this.keyId === archive?.specimen_id);
    const ready = this.health?.registry?.available === true;
    const wallet = this.wallet.getState();
    const pending = Boolean(item?.pending || item?.uncertain || item?.draft || item?.saveUnconfirmed);
    const registryReason = this.health?.registry?.available === false ? 'Archive registration is unavailable. Check the service again or explore a saved specimen.' : 'Check archive service availability before submitting a record.';
    const stateReason = !valid ? 'Open a valid archive first.' : !personal ? 'Reference and imported public archives are read-only. Restore a matching key backup to sign for an imported archive.' : pending ? 'Resolve the pending submission or device save before signing another event.' : !key ? 'Unlock the matching encrypted key first.' : !ready ? registryReason : null;
    const decision = (reason, allowedReason = '') => ({ allowed: !reason, reason: reason || allowedReason });
    const owner = archive?.ownership_proofs?.[0]?.payload?.wallet;
    const synchronized = Boolean(record && item?.registeredFresh === true && item?.registeredHead?.record_hash === record.record_hash);
    const values = {
      create: decision(!ready ? registryReason : this.storageError ? 'Device storage is unavailable. Restore it before creating a signing key.' : !wallet.connected ? 'Connect a Solana wallet before creating a specimen.' : null, this.health?.source?.available === false ? 'Creation will make a fresh source request; the previous availability result is not a new sample.' : ''),
      seal: decision(stateReason || (record?.payload.state !== 'ACTIVE' ? 'Only an ACTIVE personal specimen can be sealed.' : null)),
      wake: decision(stateReason || (record?.payload.state !== 'TUN' ? 'Only a saved TUN personal specimen can be woken.' : null)),
      anchor: decision(!valid || !personal || pending || !synchronized ? 'Open a synchronized registered archive you own before anchoring.' : !ready ? registryReason : !wallet.connected || !owner || wallet.address !== owner ? 'Connect the Solana wallet bound to this specimen before anchoring.' : unresolvedCheckpoint(item) ? 'Check the existing checkpoint attempt before creating another transaction.' : null),
      unlock: decision(!valid ? 'Open a valid archive first.' : catalogReference ? 'Reference Specimens are read-only. Open a personal archive or import your public archive and matching encrypted key.' : !ready ? registryReason : null, item?.encryptedKey ? 'Unlock the matching encrypted backup and synchronize registered history.' : 'Choose the encrypted key-backup file belonging to this imported archive.'),
      retry: decision(!valid || !personal ? 'Open a pending device archive first.' : !ready ? registryReason : !pending && !unresolvedCheckpoint(item) && !item?.definitiveFailure ? 'There is no pending submission to retry. Check the latest registered history instead.' : item?.draft && !item.pending && !key ? 'Unlock this draft’s encrypted key before retrying ownership.' : null),
      checkLatest: decision(!valid ? 'Open a valid archive first.' : null, ready ? 'Read and verify the current registered history without signing.' : 'Check archive service availability again, then read its registered history.'),
      exportPublic: decision(!valid ? 'Open a valid archive first.' : null, item?.draft ? 'Exports the signed birth draft; it is not yet application-registered.' : 'Export the current committed public records without signing.'),
      exportBackup: decision(!item?.encryptedKey ? 'This device has no encrypted key backup for this specimen.' : null),
    };
    if (this.busy) for (const name of Object.keys(values)) values[name] = { allowed: false, reason: 'Wait for the current operation to finish.' };
    return values;
  }
  requireCapability(name) {
    const capability = this.capabilities()[name];
    if (!capability?.allowed) throw new Error(capability?.reason || 'This operation is not available.');
  }
  verificationOptions(itemOrArchive = this.current) {
    if (itemOrArchive?.archive && this.trustedItems.has(itemOrArchive)) return { ...this.trustedItems.get(itemOrArchive) };
    const archive = itemOrArchive?.archive || itemOrArchive;
    if (!archive?.records?.length) return {};
    const reference = this.references.find(item => item.archive === archive && this.trustedItems.has(item));
    if (reference) return { ...this.trustedItems.get(reference) };
    const id = itemOrArchive?.archive ? itemOrArchive.id : archive.specimen_id;
    if (this.referenceAnchors.has(id)) return { ...this.referenceAnchors.get(id) };
    if (!this.personalAnchors.has(id)) {
      // Only the device's saved personal birth may establish a local trust anchor.
      // An imported object's own id/hash must never become its own expected identity.
      const personal = this.items.find(item => item.id === id && !item.reference && item.archive?.records?.[0]);
      if (personal) this.personalAnchors.set(id, Object.freeze({ ...knownIdentity(personal.archive), expectedSpecimenId: personal.id }));
    }
    return this.personalAnchors.has(id) ? { ...this.personalAnchors.get(id) } : {};
  }
  async verifyItem(item) {
    return this.crypto.call('verify', { archive: item.archive, options: this.verificationOptions(item) });
  }
  async rememberPersonalSelection(item) {
    if (!item || item.reference) return;
    try {
      await this.db.put({ id: SELECTION_METADATA, kind: 'personal-selection', specimen_id: item.id, selected_at: new Date().toISOString() });
      this.selectionWarning = null;
    } catch { this.selectionWarning = 'This personal view could not be remembered for reopening; its saved archive remains available.'; }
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
    const selection = ++this.selectionRequest;
    // Opening the application never restores an unlocked signer handle.
    if (this.handle) await this.crypto.call('lock', { handle: this.handle });
    this.handle = null; this.keyId = null;
    let rememberedSelection;
    try {
      const saved = await this.db.all();
      rememberedSelection = saved.find(item => item.id === SELECTION_METADATA);
      this.items = saved.filter(item => item.archive && !item.reference).map(item => ({ ...item, verification: null, registeredFresh: false }));
      for (const item of this.items) if (item.archive?.records?.[0]) this.personalAnchors.set(item.id, Object.freeze({ ...knownIdentity(item.archive), expectedSpecimenId: item.id }));
    } catch (error) { this.storageError = error.message; }
    try {
      const manifest = await this.fetch('/references/index.json').then(response => response.json());
      if (!Array.isArray(manifest) || manifest.some(entry => !SPECIMEN_ID.test(entry.id) || !HASH.test(entry.genesis_hash) || !/^reference-[a-z0-9-]+\.json$/.test(entry.file))) throw new Error('The reference manifest has unsupported identity anchors.');
      this.referenceAnchors = new Map(manifest.map(entry => [entry.id, Object.freeze({ expectedSpecimenId: entry.id, expectedGenesisHash: entry.genesis_hash })]));
      this.references = await Promise.all(manifest.map(async entry => {
        const archive = await this.fetch(`/references/${entry.file}`).then(response => response.json());
        const verification = await this.crypto.call('verify', { archive, options: { ...this.referenceAnchors.get(entry.id) } });
        if (!verification.valid) throw new Error('The reference archive failed verification.');
        const item = { ...entry, archive, verification, reference: true };
        this.trustedItems.set(item, this.referenceAnchors.get(entry.id));
        return item;
      }));
    } catch (error) { this.references = []; this.referenceError = error.message; }
    if (selection !== this.selectionRequest) throw this.staleView();
    let selected = this.references[0];
    const priority = item => item.uncertain || item.pending ? 0 : unresolvedCheckpoint(item) ? 1 : item.id === rememberedSelection?.specimen_id ? 2 : 3;
    const candidates = [...this.items].sort((a, b) => priority(a) - priority(b) || String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
    for (const item of candidates) {
      const checked = await this.verifyItem(item);
      if (selection !== this.selectionRequest) throw this.staleView();
      item.verification = checked;
      if (checked.valid) {
        selected = item;
        if (unresolvedCheckpoint(item)) this.wallet.restoreCheckpoint?.(item.checkpointPending);
        break;
      }
    }
    if (!selected) throw new Error(this.referenceError || 'No valid saved or reference archive could be opened.');
    this.activate(selected);
    this.emit(this.current?.reference ? 'Reference archive opened. Select an event or inspect its public genome.' : this.current?.pending || this.current?.uncertain ? 'Saved personal archive reopened with its fixed pending submission. Check its receipt before retrying; the signing key is locked.' : 'Saved personal archive reopened and locally verified. Its signing key remains locked.');
    await this.refreshHealth();
  }
  async refreshHealth() {
    const request = ++this.healthRequest, view = this.viewContext();
    let health;
    try { health = await this.api('health'); }
    catch { health = { registry: { available: false }, source: { available: false }, network: SITE_CONFIG.network }; }
    if (request !== this.healthRequest) return;
    this.health = health;
    if (this.health?.registry?.available !== true && this.current && this.isCurrentView(view)) this.current.registeredFresh = false;
    this.emit();
  }
  async select(id) {
    if (this.busy) throw new Error('Wait for the current archive operation before changing specimens.');
    const item = [...this.references, ...this.items].find(candidate => candidate.id === id);
    if (!item) throw new Error('Archive not found on this device.');
    const request = ++this.selectionRequest, view = this.viewContext();
    const checked = await this.verifyItem(item);
    if (request !== this.selectionRequest || this.busy) throw this.staleView();
    this.assertCurrentView(view);
    if (!checked.valid) throw new Error('This saved archive failed verification. The previous valid view was preserved.');
    item.verification = checked;
    this.activate(item);
    const selected = this.viewContext();
    await this.rememberPersonalSelection(item);
    this.assertCurrentView(selected);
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
      if (archive.specimen_id !== id) throw new Error('The registry returned a different archive than requested.');
      const verification = await this.crypto.call('verify', { archive, options: this.verificationOptions(archive) });
      if (!verification.valid) throw new Error('The requested registered archive failed verification.');
      const head = await this.api('head', null, { id });
      this.assertRegisteredHead(archive, head);
      this.activate({ id, archive, verification, registeredHead: head, registeredFresh: true, registryCheckedAt: new Date().toISOString(), reference: true, imported: true });
      this.registryResult(this.current, 'found');
      this.emit('Registered public archive opened read-only.');
    });
  }
  async task(operation, kind = 'archive') {
    if (this.busy) throw new Error('Wait for the current operation to finish.');
    this.selectionRequest++; // A selection already awaiting verification cannot replace this operation's view.
    this.operation = { kind, status: 'running', message: this.message, viewRevision: this.viewRevision };
    this.busy = true; this.emit();
    try {
      const result = await operation();
      this.operation = { kind, status: this.current?.uncertain ? 'checking_submission' : 'complete', message: this.message };
      return result;
    }
    catch (error) { this.operation = { kind, status: error.uncertain ? 'checking_submission' : 'failed', message: error.message }; this.emit(error.message); throw error; }
    finally { this.busy = false; this.emit(); }
  }
  async persist(item) {
    await this.db.put(item);
    const index = this.items.findIndex(saved => saved.id === item.id);
    if (index < 0) this.items.push(item); else this.items[index] = item;
    if (!item.reference && !this.personalAnchors.has(item.id)) this.personalAnchors.set(item.id, knownIdentity(item.archive));
  }
  async create(password) {
    this.requireCapability('create');
    return this.task(async () => {
      if (typeof password !== 'string' || [...password].length < 12) throw new Error('Use a key-backup password of at least 12 characters.');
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
      this.activate(item); this.handle = signer.handle; this.keyId = item.id;
      await this.rememberPersonalSelection(item);
      this.emit('Encrypted key and genesis draft saved on this device. Requesting wallet ownership…');
      return this.bindAndSubmit(item);
    }, 'create');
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
    item.registeredFresh = false;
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
    return this.applyRegisteredSubmission(item, result);
  }
  async applyRegisteredSubmission(item, result) {
    const archive = result.archive;
    if (!archive || !Array.isArray(archive.records) || !archive.records.some(record => record.record_hash === item.pending.request.record.record_hash)) {
      item.uncertain = true;
      await this.persist(item);
      throw Object.assign(new Error('Checking submission · the registry response did not match the signed record.'), { uncertain: true });
    }
    let verification;
    try {
      verification = await this.crypto.call('verify', { archive, options: this.verificationOptions(item) });
      if (!verification.valid) throw Object.assign(new Error('Checking submission · the returned registered archive failed verification.'), { uncertain: true });
      this.assertRegisteredHead(archive, result.head);
    } catch (error) {
      item.uncertain = true;
      await this.persist(item);
      throw Object.assign(error, { uncertain: true });
    }
    const saved = { ...item, archive, verification, registeredHead: result.head, registeredFresh: true, registryCheckedAt: new Date().toISOString(), receipt: result.receipt, draft: false, uncertain: false, pending: null, savedAt: new Date().toISOString() };
    // The registry result remains authoritative if device read-back fails.
    this.current = saved;
    this.registryResult(saved, 'found');
    try { await this.persist(saved); }
    catch (error) { saved.saveUnconfirmed = true; this.emit(`Registered successfully; this device could not save its refreshed copy. ${error.message}`); throw error; }
    this.activity('Registered ' + archive.records.at(-1).payload.record_type);
    await this.rememberPersonalSelection(saved);
    this.emit(archive.records.at(-1).payload.record_type + ' registered and read back from this device.');
    return saved;
  }
  async retry() {
    this.requireCapability('retry');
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
        // Query the original receipt before resubmitting. A missing receipt is not
        // permission to re-sign: only the original durable bytes may be retried.
        if (item.uncertain) {
          let receipt;
          try { receipt = await this.api('receipt', null, { id: item.pending.request.idempotency_key }); }
          catch (error) { if (error.status !== 404) throw error; }
          if (receipt) return this.acceptSubmission(item, receipt);
        }
        return this.submitPending(item);
      }
      if (item.draft) {
        if (!this.handle || this.keyId !== item.id) throw new Error('Unlock this draft’s encrypted key before retrying ownership.');
        return this.bindAndSubmit(item);
      }
      if (item.checkpointPending) return this.inspectCheckpoint(item);
      return this.refreshRegisteredHead(item);
    }, 'retry');
  }
  async acceptSubmission(item, result) {
    const pending = item.pending;
    if (!pending || result.receipt?.idempotency_key !== pending.request.idempotency_key || result.receipt?.record_hash !== pending.request.record.record_hash) {
      throw Object.assign(new Error('Checking submission · the receipt did not match this fixed signed request.'), { uncertain: true });
    }
    return this.applyRegisteredSubmission(item, result);
  }
  async refreshRegisteredHead(item = this.current) {
    if (!item || item.id !== this.current?.id) throw this.staleView();
    const view = this.viewContext(), request = ++this.registryRequest;
    const assertCurrent = () => { this.assertCurrentView(view); if (request !== this.registryRequest) throw this.staleView(); };
    this.registryResult(item, 'checking', 'Checking the latest registered record…');
    item.registeredFresh = false;
    let remote;
    try { remote = await this.api('archive', null, { id: item.id }); }
    catch (error) {
      if (this.isCurrentView(view) && request === this.registryRequest) this.registryResult(item, error.status === 404 ? 'empty' : 'error', error.status === 404 ? 'No registered archive found for this specimen.' : error.message);
      throw error;
    }
    assertCurrent();
    try {
    const archive = remote.archive || remote;
    const head = remote.head || await this.api('head', null, { id: item.id });
    assertCurrent();
    const verification = await this.crypto.call('verify', { archive, options: this.verificationOptions(item) });
    assertCurrent();
    if (!verification.valid) throw new Error('Registered archive identity did not match this device.');
    this.assertRegisteredHead(archive, head);
    const pendingHash = item.pending?.request.record.record_hash;
    const pendingAccepted = pendingHash && archive.records.some(record => record.record_hash === pendingHash);
    item.archive = archive; item.verification = verification; item.registeredHead = head; item.registeredFresh = true; item.registryCheckedAt = new Date().toISOString();
    if (pendingAccepted) { item.pending = null; item.uncertain = false; item.draft = false; }
    // A stale read is not proof that an uncertain submission failed.
    // Preserve the exact signed bytes and idempotency key until acceptance is established.
    item.saveUnconfirmed = false;
    try { if (!item.reference) await this.persist(item); }
    catch (error) { item.saveUnconfirmed = true; assertCurrent(); this.current = item; throw error; }
    assertCurrent();
    this.current = item; this.emit(item.pending ? 'Checking submission · the fixed signed draft is retained for an idempotent retry.' : 'Latest registered history synchronized.');
    this.registryResult(item, 'found');
    await this.rememberPersonalSelection(item);
    // item may be a writable clone during unlock; compare the committed view.
    if (this.current !== item || this.viewRevision !== view.revision || request !== this.registryRequest) throw this.staleView();
    return item;
    } catch (error) {
      if (this.current === item && this.viewRevision === view.revision && request === this.registryRequest || this.isCurrentView(view) && request === this.registryRequest) this.registryResult(item, 'error', error.message);
      throw error;
    }
  }
  assertRegisteredHead(archive, head) {
    const record = archive?.records?.at(-1);
    if (!record || head?.record_hash !== record.record_hash || head?.sequence !== record.payload.sequence || head?.genesis_record_hash !== archive.records[0].record_hash) {
      throw Object.assign(new Error('Checking submission · the registry head and returned archive did not agree. Retry the same signed submission or check the latest history.'), { uncertain: true });
    }
  }
  async checkLatest() {
    this.requireCapability('checkLatest');
    return this.task(async () => {
      const item = this.current, view = this.viewContext();
      this.registryResult(item, 'checking', 'Checking the latest registered record…');
      await this.refreshHealth();
      this.assertCurrentView(view);
      if (this.health?.registry?.available !== true) {
        const message = 'Archive registration is unavailable. The current locally verified archive was preserved.';
        this.registryResult(item, 'error', message); throw new Error(message);
      }
      try { return await this.refreshRegisteredHead(item); }
      catch (error) {
        if (error.status === 404 && this.isCurrentView(view) && this.registryQuery.status === 'empty') {
          this.emit('No registered archive found for this specimen.');
          return { status: 'empty', specimenId: item.id };
        }
        throw error;
      }
    }, 'checkLatest');
  }
  async transition(type) {
    if (!['TUN', 'WAKE'].includes(type)) throw new Error('This state transition is not available.');
    this.requireCapability(type === 'TUN' ? 'seal' : 'wake');
    return this.task(async () => {
      let item = this.current;
      if (!item || item.reference) throw new Error('Reference Specimen is read-only. Open your own archive to sign an event.');
      if (item.pending || item.uncertain || item.draft || item.saveUnconfirmed) throw new Error('Resolve the pending submission before signing another event.');
      if (!this.handle || this.keyId !== item.id) throw new Error('Unlock the matching encrypted key first.');
      item = await this.refreshRegisteredHead(item);
      const checked = await this.verifyItem(item);
      if (!checked.valid) throw new Error('The saved archive failed verification.');
      const currentState = item.archive.records.at(-1).payload.state;
      if (type === 'TUN' && currentState !== 'ACTIVE' || type === 'WAKE' && currentState !== 'TUN') throw new Error('This state transition is not available.');
      this.emit(type === 'TUN' ? 'Signing the sealed snapshot…' : 'Signing the verified wake event…');
      const record = await this.crypto.call('event', { handle: this.handle, input: { archive: item.archive, type, createdAt: new Date().toISOString() } });
      item.pending = { op: 'event', request: { specimen_id: item.id, record, expected_head_hash: item.archive.records.at(-1).record_hash, idempotency_key: crypto.randomUUID() } };
      await this.persist(item);
      return this.submitPending(item);
    }, type === 'TUN' ? 'seal' : 'wake');
  }
  async verify(archive = this.current?.archive) {
    if (!archive) throw new Error('Open an archive first.');
    return this.task(async () => {
      const result = await this.crypto.call('verify', { archive, options: this.verificationOptions(archive === this.current?.archive ? this.current : archive) });
      if (archive === this.current?.archive) this.current.verification = result;
      this.activity(result.valid ? 'Archive verified' : 'Archive rejected'); this.emit(); return result;
    }, 'verify');
  }
  async importPublic(text) {
    return this.task(async () => {
      const archive = await this.crypto.call('parse', { text });
      const options = this.verificationOptions(archive);
      const verification = await this.crypto.call('verify', { archive, options });
      if (!verification.valid) throw new Error(verification.checks.find(check => check.status === 'fail')?.message || 'Archive verification failed.');
      // Imported historical copies are separate read-only views, never overwrite a registered head.
      this.imported = { id: archive.specimen_id, archive, verification, imported: true, reference: true };
      this.activate(this.imported);
      this.emit('Public archive verified and opened read-only. Importing does not restore signing authority.');
      return verification;
    }, 'import');
  }
  async unlock(password, backup = this.current?.encryptedKey) {
    this.requireCapability('unlock');
    return this.task(async () => {
      const item = this.current;
      if (!item || !backup) throw new Error('Choose a matching encrypted key backup.');
      const checked = await this.verifyItem(item);
      if (!checked.valid) throw new Error('The selected archive failed verification. Its previous valid device copy was preserved.');
      const genesis = item.archive.records[0];
      const restored = await this.crypto.call('restore', {
        backup, password, expectedPublicKey: genesis.payload.data.public_key,
        expectedSpecimenId: item.id, expectedGenesisHash: genesis.record_hash,
      });
      const known = this.items.find(saved => saved.id === item.id);
      const writable = known ? { ...known } : { ...item, reference: false, imported: false, encryptedKey: backup, savedAt: new Date().toISOString() };
      // A successful key unlock alone does not commit an event or replace server history.
      try { if (!writable.draft) await this.refreshRegisteredHead(writable); }
      catch (error) { await this.crypto.call('lock', { handle: restored.handle }); throw error; }
      if (this.handle) await this.crypto.call('lock', { handle: this.handle });
      this.handle = restored.handle; this.keyId = item.id;
      if (item.reference || item.imported) this.activate(writable); else this.current = writable;
      if (writable.registeredFresh) this.registryResult(writable, 'found');
      await this.rememberPersonalSelection(writable);
      this.emit(writable.pending || writable.uncertain ? 'Matching key unlocked; the fixed pending submission must still be resolved before signing.' : writable.draft ? 'Matching draft key unlocked. Complete wallet ownership before registration.' : 'Matching key unlocked. Registered history synchronized before signing.');
    }, 'unlock');
  }
  async lock() { const handle = this.handle, keyId = this.keyId; if (handle) await this.crypto.call('lock', { handle }); if (this.handle === handle && this.keyId === keyId) { this.handle = null; this.keyId = null; this.emit('Signing key locked.'); } }
  async tamper(kind, index = 0) {
    if (!this.current?.archive) throw new Error('Open a valid archive first.');
    if (!['field', 'signature', 'gap', 'key'].includes(kind)) throw new Error('Choose a supported integrity experiment.');
    return this.task(async () => {
      const item = this.current, copy = structuredClone(item.archive);
      index = Math.max(0, Math.min(Number.isInteger(index) ? index : 0, copy.records.length - 1));
      let path, before, after, summary;
      if (kind === 'gap') {
        if (copy.records.length < 3) throw new Error('A history-gap experiment needs at least three signed records so an interior event can be removed.');
        index = Math.floor(copy.records.length / 2);
        const removed = copy.records.splice(index, 1)[0];
        path = `records[${index}]`;
        before = { record_type: removed.payload.record_type, sequence: removed.payload.sequence, record_hash: removed.record_hash }; after = null;
        summary = `Removed interior ${removed.payload.record_type} record at array index ${index}; the original archive is unchanged.`;
      } else if (kind === 'field') {
        path = `records[${index}].payload.created_at`; before = copy.records[index].payload.created_at;
        after = before === '2000-01-01T00:00:00.000Z' ? '1999-01-01T00:00:00.000Z' : '2000-01-01T00:00:00.000Z';
        copy.records[index].payload.created_at = after;
        summary = `Changed a signed timestamp at record index ${index}; the original archive is unchanged.`;
      } else if (kind === 'signature') {
        path = `records[${index}].envelope.signature`; before = copy.records[index].envelope.signature;
        after = (before[0] === '0' ? '1' : '0') + before.slice(1); copy.records[index].envelope.signature = after;
        summary = `Changed a signature byte at record index ${index}; the original archive is unchanged.`;
      } else {
        index = 0; path = 'records[0].payload.data.public_key'; before = copy.records[0].payload.data.public_key;
        after = (before[0] === '0' ? '1' : '0') + before.slice(1); copy.records[0].payload.data.public_key = after;
        summary = 'Replaced the birth public key in a copy; the known genesis anchor and original archive are unchanged.';
      }
      const result = await this.crypto.call('verify', { archive: copy, options: this.verificationOptions(item) });
      this.activity('Checked a tampered copy: ' + kind);
      return { ...result, experiment: { kind, index, path, before, after, summary } };
    }, 'experiment');
  }
  activity(message) { this.activities.unshift({ message, at: new Date().toISOString() }); this.activities = this.activities.slice(0, 20); }
  download(value, suffix) {
    const blob = new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob);
    link.download = `${SITE_CONFIG.slug || 'qunorin'}-${this.current.id.slice(-12)}-${suffix}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  exportPublic() { this.requireCapability('exportPublic'); this.download(this.current.archive, 'public-archive'); this.activity('Public file exported'); this.emit('Public archive exported. Keep a separate copy of your encrypted key backup.'); }
  exportBackup() { this.requireCapability('exportBackup'); this.download(this.current.encryptedKey, 'encrypted-key'); this.emit('Encrypted key backup exported. Keep its password separately.'); }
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
    return this.task(() => this.inspectCheckpoint(this.current), 'checkCheckpoint');
  }
  async inspectCheckpoint(item) {
      if (!item?.checkpointPending && (item?.reference || item?.archive?.checkpoints?.length)) {
        const checkpoint = item.archive.checkpoints.at(-1);
        if (!checkpoint) throw new Error('This public archive has no checkpoint attachment to check.');
        if (!item.archive.records.some(record => record.record_hash === checkpoint.record_hash)) throw new Error('This checkpoint attachment does not reference a signed record in the current archive.');
        const owner = item.archive.ownership_proofs[0]?.payload.wallet || checkpoint.wallet;
        const result = await this.checkpointVerifier({ rpc: this.checkpointRpc, signature: checkpoint.signature, wallet: owner, specimenId: item.id, recordHash: checkpoint.record_hash, network: checkpoint.network });
        item.checkedCheckpoint = result;
        item.freshCheckpoint = { status: result.valid && result.status === 'confirmed' ? 'confirmed' : result.status, checkedAt: new Date().toISOString() };
        this.emit(result.valid && result.status === 'confirmed' ? 'Attached Solana devnet checkpoint confirmed by a fresh RPC check.' : result.reason || 'This checkpoint has not been confirmed.');
        return result;
      }
      if (!item?.checkpointPending) throw new Error('There is no saved checkpoint attempt for this archive.');
      const result = await this.wallet.checkCheckpoint(item.checkpointPending);
      if (item.reference) {
        item.checkedCheckpoint = result;
        item.freshCheckpoint = { status: result.valid && result.status === 'confirmed' ? 'confirmed' : result.status, checkedAt: new Date().toISOString() };
        this.emit(result.reason || 'The original public checkpoint attempt was checked without registering or signing.');
        return result;
      }
      return this.registerCheckpoint(item, result);
  }
  async anchor(recordHash) {
    this.requireCapability('anchor');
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
    }, 'anchor');
  }
}
