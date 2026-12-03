import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  ALGORITHM, BODY_INFO, BODY_SALT, RECORD_CONTEXT, BINDING_CONTEXT, BACKUP_ITERATIONS,
  MAX_ARCHIVE_BYTES, MAX_RECORDS, canonicalize, parseArchive, deriveBody, sha256Hex,
  generateKeyPair, createGenesis, createEvent, makeArchive, verifyArchive, verifyRecord,
  publicKeyFingerprint, signBinding, verifyBindingSignature, protectKey, restoreKey,
  hexToBytes, bytesToHex
} from '../lib/protocol.mjs';
import { parseStrictJson } from '../lib/strict-json.mjs';

const text = new TextEncoder();
const copy = value => JSON.parse(JSON.stringify(value));
const nativeHash = value => createHash('sha256').update(value).digest('hex');
const hexBytes = value => Buffer.from(value, 'hex');
const nist = JSON.parse(readFileSync(new URL('./vectors/slh-dsa-sha2-128s-nist.json', import.meta.url), 'utf8'));
const bodyFixture = JSON.parse(readFileSync(new URL('./vectors/milono-body-v1.json', import.meta.url), 'utf8'));
const source = bodyFixture.source;
let keys, genesis, tun, wake, archive;
before(async () => {
  keys = await generateKeyPair();
  genesis = await createGenesis({ source, publicKey: keys.publicKey, nonce: 'ab'.repeat(32), createdAt: '2026-12-04T00:01:00.000Z' }, keys.secretKey);
  tun = await createEvent({ archive: makeArchive([genesis]), type: 'TUN', createdAt: '2026-12-04T00:02:00.000Z' }, keys.secretKey);
  wake = await createEvent({ archive: makeArchive([genesis, tun]), type: 'WAKE', createdAt: '2026-12-04T00:03:00.000Z' }, keys.secretKey);
  archive = makeArchive([genesis, tun, wake]);
});

test('NIST ACVP FIPS205 keyGen known-answer vectors match the fixed implementation', () => {
  for (const vector of nist.keyGen) {
    const seeds = hexBytes(vector.skSeed + vector.skPrf + vector.pkSeed);
    const generated = slh.keygen(seeds);
    assert.equal(bytesToHex(generated.publicKey), vector.pk.toLowerCase());
    assert.equal(bytesToHex(generated.secretKey), vector.sk.toLowerCase());
    generated.secretKey.fill(0);
  }
});

test('NIST external pure-SLH sigVer positive and negative KATs pass in the fixed implementation', () => {
  for (const vector of nist.sigVer) {
    const publicKey = vector.pk.toLowerCase(), signature = vector.signature.toLowerCase();
    const message = hexBytes(vector.message), context = hexBytes(vector.context);
    assert.equal(slh.verify(hexBytes(signature), message, hexBytes(publicKey), { context }), vector.testPassed);
  }
});

test('restricted RFC8785 uses correct UTF-16 property sorting and rejects ambiguous input', () => {
  const value = { '\u20ac': 'Euro Sign', '\r': 'Carriage Return', '\ufb33': 'Hebrew Letter Dalet With Dagesh', '1': 'One', '\ud83d\ude00': 'Emoji: Grinning Face', '\u0080': 'Control', '\u00f6': 'Latin Small Letter O With Diaeresis' };
  assert.deepEqual(Object.keys(JSON.parse(canonicalize(value))), ['1', '\r', '\u0080', '\u00f6', '\u20ac', '\ud83d\ude00', '\ufb33']);
  // Parse the string itself to check canonical order, because JS enumeration reorders integer-like keys.
  assert.equal(canonicalize(value).indexOf('Carriage Return') < canonicalize(value).indexOf('"One"'), true);
  for (const malformed of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"n":9007199254740993}', '{"n":1.0}', '{"n":1e0}', '{"n":-0}', '{"s":"\\ud800"}', '{"__proto__":{}}', '[1,]', '{"a":1} false']) {
    assert.throws(() => parseStrictJson(malformed));
  }
  for (const value of [NaN, Infinity, -0, 1.1, undefined, new Date(), { x: undefined }]) assert.throws(() => canonicalize(value));
  assert.throws(() => canonicalize(Object.defineProperty({}, 'x', { get() { throw new Error('Getter must not execute'); }, enumerable: true })), /Accessors/);
});

test('32 public bytes derive the same 256-byte body in native HKDF and after an import', async () => {
  const body = await deriveBody(source);
  assert.deepEqual(body, bodyFixture.body);
  const native = new Uint8Array(hkdfSync('sha256', hexBytes(source.sample_bytes), text.encode(BODY_SALT), text.encode(BODY_INFO), 256));
  assert.deepEqual(body.vector, [...native]);
  assert.equal(body.digest, nativeHash(Buffer.concat([Buffer.from('milono/body-digest/v1\0'), Buffer.from(native)])));
  assert.deepEqual((await verifyArchive(parseArchive(canonicalize(archive)))).body, body);
  assert.equal(body.nodes.length, 32);
  await assert.rejects(deriveBody({ ...source, sample_digest: '00'.repeat(32) }), /digest/);
});

