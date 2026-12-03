import jcs from 'canonicalize';
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { assertJsonValue, parseStrictJson, ProtocolError } from './strict-json.mjs';

export { ProtocolError } from './strict-json.mjs';
export const ALGORITHM = 'SLH-DSA-SHA2-128s';
export const ARCHIVE_SCHEMA = 'milono.archive.v1';
export const BODY_SCHEMA = 'milono.body.v1';
export const RECORD_SCHEMA = 'milono.record.v1';
export const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDS = 512;
export const SIGNATURE_BYTES = 7856;
export const PUBLIC_KEY_BYTES = 32;
export const SECRET_KEY_BYTES = 64;
export const RECORD_CONTEXT = 'milono/record/v1';
export const BINDING_CONTEXT = 'milono/ownership/v1';
export const BODY_SALT = 'MILONO Quantum Life Archive / Body Schema v1';
export const BODY_INFO = 'milono/body/v1';
export const BACKUP_SCHEMA = 'milono.key-backup.v1';
export const BACKUP_ITERATIONS = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const hexPattern = /^[0-9a-f]+$/;
const specimenPattern = /^milono:[0-9a-f]{64}$/;
const sensitiveKey = /^(?:secret_?key|private_?key|password|passphrase|mnemonic|seed|seed_?phrase|wallet_?seed|token|access_?token|api_?key|credentials)$/i;

function fail(code, message, path) { throw new ProtocolError(code, message, path); }
function ensure(condition, code, message, path = '$') { if (!condition) fail(code, message, path); }
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function fields(value, required, optional = [], path = '$') {
  ensure(plain(value), 'SCHEMA', 'Expected an object', path);
  for (const key of required) ensure(Object.hasOwn(value, key), 'SCHEMA', 'Required field is missing', `${path}.${key}`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) ensure(allowed.has(key), 'FIELD', 'Unsupported field', `${path}.${key}`);
}
function text(value, min, max, path) { ensure(typeof value === 'string' && value.length >= min && value.length <= max, 'SCHEMA', 'Invalid string length or type', path); }
function hex(value, length, path = '$') { ensure(typeof value === 'string' && value.length === length * 2 && hexPattern.test(value), 'ENCODING', 'Expected fixed-length lowercase hexadecimal bytes', path); }
function utc(value, path) {
  ensure(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, 'TIME', 'Expected UTC ISO time with milliseconds', path);
}
function noSecrets(value, path = '$') {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveKey.test(key)) fail('SECRET_FIELD', 'Secret material is forbidden in a public archive', `${path}.${key}`);
    noSecrets(item, `${path}.${key}`);
  }
}
function bytes(value) {
  if (typeof value === 'string') return encoder.encode(value);
  ensure(value instanceof Uint8Array, 'TYPE', 'Expected UTF-8 text or Uint8Array');
  return value;
}
export function bytesToHex(value) { return Array.from(value, byte => byte.toString(16).padStart(2, '0')).join(''); }
export function hexToBytes(value) {
  ensure(typeof value === 'string' && value.length % 2 === 0 && (value.length === 0 || hexPattern.test(value)), 'ENCODING', 'Invalid lowercase hexadecimal encoding');
  return Uint8Array.from(value.match(/../g) || [], part => parseInt(part, 16));
}
function joinBytes(...parts) {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}
function random(length) {
  ensure(globalThis.crypto?.getRandomValues, 'CRYPTO_UNAVAILABLE', 'A secure random-number generator is required');
  return crypto.getRandomValues(new Uint8Array(length));
}
function subtle() {
  ensure(globalThis.crypto?.subtle, 'CRYPTO_UNAVAILABLE', 'WebCrypto is required for encrypted key backups');
  return crypto.subtle;
}
export function canonicalize(value) {
  assertJsonValue(value);
  const result = jcs(value);
  ensure(typeof result === 'string', 'TYPE', 'Value cannot be canonically encoded');
  return result;
}
export async function sha256Hex(value) { return bytesToHex(sha256(bytes(value))); }
function hash(value) { return bytesToHex(sha256(bytes(value))); }
function clone(value) { return parseStrictJson(canonicalize(value)); }
export async function publicKeyFingerprint(publicKeyHex) { hex(publicKeyHex, PUBLIC_KEY_BYTES); return hash(hexToBytes(publicKeyHex)); }

