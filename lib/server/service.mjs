import { createHash, randomBytes, createPublicKey, verify as verifyEd25519 } from 'node:crypto';
import { canonicalize, verifyArchive, makeArchive, publicKeyFingerprint, verifyBindingSignature, ProtocolError } from '../protocol.mjs';
import { NETWORK, DEVNET_GENESIS_HASH, memoPayload, validateCheckpointTransaction } from '../solana.mjs';
import { createLfdProvider } from './qrng.mjs';
import { createRpc, validateRpcInput } from './rpc.mjs';
import { ServiceError, requireThat, unavailable, registryReason } from './errors.mjs';

const SPECIMEN = /^milono:[a-f0-9]{64}$/;
const HASH = /^[a-f0-9]{64}$/;
const IDEMPOTENCY = /^[A-Za-z0-9_-]{16,128}$/;
const BINDING_FIELDS = ['domain', 'purpose', 'network', 'wallet', 'specimen_id', 'genesis_record_hash', 'public_key_fingerprint', 'nonce', 'issued_at', 'expires_at'];
const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const digest = value => createHash('sha256').update(canonicalize(value)).digest('hex');
const iso = d => new Date(d).toISOString();
function fields(object, allowed, required = allowed) {
  requireThat(object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).every(k => allowed.includes(k)) && required.every(k => own(object, k)), 400, 'INVALID_FIELDS', 'The request has missing or unsupported fields.');
}
function checkSpecimen(id) { requireThat(typeof id === 'string' && SPECIMEN.test(id), 400, 'INVALID_SPECIMEN', 'Invalid specimen identifier.'); }
function checkHash(hash) { requireThat(typeof hash === 'string' && HASH.test(hash), 400, 'INVALID_HASH', 'Invalid record digest.'); }
function time(value) { const n = Date.parse(value); return typeof value === 'string' && Number.isFinite(n) && iso(n) === value ? n : NaN; }
export function decodeBase58(input) {
  requireThat(typeof input === 'string' && input.length >= 32 && input.length <= 88 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(input), 400, 'INVALID_WALLET', 'Invalid Solana address or signature.');
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n; for (const c of input) n = n * 58n + BigInt(alphabet.indexOf(c));
  const hex = n.toString(16); const bytes = n === 0n ? Buffer.alloc(0) : Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
  return Buffer.concat([Buffer.alloc((/^1*/.exec(input) || [''])[0].length), bytes]);
}
function checkWallet(address) { requireThat(decodeBase58(address).length === 32, 400, 'INVALID_WALLET', 'A 32-byte Solana address is required.'); }
function verifyWallet(payload, signature) {
  if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/.test(signature)) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), decodeBase58(payload.wallet)]), format: 'der', type: 'spki' });
    return verifyEd25519(null, Buffer.from(canonicalize(payload)), key, Buffer.from(signature, 'hex'));
  } catch { return false; }
}
function receiptView(receipt) { const { fingerprint, ...publicReceipt } = receipt; return publicReceipt; }
function response(specimen, receipt) { return { archive: specimen.archive, head: specimen.head, receipt: receiptView(receipt) }; }