test('versioned specimen identity vector binds its public key and creation nonce', async () => {
  const signed = await createGenesis({ source, publicKey: bodyFixture.identity.public_key, nonce: bodyFixture.identity.creation_nonce, createdAt: '2026-12-04T00:01:00.000Z' }, nist.keyGen[0].sk.toLowerCase());
  assert.equal(signed.payload.specimen_id, bodyFixture.identity.specimen_id);
  assert.equal((await verifyArchive(makeArchive([signed]), { expectedSpecimenId: bodyFixture.identity.specimen_id })).valid, true);
});

test('a signed GENESIS→TUN→WAKE archive preserves a fixed identity and separated signature contexts', async () => {
  const result = await verifyArchive(archive, { expectedSpecimenId: archive.specimen_id, expectedGenesisHash: genesis.record_hash, expectedPublicKey: keys.publicKey });
  assert.equal(result.valid, true);
  assert.equal(result.state, 'ACTIVE');
  assert.equal(result.eventCount, 3);
  assert.equal(result.signatureBytes, 3 * 7856);
  assert.equal(result.checks.find(check => check.id === 'known_identity').status, 'pass');
  for (const record of archive.records) {
    assert.equal(slh.verify(hexBytes(record.envelope.signature), text.encode(canonicalize(record.payload)), hexBytes(keys.publicKey), { context: text.encode(RECORD_CONTEXT) }), true);
    assert.equal(slh.verify(hexBytes(record.envelope.signature), text.encode(canonicalize(record.payload)), hexBytes(keys.publicKey), { context: text.encode(BINDING_CONTEXT) }), false);
  }
  assert.equal((await verifyRecord(wake, makeArchive([genesis, tun]))).valid, true);
  assert.equal((await verifyRecord(wake, tun)).valid, false);
  await assert.rejects(createEvent({ archive, type: 'WAKE' }, keys.secretKey), /Illegal lifecycle/);
});

test('signed-field tampering and corrupted signatures fail without altering the valid source archive', async () => {
  const original = canonicalize(archive);
  const changed = copy(archive); changed.records[1].payload.created_at = '2026-12-04T00:02:01.000Z';
  const tampered = await verifyArchive(changed);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.checks.find(check => check.id === 'signatures').status, 'fail');
  assert.match(tampered.checks.find(check => check.id === 'signatures').message, /index 1/);
  assert.equal(tampered.checks.find(check => check.id === 'record_hashes').status, 'fail');
  const corrupted = copy(archive);
  const signature = corrupted.records[1].envelope.signature;
  corrupted.records[1].envelope.signature = (signature[0] === '0' ? '1' : '0') + signature.slice(1);
  assert.equal((await verifyArchive(corrupted)).valid, false);
  assert.equal(canonicalize(archive), original);
});

test('removing an interior record is a history gap even though retained signatures are genuine', async () => {
  const missing = makeArchive([genesis, wake]);
  const result = await verifyArchive(missing);
  assert.equal(result.valid, false);
  assert.equal(result.checks.find(check => check.id === 'history').status, 'fail');
  assert.equal(result.checks.find(check => check.id === 'signatures').status, 'pass');
});

test('unknown self-consistent archives are not asserted to be the known original specimen', async () => {
  const unknown = await verifyArchive(archive);
  assert.equal(unknown.valid, true);
  assert.equal(unknown.checks.find(check => check.id === 'known_identity').status, 'not_checked');
  const another = await createGenesis({ source, publicKey: nist.keyGen[1].pk.toLowerCase(), nonce: 'cd'.repeat(32), createdAt: '2026-12-04T00:01:00.000Z' }, nist.keyGen[1].sk.toLowerCase());
  const substituted = makeArchive([another]);
  assert.equal((await verifyArchive(substituted)).valid, true);
  const compared = await verifyArchive(substituted, { expectedSpecimenId: archive.specimen_id, expectedGenesisHash: genesis.record_hash, expectedPublicKey: keys.publicKey });
  assert.equal(compared.valid, false);
  assert.equal(compared.checks.find(check => check.id === 'known_identity').status, 'fail');
  const swapped = copy(archive); swapped.records[0].payload.data.public_key = '00'.repeat(32);
  assert.equal((await verifyArchive(swapped)).valid, false);
});