function sourceShape(source, path = '$.source') {
  fields(source, ['provider_name', 'endpoint_id', 'collected_at', 'sample_bytes', 'sample_digest', 'collection_id', 'provider_receipt'], [], path);
  text(source.provider_name, 1, 128, `${path}.provider_name`);
  text(source.endpoint_id, 1, 256, `${path}.endpoint_id`);
  utc(source.collected_at, `${path}.collected_at`);
  hex(source.sample_bytes, 32, `${path}.sample_bytes`);
  hex(source.sample_digest, 32, `${path}.sample_digest`);
  text(source.collection_id, 1, 128, `${path}.collection_id`);
  if (source.provider_receipt !== null) {
    ensure(plain(source.provider_receipt), 'SCHEMA', 'Provider receipt must be an object or null', `${path}.provider_receipt`);
    ensure(encoder.encode(canonicalize(source.provider_receipt)).length <= 4096, 'LIMIT', 'Provider receipt exceeds 4 KiB', path);
    noSecrets(source.provider_receipt, `${path}.provider_receipt`);
  }
}
export async function deriveBody(source) {
  assertJsonValue(source); sourceShape(source);
  const sample = hexToBytes(source.sample_bytes);
  ensure(hash(sample) === source.sample_digest, 'SOURCE_DIGEST', 'Public source sample digest does not match');
  const vector = hkdf(sha256, sample, encoder.encode(BODY_SALT), encoder.encode(BODY_INFO), 256);
  const digest = hash(joinBytes(encoder.encode('milono/body-digest/v1\0'), vector));
  const nodes = Array.from({ length: 32 }, (_, id) => {
    const n = id * 8;
    return { id, x: 100 + Math.round(vector[n] * 800 / 255), y: 100 + Math.round(vector[n + 1] * 800 / 255), radius: 3 + (vector[n + 2] % 6), phase: vector[n + 3], parent: id === 0 ? 0 : vector[n + 4] % id };
  });
  return { schema_version: BODY_SCHEMA, vector: Array.from(vector), digest, nodes };
}
function snapshotShape(snapshot, state, path) {
  fields(snapshot, ['integrity', 'pose', 'revision'], [], path);
  ensure(snapshot.integrity === 'intact' && snapshot.pose === state && snapshot.revision === 1, 'SNAPSHOT', 'Unsupported or inconsistent state snapshot', path);
}
function bindingShape(payload, path = '$.ownership.payload') {
  fields(payload, ['domain', 'purpose', 'network', 'wallet', 'specimen_id', 'genesis_record_hash', 'public_key_fingerprint', 'nonce', 'issued_at', 'expires_at'], [], path);
  text(payload.domain, 1, 255, `${path}.domain`);
  ensure(payload.purpose === BINDING_CONTEXT && payload.network === 'solana:devnet', 'BINDING', 'Unsupported ownership purpose or network', path);
  ensure(typeof payload.wallet === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(payload.wallet), 'BINDING', 'Invalid Solana wallet address', path);
  ensure(specimenPattern.test(payload.specimen_id), 'IDENTITY', 'Invalid specimen identifier', path);
  hex(payload.genesis_record_hash, 32, `${path}.genesis_record_hash`);
  hex(payload.public_key_fingerprint, 32, `${path}.public_key_fingerprint`);
  text(payload.nonce, 16, 128, `${path}.nonce`);
  utc(payload.issued_at, `${path}.issued_at`); utc(payload.expires_at, `${path}.expires_at`);
  ensure(payload.expires_at > payload.issued_at && Date.parse(payload.expires_at) - Date.parse(payload.issued_at) <= 15 * 60 * 1000, 'TIME', 'Ownership challenge lifetime is invalid', path);
}
function recordShape(record, path = '$.record') {
  fields(record, ['payload', 'envelope', 'record_hash'], [], path);
  hex(record.record_hash, 32, `${path}.record_hash`);
  const p = record.payload;
  fields(p, ['schema_version', 'record_type', 'specimen_id', 'sequence', 'previous_record_hash', 'genesis_record_hash', 'created_at', 'state', 'body_schema_version', 'body_digest', 'snapshot', 'signer_key_id', 'data'], [], `${path}.payload`);
  ensure(p.schema_version === RECORD_SCHEMA && p.body_schema_version === BODY_SCHEMA, 'VERSION', 'Unsupported record or body schema version', path);
  ensure(['GENESIS', 'TUN', 'WAKE'].includes(p.record_type), 'SCHEMA', 'Unsupported record type', path);
  ensure(typeof p.specimen_id === 'string' && specimenPattern.test(p.specimen_id), 'IDENTITY', 'Invalid specimen identifier', path);
  ensure(Number.isSafeInteger(p.sequence) && p.sequence >= 0 && p.sequence < MAX_RECORDS, 'SEQUENCE', 'Record sequence is outside supported limits', path);
  for (const name of ['previous_record_hash', 'genesis_record_hash']) if (p[name] !== null) hex(p[name], 32, `${path}.payload.${name}`);
  utc(p.created_at, `${path}.payload.created_at`);
  ensure(['ACTIVE', 'TUN'].includes(p.state), 'STATE', 'Unsupported stable state', path);
  hex(p.body_digest, 32, `${path}.payload.body_digest`); hex(p.signer_key_id, 32, `${path}.payload.signer_key_id`);
  snapshotShape(p.snapshot, p.state, `${path}.payload.snapshot`);
  if (p.record_type === 'GENESIS') {
    fields(p.data, ['source', 'public_key', 'creation_nonce', 'algorithm', 'body_vector'], [], `${path}.payload.data`);
    sourceShape(p.data.source, `${path}.payload.data.source`);
    hex(p.data.public_key, PUBLIC_KEY_BYTES, `${path}.payload.data.public_key`);
    hex(p.data.creation_nonce, 32, `${path}.payload.data.creation_nonce`);
    ensure(p.data.algorithm === ALGORITHM, 'ALGORITHM', 'Unsupported signature algorithm', path);
    ensure(Array.isArray(p.data.body_vector) && p.data.body_vector.length === 256 && p.data.body_vector.every(n => Number.isInteger(n) && n >= 0 && n <= 255), 'BODY', 'Body vector must contain exactly 256 bytes', path);
  } else {
    fields(p.data, ['reason'], [], `${path}.payload.data`);
    ensure(p.data.reason === 'user_requested', 'SCHEMA', 'Unsupported state event reason', path);
  }
  fields(record.envelope, ['algorithm', 'key_id', 'encoding', 'signature'], [], `${path}.envelope`);
  ensure(record.envelope.algorithm === ALGORITHM && record.envelope.encoding === 'hex', 'ALGORITHM', 'Unsupported signature envelope', path);
  hex(record.envelope.key_id, 32, `${path}.envelope.key_id`);
  hex(record.envelope.signature, SIGNATURE_BYTES, `${path}.envelope.signature`);
}
function archiveShape(archive) {
  assertJsonValue(archive); noSecrets(archive);
  fields(archive, ['schema_version', 'specimen_id', 'records', 'ownership_proofs', 'checkpoints']);
  ensure(archive.schema_version === ARCHIVE_SCHEMA, 'VERSION', 'Unsupported archive version');
  ensure(typeof archive.specimen_id === 'string' && specimenPattern.test(archive.specimen_id), 'IDENTITY', 'Invalid specimen identifier');
  ensure(Array.isArray(archive.records) && archive.records.length >= 1 && archive.records.length <= MAX_RECORDS, 'LIMIT', 'An archive must contain 1 to 512 records');
  archive.records.forEach((record, index) => recordShape(record, `$.records[${index}]`));
  ensure(Array.isArray(archive.ownership_proofs) && archive.ownership_proofs.length <= 8, 'LIMIT', 'Ownership proof limit exceeded');
  for (const proof of archive.ownership_proofs) {
    fields(proof, ['payload', 'wallet_signature', 'pq_signature'], ['registered_at'], '$.ownership_proofs');
    bindingShape(proof.payload); hex(proof.wallet_signature, 64, '$.ownership_proofs.wallet_signature');
    hex(proof.pq_signature, SIGNATURE_BYTES, '$.ownership_proofs.pq_signature');
    if (Object.hasOwn(proof, 'registered_at')) utc(proof.registered_at, '$.ownership_proofs.registered_at');
  }
  ensure(Array.isArray(archive.checkpoints) && archive.checkpoints.length <= MAX_RECORDS, 'LIMIT', 'Checkpoint limit exceeded');
  for (const checkpoint of archive.checkpoints) {
    fields(checkpoint, ['network', 'signature', 'record_hash', 'specimen_id', 'wallet', 'memo', 'slot', 'block_time', 'confirmed_at', 'confirmation_status'], [], '$.checkpoints');
    ensure(checkpoint.network === 'solana:devnet' && ['confirmed', 'finalized'].includes(checkpoint.confirmation_status), 'CHECKPOINT', 'Unsupported checkpoint network or status');
    ensure(typeof checkpoint.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(checkpoint.signature), 'CHECKPOINT', 'Invalid checkpoint transaction signature');
    ensure(checkpoint.specimen_id === archive.specimen_id, 'IDENTITY', 'Checkpoint specimen does not match');
    hex(checkpoint.record_hash, 32); text(checkpoint.wallet, 32, 44, '$.checkpoints.wallet');
    text(checkpoint.memo, 1, 512, '$.checkpoints.memo');
    ensure(Number.isSafeInteger(checkpoint.slot) && checkpoint.slot >= 0, 'CHECKPOINT', 'Invalid checkpoint slot');
    if (checkpoint.block_time !== null) utc(checkpoint.block_time, '$.checkpoints.block_time');
    utc(checkpoint.confirmed_at, '$.checkpoints.confirmed_at');
  }
  ensure(encoder.encode(canonicalize(archive)).length <= MAX_ARCHIVE_BYTES, 'LIMIT', 'Archive exceeds 10 MiB');
  return archive;
}
export function parseArchive(textValue) { return archiveShape(parseStrictJson(textValue, { maxBytes: MAX_ARCHIVE_BYTES })); }
export function makeArchive(records, attachments = {}) {
  fields(attachments, [], ['ownership_proofs', 'checkpoints']);
  ensure(Array.isArray(records) && records[0]?.payload, 'SCHEMA', 'A genesis record is required');
  return archiveShape(clone({ schema_version: ARCHIVE_SCHEMA, specimen_id: records[0].payload.specimen_id, records, ownership_proofs: Object.hasOwn(attachments, 'ownership_proofs') ? attachments.ownership_proofs : [], checkpoints: Object.hasOwn(attachments, 'checkpoints') ? attachments.checkpoints : [] }));
}
function specimenId(publicKey, nonce) { return 'milono:' + hash(canonicalize({ domain: 'milono/specimen/v1', algorithm: ALGORITHM, public_key: publicKey, creation_nonce: nonce })); }
function secretBytes(secretKey) { hex(secretKey, SECRET_KEY_BYTES, '$.secretKey'); return hexToBytes(secretKey); }
async function keyMatches(secretKey, publicKey) {
  hex(publicKey, PUBLIC_KEY_BYTES, '$.publicKey');
  const raw = secretBytes(secretKey);
  let regenerated;
  try {
    // getPublicKey only extracts the embedded public key. Recompute PK.root from the three seeds instead.
    regenerated = slh.keygen(raw.subarray(0, 48));
    ensure(bytesToHex(regenerated.publicKey) === publicKey && bytesToHex(regenerated.secretKey) === secretKey, 'KEY_MISMATCH', 'Signing key does not match the fixed public key');
  } finally { raw.fill(0); regenerated?.secretKey.fill(0); }
}
export async function generateKeyPair() {
  const pair = slh.keygen();
  try { return { publicKey: bytesToHex(pair.publicKey), secretKey: bytesToHex(pair.secretKey) }; }
  finally { pair.secretKey.fill(0); }
}
async function signedRecord(payload, secretKey, publicKey) {
  await keyMatches(secretKey, publicKey);
  const raw = secretBytes(secretKey);
  let signature;
  try { signature = slh.sign(encoder.encode(canonicalize(payload)), raw, { context: encoder.encode(RECORD_CONTEXT) }); }
  finally { raw.fill(0); }
  ensure(slh.verify(signature, encoder.encode(canonicalize(payload)), hexToBytes(publicKey), { context: encoder.encode(RECORD_CONTEXT) }), 'SIGNATURE', 'New signature failed self-verification');
  const envelope = { algorithm: ALGORITHM, key_id: payload.signer_key_id, encoding: 'hex', signature: bytesToHex(signature) };
  const record = { payload, envelope, record_hash: hash(canonicalize({ payload, envelope })) };
  recordShape(record);
  return clone(record);
}
export async function createGenesis({ source, publicKey, nonce, createdAt = new Date().toISOString() }, secretKey) {
  hex(publicKey, PUBLIC_KEY_BYTES); hex(nonce, 32); utc(createdAt);
  const body = await deriveBody(source);
  ensure(source.collected_at <= createdAt, 'TIME', 'Genesis cannot precede source collection');
  const payload = { schema_version: RECORD_SCHEMA, record_type: 'GENESIS', specimen_id: specimenId(publicKey, nonce), sequence: 0, previous_record_hash: null, genesis_record_hash: null, created_at: createdAt, state: 'ACTIVE', body_schema_version: BODY_SCHEMA, body_digest: body.digest, snapshot: { integrity: 'intact', pose: 'ACTIVE', revision: 1 }, signer_key_id: await publicKeyFingerprint(publicKey), data: { source: clone(source), public_key: publicKey, creation_nonce: nonce, algorithm: ALGORITHM, body_vector: body.vector } };
  return signedRecord(payload, secretKey, publicKey);
}
export async function createEvent({ archive, type, createdAt = new Date().toISOString(), snapshot }, secretKey) {
  const result = await verifyArchive(archive);
  ensure(result.valid, 'ARCHIVE_INVALID', 'The existing archive must verify before signing another event');
  ensure(archive.records.length < MAX_RECORDS, 'LIMIT', 'Archive event limit reached');
  const previous = archive.records.at(-1), genesis = archive.records[0];
  ensure((type === 'TUN' && previous.payload.state === 'ACTIVE') || (type === 'WAKE' && previous.payload.state === 'TUN'), 'STATE', 'Illegal lifecycle transition');
  utc(createdAt); ensure(createdAt >= previous.payload.created_at, 'TIME', 'Event time cannot precede its predecessor');
  const state = type === 'TUN' ? 'TUN' : 'ACTIVE';
  const payload = { schema_version: RECORD_SCHEMA, record_type: type, specimen_id: archive.specimen_id, sequence: previous.payload.sequence + 1, previous_record_hash: previous.record_hash, genesis_record_hash: genesis.record_hash, created_at: createdAt, state, body_schema_version: BODY_SCHEMA, body_digest: genesis.payload.body_digest, snapshot: snapshot ? clone(snapshot) : { integrity: 'intact', pose: state, revision: 1 }, signer_key_id: genesis.payload.signer_key_id, data: { reason: 'user_requested' } };
  snapshotShape(payload.snapshot, state, '$.snapshot');
  return signedRecord(payload, secretKey, genesis.payload.data.public_key);
}
export async function signBinding(bindingPayload, secretKey) {
  assertJsonValue(bindingPayload); bindingShape(bindingPayload);
  const raw = secretBytes(secretKey);
  try {
    ensure(hash(raw.subarray(32)) === bindingPayload.public_key_fingerprint, 'KEY_MISMATCH', 'Ownership fingerprint does not match signing key');
    const message = encoder.encode(canonicalize(bindingPayload));
    const signature = slh.sign(message, raw, { context: encoder.encode(BINDING_CONTEXT) });
    ensure(slh.verify(signature, message, raw.subarray(32), { context: encoder.encode(BINDING_CONTEXT) }), 'SIGNATURE', 'New ownership signature failed self-verification');
    return bytesToHex(signature);
  } finally { raw.fill(0); }
}
export async function verifyBindingSignature(bindingPayload, signatureHex, publicKeyHex) {
  try {
    assertJsonValue(bindingPayload); bindingShape(bindingPayload); hex(signatureHex, SIGNATURE_BYTES); hex(publicKeyHex, PUBLIC_KEY_BYTES);
    if (hash(hexToBytes(publicKeyHex)) !== bindingPayload.public_key_fingerprint) return false;
    return slh.verify(hexToBytes(signatureHex), encoder.encode(canonicalize(bindingPayload)), hexToBytes(publicKeyHex), { context: encoder.encode(BINDING_CONTEXT) });
  } catch { return false; }
}
function walletBytes(address) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let number = 0n;
  for (const character of address) { const digit = alphabet.indexOf(character); ensure(digit >= 0, 'BINDING', 'Invalid wallet encoding'); number = number * 58n + BigInt(digit); }
  const encoded = [];
  while (number > 0n) { encoded.push(Number(number & 255n)); number >>= 8n; }
  for (const character of address) { if (character !== '1') break; encoded.push(0); }
  const result = Uint8Array.from(encoded.reverse());
  ensure(result.length === 32, 'BINDING', 'Wallet address must encode exactly 32 bytes');
  return result;
}

