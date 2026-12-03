// Required independent-implementation acceptance gate. This suite must run on
// Node 24/OpenSSL 3.5 with native SLH-DSA support; unsupported runtimes fail,
// never skip or report the noble path as an independent verification result.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js';
import {
  RECORD_CONTEXT, BINDING_CONTEXT, canonicalize, generateKeyPair, createGenesis,
  createEvent, makeArchive, publicKeyFingerprint, signBinding, parseArchive, verifyArchive,
} from '../lib/protocol.mjs';

const encode = value => Buffer.from(value, 'utf8');
const raw = value => Buffer.from(value, 'hex');
const nist = JSON.parse(readFileSync(new URL('./vectors/slh-dsa-sha2-128s-nist.json', import.meta.url), 'utf8'));
const { source } = JSON.parse(readFileSync(new URL('./vectors/milono-body-v1.json', import.meta.url), 'utf8'));
function publicKey(value) {
  return createPublicKey({ key: Buffer.concat([raw('3030300b0609608648016503040314032100'), raw(value)]), type: 'spki', format: 'der' });
}
function independentVerify(key, signature, message, context) {
  return verify(null, message, { key: publicKey(key), context }, raw(signature));
}
let keys, genesis, tun, wake;
before(async () => {
  assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Independent SLH-DSA acceptance requires Node 24 with OpenSSL 3.5');
  const probe = generateKeyPairSync('slh-dsa-sha2-128s');
  assert.equal(probe.publicKey.asymmetricKeyType, 'slh-dsa-sha2-128s');
  keys = await generateKeyPair();
  genesis = await createGenesis({ source, publicKey: keys.publicKey, nonce: 'fa'.repeat(32), createdAt: '2026-12-04T00:01:00.000Z' }, keys.secretKey);
  tun = await createEvent({ archive: makeArchive([genesis]), type: 'TUN', createdAt: '2026-12-04T00:02:00.000Z' }, keys.secretKey);
  wake = await createEvent({ archive: makeArchive([genesis, tun]), type: 'WAKE', createdAt: '2026-12-04T00:03:00.000Z' }, keys.secretKey);
});

test('independent OpenSSL verifies official NIST positive and negative pure-SLH KATs', () => {
  for (const vector of nist.sigVer) {
    assert.equal(independentVerify(vector.pk.toLowerCase(), vector.signature.toLowerCase(), raw(vector.message), raw(vector.context)), vector.testPassed);
  }
});

test('independent OpenSSL verifies the exact canonical GENESIS, TUN and WAKE bytes and rejects wrong context', () => {
  for (const record of [genesis, tun, wake]) {
    const message = encode(canonicalize(record.payload));
    assert.equal(independentVerify(keys.publicKey, record.envelope.signature, message, encode(RECORD_CONTEXT)), true);
    assert.equal(independentVerify(keys.publicKey, record.envelope.signature, message, encode(BINDING_CONTEXT)), false);
    const changed = Buffer.from(message); changed[changed.length - 2] ^= 1;
    assert.equal(independentVerify(keys.publicKey, record.envelope.signature, changed, encode(RECORD_CONTEXT)), false);
  }
});

test('independent OpenSSL verifies the specimen ownership signature over the wallet canonical message', async () => {
  const payload = {
    domain: 'milono.xyz', purpose: BINDING_CONTEXT, network: 'solana:devnet', wallet: '11111111111111111111111111111111',
    specimen_id: genesis.payload.specimen_id, genesis_record_hash: genesis.record_hash,
    public_key_fingerprint: await publicKeyFingerprint(keys.publicKey), nonce: 'ef'.repeat(32),
    issued_at: '2026-12-04T00:01:00.000Z', expires_at: '2026-12-04T00:06:00.000Z',
  };
  const signature = await signBinding(payload, keys.secretKey);
  assert.equal(independentVerify(keys.publicKey, signature, encode(canonicalize(payload)), encode(BINDING_CONTEXT)), true);
});

test('the noble verifier accepts a fresh signature produced by native OpenSSL with the standard context', () => {
  const pair = generateKeyPairSync('slh-dsa-sha2-128s');
  const exported = pair.publicKey.export({ type: 'spki', format: 'der' });
  const publicBytes = exported.subarray(-32);
  const message = encode('MILONO independent SLH-DSA interoperability acceptance');
  const context = encode(RECORD_CONTEXT);
  const signature = sign(null, message, { key: pair.privateKey, context });
  assert.equal(slh.verify(signature, message, publicBytes, { context }), true);
  assert.equal(slh.verify(signature, message, publicBytes, { context: encode(BINDING_CONTEXT) }), false);
});

test('independent OpenSSL verifies every original signed payload in all three downloadable reference archives', async () => {
  const index = JSON.parse(readFileSync(new URL('../dist/references/index.json', import.meta.url), 'utf8'));
  assert.deepEqual(index.map(entry => entry.file).sort(), ['reference-a.json', 'reference-b.json', 'reference-c.json']);
  let recordsVerified = 0;
  for (const entry of index) {
    const archive = parseArchive(readFileSync(new URL('../dist/references/' + entry.file, import.meta.url), 'utf8'));
    const result = await verifyArchive(archive, { expectedSpecimenId: entry.id, expectedGenesisHash: entry.genesis_hash });
    assert.equal(result.valid, true, `${entry.file} must reproduce its body, identity, hashes and complete signed history`);
    const birthKey = archive.records[0].payload.data.public_key;
    for (const record of archive.records) {
      assert.equal(independentVerify(birthKey, record.envelope.signature, encode(canonicalize(record.payload)), encode(RECORD_CONTEXT)), true, `${entry.file} record ${record.payload.sequence} must verify in the independent OpenSSL implementation`);
      recordsVerified++;
    }
  }
  assert.ok(recordsVerified >= 3, 'The actual downloadable files must contain independently verified signed records');
});