export function createService({ store = null, registryReasonCode = null, sourceProvider = createLfdProvider(), rpc = createRpc({ expectedGenesisHash: DEVNET_GENESIS_HASH }), clock = () => new Date(), publicOrigin = 'http://127.0.0.1:6100', origins = [], bindingDomain = null, verifier = verifyArchive, bindingVerifier = verifyBindingSignature, walletVerifier = verifyWallet, checkpointVerifier = validateCheckpointTransaction } = {}) {
  const allowed = new Set([new URL(publicOrigin).origin, ...origins.map(o => new URL(o).origin)]);
  let cryptoActive = 0;
  let rpcActive = 0;
  let rpcWindow = { starts: Date.now(), count: 0 };
  let lastRegistryFailure = registryReason(registryReasonCode, 'REGISTRY_CONFIG_MISSING');
  function originContext(origin) {
    if (origin) requireThat(allowed.has(origin), 403, 'ORIGIN_FORBIDDEN', 'This origin is not allowed to submit archive operations.');
    return { origin: origin || new URL(publicOrigin).origin, domain: bindingDomain || new URL(origin || publicOrigin).host };
  }
  async function availableStore() { if (!store?.available) throw unavailable(lastRegistryFailure); return store; }
  async function storage(fn) {
    await availableStore();
    try { return await fn(); }
    catch (error) {
      if (error instanceof ServiceError && error.status !== 503) throw error;
      lastRegistryFailure = registryReason(error);
      throw unavailable(lastRegistryFailure);
    }
  }
  async function quota(group, ip, limit = 20, seconds = 60) {
    // Persist limits across concurrent Vercel instances. IP is hashed and never
    // stored together with wallet/archive identifiers.
    const key = `${group}:${createHash('sha256').update(String(ip || 'local')).digest('hex').slice(0, 32)}`;
    const allowed = await storage(() => store.quota(key, limit, seconds, clock().getTime()));
    requireThat(allowed, 429, 'RATE_LIMIT', 'Too many requests. Please wait before trying again.');
  }
  async function limitedVerify(archive, options) {
    requireThat(cryptoActive < 2, 429, 'VERIFY_BUSY', 'Archive verification is busy. Please retry shortly.');
    requireThat(archive.records.length <= 512 && Buffer.byteLength(canonicalize(archive)) <= MAX_ARCHIVE_BYTES, 413, 'ARCHIVE_LIMIT', 'This archive exceeds the supported record or file limit.');
    cryptoActive++;
    try {
      const verdict = await verifier(archive, options);
      requireThat(verdict?.valid === true, 422, 'ARCHIVE_INVALID', 'Archive signature, identity, body or history verification failed.');
      return verdict;
    } finally { cryptoActive--; }
  }
  async function priorResponse(key, fingerprint) {
    const prior = await storage(() => store.get('receipt', key));
    if (!prior) return null;
    requireThat(prior.fingerprint === fingerprint, 409, 'IDEMPOTENCY_CONFLICT', 'This submission identifier already belongs to different signed content.');
    const specimen = await storage(() => store.get('specimen', prior.specimen_id));
    if (!specimen) throw unavailable(); return response(specimen, prior);
  }
  function checkIdempotency(key) { requireThat(typeof key === 'string' && IDEMPOTENCY.test(key), 400, 'INVALID_IDEMPOTENCY_KEY', 'Use a persistent submission identifier of 16 to 128 letters, digits, underscores or dashes.'); }
  function ensureFresh(record) {
    const created = time(record?.payload?.created_at), now = clock().getTime();
    requireThat(Number.isFinite(created) && created <= now + 60000 && created >= now - 24 * 60 * 60 * 1000, 422, 'RECORD_TIME_INVALID', 'The new record time is invalid or too old to register.');
  }
  async function dispatch({ method = 'GET', op = 'health', body = null, query = {}, origin = null, ip = 'local' } = {}) {
    const context = originContext(origin);
    if (op === 'health' && method === 'GET') {
      let available = false;
      if (store?.available) {
        try { available = !!await store.ping(); if (!available) lastRegistryFailure = 'REGISTRY_UNREACHABLE'; }
        catch (error) { lastRegistryFailure = registryReason(error); }
      }
      return { ok: true, network: NETWORK, registry: { available, reason_code: available ? 'REGISTRY_AVAILABLE' : lastRegistryFailure, message: available ? 'Archive registry is available.' : 'Archive registration is temporarily unavailable.' }, source: sourceProvider.status?.() || { available: false, message: 'Source availability has not been checked.' } };
    }
    if (op === 'rpc' && method === 'POST') {
      fields(body, ['method', 'params']); validateRpcInput(body.method, body.params);
      // RPC access is independent of archive availability, but never of devnet
      // validation. No destination URL is accepted in the public request.
      if (store?.available) await quota('rpc', ip, 100);
      else {
        // This is solely an ephemeral abuse budget, never a registry or a
        // successful persistence fallback when cloud storage is absent.
        if (Date.now() - rpcWindow.starts >= 60000) rpcWindow = { starts: Date.now(), count: 0 };
        requireThat(++rpcWindow.count <= 100, 429, 'RATE_LIMIT', 'Too many Solana requests. Please wait before retrying.');
      }
      requireThat(rpcActive < 4, 429, 'RPC_BUSY', 'Solana requests are busy. Please retry shortly.');
      rpcActive++;
      try { return { result: await rpc(body.method, body.params) }; } finally { rpcActive--; }
    }
    await availableStore();
    if (method === 'GET') {
      if (op === 'source') {
        await quota('source', ip, 3); await quota('source-global', 'global', 12);
        const source = await sourceProvider.collect();
        // Only actual provider returns are eligible; never generate fallback
        // entropy in this service. Persist before exposing a usable collection.
        const saved = await storage(() => store.put('collection', source.collection_id, { source, used_by: null }, { nx: true }));
        requireThat(saved, 503, 'SOURCE_SAVE_FAILED', 'The collected source could not be saved. Please retry later.');
        return source;
      }
      if (op === 'receipt') {
        checkIdempotency(query.id);
        const receipt = await storage(() => store.get('receipt', query.id));
        requireThat(receipt, 404, 'RECEIPT_NOT_FOUND', 'This submission is not registered. Retry the same signed bytes and submission identifier.');
        const specimen = await storage(() => store.get('specimen', receipt.specimen_id));
        if (!specimen) throw unavailable(); return response(specimen, receipt);
      }
      if (op === 'archive' || op === 'head') {
        checkSpecimen(query.id); const specimen = await storage(() => store.get('specimen', query.id));
        requireThat(specimen, 404, 'ARCHIVE_NOT_FOUND', 'No registered archive was found.');
        return op === 'archive' ? specimen.archive : specimen.head;
      }
    }
    if (method === 'POST' && op === 'challenge') {
      fields(body, ['wallet', 'network', 'specimen_id', 'genesis_record_hash', 'public_key_fingerprint']);
      checkWallet(body.wallet); checkSpecimen(body.specimen_id); checkHash(body.genesis_record_hash); checkHash(body.public_key_fingerprint);
      requireThat(body.network === NETWORK, 400, 'WRONG_NETWORK', 'Ownership binding is available on Solana devnet only.');
      await quota('challenge', ip, 12);
      const now = clock().getTime();
      const payload = { domain: context.domain, purpose: 'milono/ownership/v1', network: NETWORK, wallet: body.wallet, specimen_id: body.specimen_id, genesis_record_hash: body.genesis_record_hash, public_key_fingerprint: body.public_key_fingerprint, nonce: randomBytes(32).toString('hex'), issued_at: iso(now), expires_at: iso(now + 5 * 60 * 1000) };
      const saved = await storage(() => store.put('challenge', payload.nonce, { payload, expires_at_ms: now + 5 * 60 * 1000, used: false }, { nx: true }));
      requireThat(saved, 503, 'CHALLENGE_SAVE_FAILED', 'The ownership challenge could not be saved. Please retry later.');
      return payload;
    }
    if (method === 'POST' && op === 'genesis') {
      fields(body, ['record', 'ownership', 'idempotency_key']); checkIdempotency(body.idempotency_key);
      const fingerprint = digest({ op, body }); const duplicate = await priorResponse(body.idempotency_key, fingerprint); if (duplicate) return duplicate;
      await quota('register', ip, 6);
      fields(body.ownership, ['payload', 'wallet_signature', 'pq_signature']); fields(body.ownership.payload, BINDING_FIELDS);
      const archive = makeArchive([body.record]); const verdict = await limitedVerify(archive);
      const payload = body.ownership.payload, record = body.record, id = record.payload.specimen_id;
      ensureFresh(record); checkSpecimen(id); checkWallet(payload.wallet);
      requireThat(record.payload.record_type === 'GENESIS', 422, 'EXPECTED_GENESIS', 'A signed birth record is required.');
      const key = record.payload.data.public_key;
      const now = clock().getTime(), issued = time(payload.issued_at), expires = time(payload.expires_at);
      requireThat(payload.domain === context.domain && payload.purpose === 'milono/ownership/v1' && payload.network === NETWORK && payload.specimen_id === id && payload.genesis_record_hash === record.record_hash && payload.public_key_fingerprint === await publicKeyFingerprint(key), 422, 'BINDING_MISMATCH', 'The ownership proof does not match this domain, network, birth or signing key.');
      requireThat(Number.isFinite(issued) && Number.isFinite(expires) && issued <= now + 30000 && expires > now && expires - issued === 300000 && /^[a-f0-9]{64}$/.test(payload.nonce), 422, 'CHALLENGE_EXPIRED', 'The ownership challenge is expired or invalid.');
      const challenge = await storage(() => store.get('challenge', payload.nonce));
      requireThat(challenge && !challenge.used && canonicalize(challenge.payload) === canonicalize(payload), 409, 'CHALLENGE_UNAVAILABLE', 'This ownership challenge is unknown or already used.');
      requireThat(await walletVerifier(payload, body.ownership.wallet_signature) && await bindingVerifier(payload, body.ownership.pq_signature, key), 422, 'OWNERSHIP_SIGNATURE_INVALID', 'Both the wallet and specimen signatures must verify the ownership binding.');
      const source = record.payload.data.source;
      const collection = await storage(() => store.get('collection', source?.collection_id));
      requireThat(collection && !collection.used_by && canonicalize(collection.source) === canonicalize(source), 422, 'SOURCE_COLLECTION_MISMATCH', 'The birth source does not match an unused collection saved by this application.');
      const registeredAt = clock().toISOString();
      archive.ownership_proofs = [{ ...body.ownership, registered_at: registeredAt }];
      // Include the final public attachments in strict server-side verification.
      await limitedVerify(archive, { expectedSpecimenId: id, expectedGenesisHash: record.record_hash, expectedPublicKey: key });
      const head = { specimen_id: id, record_hash: record.record_hash, sequence: 0, registered_at: registeredAt, genesis_record_hash: record.record_hash, public_key_fingerprint: payload.public_key_fingerprint };
      const receipt = { idempotency_key: body.idempotency_key, fingerprint, specimen_id: id, record_hash: record.record_hash, sequence: 0, registered_at: registeredAt };
      const result = await storage(() => store.commit({ kind: 'genesis', id, fingerprint, specimen: { archive, head, wallet: payload.wallet, public_key: key }, receipt, nonce: payload.nonce, challenge_payload: challenge.payload, collection_id: source.collection_id, now: clock().getTime() }));
      return response(result.specimen, result.receipt);
    }
    if (method === 'POST' && op === 'event') {
      fields(body, ['specimen_id', 'record', 'expected_head_hash', 'idempotency_key']); checkSpecimen(body.specimen_id); checkHash(body.expected_head_hash); checkIdempotency(body.idempotency_key);
      const fingerprint = digest({ op, body }); const duplicate = await priorResponse(body.idempotency_key, fingerprint); if (duplicate) return duplicate;
      await quota('register', ip, 6);
      const current = await storage(() => store.get('specimen', body.specimen_id));
      requireThat(current, 404, 'ARCHIVE_NOT_FOUND', 'No registered birth exists for this specimen.');
      requireThat(current.head.record_hash === body.expected_head_hash, 409, 'HEAD_CONFLICT', 'The registered history changed. Reload the current head before signing another event.');
      ensureFresh(body.record);
      const p = body.record.payload;
      const previousState = current.archive.records.at(-1).payload.state;
      requireThat(p.specimen_id === body.specimen_id && p.previous_record_hash === body.expected_head_hash && p.sequence === current.head.sequence + 1 && p.genesis_record_hash === current.head.genesis_record_hash && p.signer_key_id === current.head.public_key_fingerprint && ((p.record_type === 'TUN' && previousState === 'ACTIVE' && p.state === 'TUN') || (p.record_type === 'WAKE' && previousState === 'TUN' && p.state === 'ACTIVE')), 422, 'EVENT_LINK_INVALID', 'The event does not extend the registered history with its fixed birth key and a valid state transition.');
      const archive = { ...current.archive, records: [...current.archive.records, body.record] };
      await limitedVerify(archive, { expectedSpecimenId: body.specimen_id, expectedGenesisHash: current.head.genesis_record_hash, expectedPublicKey: current.public_key });
      const registeredAt = clock().toISOString(); const head = { ...current.head, record_hash: body.record.record_hash, sequence: p.sequence, registered_at: registeredAt };
      const receipt = { idempotency_key: body.idempotency_key, fingerprint, specimen_id: body.specimen_id, record_hash: body.record.record_hash, sequence: p.sequence, registered_at: registeredAt };
      const result = await storage(() => store.commit({ kind: 'event', id: body.specimen_id, fingerprint, expected_head: body.expected_head_hash, specimen: { ...current, archive, head }, receipt, now: clock().getTime() }));
      return response(result.specimen, result.receipt);
    }
    if (method === 'POST' && op === 'checkpoint') {
      fields(body, ['specimen_id', 'record_hash', 'signature', 'network']); checkSpecimen(body.specimen_id); checkHash(body.record_hash);
      requireThat(body.network === NETWORK, 400, 'WRONG_NETWORK', 'Checkpoints are available on Solana devnet only.');
      requireThat(decodeBase58(body.signature).length === 64, 400, 'INVALID_SIGNATURE', 'Invalid transaction signature.');
      await quota('checkpoint', ip, 12);
      const current = await storage(() => store.get('specimen', body.specimen_id));
      requireThat(current, 404, 'ARCHIVE_NOT_FOUND', 'No registered archive was found.');
      requireThat(current.archive.checkpoints.length < 512 || current.archive.checkpoints.some(c => c.signature === body.signature), 413, 'CHECKPOINT_LIMIT', 'This archive has reached its checkpoint attachment limit.');
      const referencedRecord = current.archive.records.find(r => r.record_hash === body.record_hash);
      requireThat(referencedRecord, 422, 'RECORD_NOT_REGISTERED', 'The checkpoint must reference a registered signed record.');
      const [genesisHash, statuses, transaction] = await Promise.all([rpc('getGenesisHash', []), rpc('getSignatureStatuses', [[body.signature], { searchTransactionHistory: true }]), rpc('getTransaction', [body.signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }])]);
      const status = statuses?.value?.[0] || null;
      const checked = await checkpointVerifier({ transaction, status, network: NETWORK, genesisHash, signature: body.signature, wallet: current.wallet, specimenId: body.specimen_id, recordHash: body.record_hash, commitment: 'confirmed' });
      if (checked.status === 'pending') return { status: 'pending', network: NETWORK, signature: body.signature, message: checked.reason || 'Waiting for transaction confirmation.' };
      requireThat(checked.valid && checked.status === 'confirmed', 422, 'CHECKPOINT_REJECTED', checked.reason || 'The transaction does not confirm the expected checkpoint.');
      const confirmedAt = clock().toISOString();
      const checkpoint = { network: NETWORK, signature: body.signature, record_hash: body.record_hash, specimen_id: body.specimen_id, wallet: current.wallet, memo: memoPayload(body.specimen_id, body.record_hash), slot: checked.slot, block_time: checked.blockTime === null || checked.blockTime === undefined ? null : iso(checked.blockTime * 1000), confirmed_at: confirmedAt, confirmation_status: status.confirmationStatus };
      makeArchive(current.archive.records, { ownership_proofs: current.archive.ownership_proofs, checkpoints: [...current.archive.checkpoints.filter(c => c.signature !== body.signature), checkpoint] });
      const fingerprint = digest({ op, body }), idempotencyKey = `checkpoint_${createHash('sha256').update(body.signature).digest('hex')}`;
      const receipt = { idempotency_key: idempotencyKey, fingerprint, specimen_id: body.specimen_id, record_hash: body.record_hash, sequence: referencedRecord.payload.sequence, registered_at: confirmedAt };
      const result = await storage(() => store.commit({ kind: 'checkpoint', id: body.specimen_id, fingerprint, checkpoint, receipt, now: clock().getTime() }));
      return { status: 'confirmed', checkpoint, ...response(result.specimen, result.receipt) };
    }
    throw new ServiceError(405, 'OPERATION_NOT_ALLOWED', 'This operation or HTTP method is not supported.');
  }
  return {
    async handle(request) {
      try { return { status: 200, body: await dispatch(request) }; }
      catch (e) {
        const formatError = e instanceof ProtocolError;
        return { status: e instanceof ServiceError ? e.status : formatError ? 422 : 500, body: { error: { code: e instanceof ServiceError ? e.code : formatError ? 'ARCHIVE_INVALID' : 'REQUEST_FAILED', ...(e instanceof ServiceError && e.code === 'REGISTRY_UNAVAILABLE' ? { reason_code: registryReason(e) } : {}), message: e instanceof ServiceError ? e.message : formatError ? 'The archive contains invalid or unsupported fields.' : 'This request could not be completed. Check the submission receipt before retrying the same signed bytes.' } } };
      }
    },
    allowedOrigins: allowed
  };
}