export async function verifyArchive(input, options = {}) {
  const started = performance.now();
  const checks = [], failures = [];
  let archive, body, id, genesisHash, headHash, state, eventCount = 0;
  const check = (name, condition, message) => { checks.push({ id: name, status: condition ? 'pass' : 'fail', message }); if (!condition) failures.push({ id: name, message }); };
  const result = () => ({ valid: failures.length === 0, checks, body, specimenId: id, genesisHash, headHash, state, eventCount, signatureBytes: eventCount * SIGNATURE_BYTES, durationMs: Math.round((performance.now() - started) * 1000) / 1000, failures });
  try {
    // Round-trip also prevents getters, mutation during inspection, and non-JSON prototypes.
    archive = parseArchive(canonicalize(input)); eventCount = archive.records.length;
    check('schema', true, 'Supported archive schema and bounded public fields');
  } catch (error) {
    check('schema', false, error instanceof ProtocolError ? `${error.code}: ${error.message}` : 'Invalid archive encoding');
    return result();
  }
  const genesis = archive.records[0], p0 = genesis.payload;
  id = archive.specimen_id; genesisHash = genesis.record_hash; headHash = archive.records.at(-1).record_hash; state = archive.records.at(-1).payload.state;
  if (p0.record_type !== 'GENESIS') { check('history', false, 'The first record must be GENESIS'); return result(); }
  const publicKey = p0.data.public_key;
  try {
    body = await deriveBody(p0.data.source);
    check('body', body.digest === p0.body_digest && canonicalize(body.vector) === canonicalize(p0.data.body_vector), 'Public body must reproduce from the recorded source sample');
  } catch (error) { check('body', false, `${error.code || 'BODY'}: Body source or derivation is invalid`); }
  const fingerprint = await publicKeyFingerprint(publicKey);
  const calculatedId = specimenId(publicKey, p0.data.creation_nonce);
  check('identity', calculatedId === id && p0.specimen_id === id, 'Specimen identifier must bind the algorithm, birth public key and creation nonce');
  const anchors = [['expectedSpecimenId', id], ['expectedGenesisHash', genesisHash], ['expectedPublicKey', publicKey]];
  const provided = anchors.filter(([name]) => options[name] !== undefined);
  if (provided.length) check('known_identity', provided.every(([name, actual]) => options[name] === actual), 'Archive must match the supplied known-identity anchor');
  else checks.push({ id: 'known_identity', status: 'not_checked', message: 'Self-consistent archive only; identity was not compared with a known birth record or key' });
  const badHashes = [], badSignatures = [], badHistory = [];
  for (let i = 0; i < archive.records.length; i++) {
    const record = archive.records[i], payload = record.payload, previous = archive.records[i - 1];
    let linked = payload.specimen_id === id && payload.signer_key_id === fingerprint && record.envelope.key_id === fingerprint && payload.body_schema_version === BODY_SCHEMA && payload.body_digest === body?.digest && payload.sequence === i;
    if (record.record_hash !== hash(canonicalize({ payload, envelope: record.envelope }))) badHashes.push(i);
    if (i === 0) {
      if (payload.record_type !== 'GENESIS' || payload.state !== 'ACTIVE' || payload.previous_record_hash !== null || payload.genesis_record_hash !== null || payload.created_at < payload.data.source.collected_at) linked = false;
    } else {
      const expected = previous.payload.state === 'ACTIVE' ? ['TUN', 'TUN'] : ['WAKE', 'ACTIVE'];
      if (payload.record_type !== expected[0] || payload.state !== expected[1] || payload.previous_record_hash !== previous.record_hash || payload.genesis_record_hash !== genesisHash || payload.created_at < previous.payload.created_at) linked = false;
    }
    if (!linked) badHistory.push(i);
    try {
      if (!slh.verify(hexToBytes(record.envelope.signature), encoder.encode(canonicalize(payload)), hexToBytes(publicKey), { context: encoder.encode(RECORD_CONTEXT) })) badSignatures.push(i);
    } catch { badSignatures.push(i); }
  }
  check('record_hashes', badHashes.length === 0, badHashes.length === 0 ? 'Every signed-record hash recomputes exactly' : `Signed-record content hash mismatch at record index ${badHashes.join(', ')}`);
  check('signatures', badSignatures.length === 0, badSignatures.length === 0 ? 'Every record has a valid SLH-DSA-SHA2-128s signature from the fixed birth key' : `Record signature invalid at record index ${badSignatures.join(', ')}`);
  check('history', badHistory.length === 0, badHistory.length === 0 ? 'Sequences, predecessors, genesis references, fixed body and lifecycle states link correctly' : `History gap, invalid state transition, time ordering or fixed identity/body mismatch at record index ${badHistory.join(', ')}`);
  let ownershipValid = true;
  for (const proof of archive.ownership_proofs) {
    const payload = proof.payload;
    if (payload.specimen_id !== id || payload.genesis_record_hash !== genesisHash || payload.public_key_fingerprint !== fingerprint) ownershipValid = false;
    if (!(await verifyBindingSignature(payload, proof.pq_signature, publicKey))) ownershipValid = false;
    try { if (!ed25519.verify(hexToBytes(proof.wallet_signature), encoder.encode(canonicalize(payload)), walletBytes(payload.wallet), { zip215: false })) ownershipValid = false; } catch { ownershipValid = false; }
    if (proof.registered_at && (proof.registered_at < payload.issued_at || proof.registered_at > payload.expires_at)) ownershipValid = false;
  }
  if (archive.ownership_proofs.length) check('ownership', ownershipValid, ownershipValid ? 'Wallet and post-quantum signatures link the ownership statement to this birth record; server challenge consumption needs the registry' : 'Ownership binding signature or birth-record association invalid');
  else checks.push({ id: 'ownership', status: 'not_checked', message: 'No wallet ownership proof attached' });
  for (const checkpoint of archive.checkpoints) {
    if (!archive.records.some(record => record.record_hash === checkpoint.record_hash)) check('checkpoint_attachment', false, 'Checkpoint references a record outside this archive');
    const expectedMemo = canonicalize({ record_hash: checkpoint.record_hash, schema_version: 'milono.checkpoint.v1', specimen_id: id });
    if (checkpoint.memo !== expectedMemo) check('checkpoint_attachment', false, 'Checkpoint memo does not match the signed-record reference');
  }
  checks.push({ id: 'registry', status: 'not_checked', message: 'Offline verification cannot establish the latest application-registered head' });
  checks.push({ id: 'checkpoint', status: 'not_checked', message: 'Solana confirmation requires a fresh independent RPC inspection, not an imported receipt' });
  return result();
}
export async function verifyRecord(record, archiveOrPrevious) {
  try {
    if (!archiveOrPrevious) return verifyArchive(makeArchive([record]));
    if (archiveOrPrevious.schema_version === ARCHIVE_SCHEMA) {
      const records = archiveOrPrevious.records.at(-1)?.record_hash === record.record_hash ? archiveOrPrevious.records : [...archiveOrPrevious.records, record];
      return verifyArchive(makeArchive(records, { ownership_proofs: archiveOrPrevious.ownership_proofs, checkpoints: archiveOrPrevious.checkpoints }));
    }
    if (archiveOrPrevious.payload?.record_type === 'GENESIS') return verifyArchive(makeArchive([archiveOrPrevious, record]));
    return { valid: false, checks: [{ id: 'known_identity', status: 'fail', message: 'A prior event alone is insufficient; provide the archive with its fixed genesis public key' }] };
  } catch (error) { return { valid: false, checks: [{ id: 'schema', status: 'fail', message: error instanceof ProtocolError ? error.message : 'Invalid signed record' }] }; }
}