test('public import enforces exact schema, duplicate-key, 10MiB, 512-record and secret boundaries', async () => {
  const encoded = canonicalize(archive);
  assert.throws(() => parseArchive(encoded.replace('{', '{"schema_version":"milono.archive.v1",')), /Duplicate/);
  assert.throws(() => parseArchive(' '.repeat(MAX_ARCHIVE_BYTES + 1)), /byte limit/);
  const excessive = copy(archive); excessive.records = Array(MAX_RECORDS + 1).fill(genesis);
  assert.equal((await verifyArchive(excessive)).valid, false);
  const unsupported = copy(archive); unsupported.schema_version = 'milono.archive.v999';
  assert.equal((await verifyArchive(unsupported)).valid, false);
  const extra = copy(archive); extra.records[1].payload.data.unexpected = 'field';
  assert.equal((await verifyArchive(extra)).valid, false);
  const leak = copy(archive); leak.secret_key = keys.secretKey;
  assert.equal((await verifyArchive(leak)).valid, false);
  assert.equal(encoded.includes(keys.secretKey), false);
  assert.equal(/"(?:secret_key|private_key|password|passphrase|mnemonic)"/.test(encoded), false);
  const nested = copy(archive); nested.records[0].payload.data.source.provider_receipt = { password: String('not-for-public-export') };
  assert.equal((await verifyArchive(nested)).valid, false);
});

test('encrypted backup restores the true fixed key; password, metadata and seed tampering reject safely', async () => {
  const password = ['test-only', 'long', 'passphrase', '2026'].join(' ');
  const parameters = { ...keys, specimenId: archive.specimen_id, genesisHash: genesis.record_hash };
  const backup = await protectKey(parameters, password);
  assert.equal(backup.kdf.iterations, BACKUP_ITERATIONS);
  assert.equal(JSON.stringify(backup).includes(keys.secretKey), false);
  assert.equal(JSON.stringify(backup).includes(password), false);
  const restored = await restoreKey(canonicalize(backup), password);
  assert.deepEqual(restored, parameters);
  await assert.rejects(restoreKey(canonicalize(backup).replace('{', '{"schema_version":"milono.key-backup.v1",'), password), /Duplicate/);
  await assert.rejects(restoreKey(backup, 'wrong password with sufficient length'), /incorrect or.*damaged/);
  const modified = copy(backup); modified.public_key = '00'.repeat(32);
  await assert.rejects(restoreKey(modified, password), /incorrect or.*damaged/);
  const downgrade = copy(backup); downgrade.kdf.iterations = 1;
  await assert.rejects(restoreKey(downgrade, password), /parameters/);
  const badSeed = (keys.secretKey[0] === '0' ? '1' : '0') + keys.secretKey.slice(1);
  await assert.rejects(protectKey({ ...parameters, secretKey: badSeed }, password), /does not match/);
  assert.equal((await verifyArchive(archive)).valid, true);
});

function base58(raw) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let number = BigInt('0x' + bytesToHex(raw)), output = '';
  while (number) { output = alphabet[Number(number % 58n)] + output; number /= 58n; }
  for (const value of raw) { if (value !== 0) break; output = '1' + output; }
  return output;
}
test('wallet and SLH signatures bind the exact canonical ownership payload; historical expiry stays valid', async () => {
  const walletSeed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const payload = { domain: 'milono.xyz', purpose: BINDING_CONTEXT, network: 'solana:devnet', wallet: base58(ed25519.getPublicKey(walletSeed)), specimen_id: archive.specimen_id, genesis_record_hash: genesis.record_hash, public_key_fingerprint: await publicKeyFingerprint(keys.publicKey), nonce: 'ef'.repeat(32), issued_at: '2026-12-04T00:01:00.000Z', expires_at: '2026-12-04T00:06:00.000Z' };
  const pq_signature = await signBinding(payload, keys.secretKey);
  const wallet_signature = bytesToHex(ed25519.sign(text.encode(canonicalize(payload)), walletSeed));
  assert.equal(await verifyBindingSignature(payload, pq_signature, keys.publicKey), true);
  const proof = { payload, pq_signature, wallet_signature, registered_at: '2026-12-04T00:02:00.000Z' };
  const attached = makeArchive(archive.records, { ownership_proofs: [proof] });
  const result = await verifyArchive(attached);
  assert.equal(result.valid, true);
  assert.equal(result.checks.find(check => check.id === 'ownership').status, 'pass');
  const replaced = copy(attached); replaced.ownership_proofs[0].payload.genesis_record_hash = '00'.repeat(32);
  assert.equal((await verifyArchive(replaced)).valid, false);
  const wrongWallet = copy(attached); wrongWallet.ownership_proofs[0].wallet_signature = '00'.repeat(64);
  assert.equal((await verifyArchive(wrongWallet)).valid, false);
});

test('record signatures, latest registry status and live Solana confirmations remain distinct checks', async () => {
  const result = await verifyArchive(archive);
  assert.equal(result.checks.find(check => check.id === 'signatures').status, 'pass');
  assert.equal(result.checks.find(check => check.id === 'registry').status, 'not_checked');
  assert.equal(result.checks.find(check => check.id === 'checkpoint').status, 'not_checked');
});