function backupMetadataShape(backup) {
  assertJsonValue(backup);
  fields(backup, ['schema_version', 'algorithm', 'specimen_id', 'genesis_record_hash', 'public_key', 'kdf', 'cipher', 'ciphertext']);
  ensure(backup.schema_version === BACKUP_SCHEMA && backup.algorithm === ALGORITHM, 'VERSION', 'Unsupported encrypted key backup version or algorithm');
  ensure(specimenPattern.test(backup.specimen_id), 'IDENTITY', 'Invalid backup specimen identifier');
  hex(backup.genesis_record_hash, 32); hex(backup.public_key, PUBLIC_KEY_BYTES);
  fields(backup.kdf, ['name', 'hash', 'iterations', 'salt']);
  ensure(backup.kdf.name === 'PBKDF2' && backup.kdf.hash === 'SHA-256' && backup.kdf.iterations === BACKUP_ITERATIONS, 'BACKUP_PARAMETERS', 'Unsupported password derivation parameters');
  hex(backup.kdf.salt, 32);
  fields(backup.cipher, ['name', 'iv', 'tag_length']);
  ensure(backup.cipher.name === 'AES-GCM' && backup.cipher.tag_length === 128, 'BACKUP_PARAMETERS', 'Unsupported authenticated cipher parameters');
  hex(backup.cipher.iv, 12);
  ensure(typeof backup.ciphertext === 'string' && backup.ciphertext.length >= 32 && backup.ciphertext.length <= 8192 && backup.ciphertext.length % 2 === 0 && hexPattern.test(backup.ciphertext), 'LIMIT', 'Invalid encrypted payload length');
}
function passwordBytes(password) {
  ensure(typeof password === 'string' && [...password].length >= 12 && password.length <= 1024, 'PASSWORD', 'Use a backup password between 12 and 1024 characters');
  assertJsonValue(password);
  return encoder.encode(password);
}
async function backupKey(password, salt, usages) {
  const passwordData = passwordBytes(password);
  try {
    const material = await subtle().importKey('raw', passwordData, 'PBKDF2', false, ['deriveKey']);
    return await subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: BACKUP_ITERATIONS }, material, { name: 'AES-GCM', length: 256 }, false, usages);
  } finally { passwordData.fill(0); }
}
function backupAAD(backup) {
  const { ciphertext: _ciphertext, ...metadata } = backup;
  return encoder.encode(canonicalize(metadata));
}
export async function protectKey({ secretKey, publicKey, specimenId: id, genesisHash }, password) {
  ensure(specimenPattern.test(id), 'IDENTITY', 'Invalid specimen identifier'); hex(genesisHash, 32);
  await keyMatches(secretKey, publicKey);
  const backup = { schema_version: BACKUP_SCHEMA, algorithm: ALGORITHM, specimen_id: id, genesis_record_hash: genesisHash, public_key: publicKey, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: BACKUP_ITERATIONS, salt: bytesToHex(random(32)) }, cipher: { name: 'AES-GCM', iv: bytesToHex(random(12)), tag_length: 128 }, ciphertext: '' };
  const plaintext = encoder.encode(canonicalize({ secret_key: secretKey, public_key: publicKey, specimen_id: id, genesis_record_hash: genesisHash }));
  try {
    const key = await backupKey(password, hexToBytes(backup.kdf.salt), ['encrypt']);
    const ciphertext = await subtle().encrypt({ name: 'AES-GCM', iv: hexToBytes(backup.cipher.iv), tagLength: 128, additionalData: backupAAD(backup) }, key, plaintext);
    backup.ciphertext = bytesToHex(new Uint8Array(ciphertext)); backupMetadataShape(backup);
    return backup;
  } finally { plaintext.fill(0); }
}
export async function restoreKey(input, password) {
  const backup = typeof input === 'string' ? parseStrictJson(input, { maxBytes: 16384 }) : clone(input);
  ensure(encoder.encode(canonicalize(backup)).length <= 16384, 'LIMIT', 'Encrypted key backup exceeds 16 KiB');
  backupMetadataShape(backup);
  let plaintext;
  try {
    const key = await backupKey(password, hexToBytes(backup.kdf.salt), ['decrypt']);
    try { plaintext = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: hexToBytes(backup.cipher.iv), tagLength: 128, additionalData: backupAAD(backup) }, key, hexToBytes(backup.ciphertext))); }
    catch { fail('BACKUP_AUTH', 'Backup password is incorrect or the authenticated backup is damaged'); }
    const restored = parseStrictJson(decoder.decode(plaintext), { maxBytes: 4096 });
    fields(restored, ['secret_key', 'public_key', 'specimen_id', 'genesis_record_hash']);
    ensure(restored.public_key === backup.public_key && restored.specimen_id === backup.specimen_id && restored.genesis_record_hash === backup.genesis_record_hash, 'KEY_MISMATCH', 'Encrypted recovery identity does not match authenticated backup metadata');
    await keyMatches(restored.secret_key, backup.public_key);
    return { secretKey: restored.secret_key, publicKey: restored.public_key, specimenId: restored.specimen_id, genesisHash: restored.genesis_record_hash };
  } finally { plaintext?.fill(0); }
}
