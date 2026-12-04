# QUNORIN Quantum Life Archive protocol v1

The public brand is QUNORIN. The v1 names and exact HKDF salt below retain their original bytes for signed-archive and key-backup compatibility; they are protocol values, not display branding.

This file specifies the portable implementation in `lib/protocol.mjs` and its bounded parser in `lib/strict-json.mjs`. It describes implemented record checks, not a claim that a QRNG service, application registry, wallet, or Solana transaction has been contacted successfully.

## Fixed implementations and algorithms

- Signature: **SLH-DSA-SHA2-128s**, using the public pure-SLH-DSA interface in `@noble/post-quantum` **0.7.1**. A public key is 32 bytes, an expanded secret key 64 bytes, and a signature 7,856 bytes.
- Hashing and HKDF: `@noble/hashes` **2.4.0**, SHA-256 and HKDF-SHA-256.
- Canonicalization: `canonicalize` **2.1.0**, an RFC 8785 JSON Canonicalization Scheme implementation, preceded by the strict limitations below.
- Wallet statement verification: Ed25519 from `@noble/curves` **2.4.0**, with `zip215: false` and a strictly decoded 32-byte Solana address.
- Secret backup: WebCrypto PBKDF2-HMAC-SHA-256 and AES-256-GCM.

The signature implementation is a maintained JavaScript implementation of the FIPS 205 algorithm; this application is not a FIPS-validated cryptographic module. The upstream library's documentation does not claim independent audit or formal constant-time JavaScript execution. Execute signing in the dedicated Worker. Actual mobile signing latency must be measured on the relevant device; record it rather than promise a fixed duration.

## JSON and import boundaries

Canonicalization uses the library's UTF-16 property ordering and ECMAScript JSON string serialization. The supported JSON subset contains plain objects, dense arrays, well-formed Unicode strings, booleans, null, and safe integers. There is no Unicode normalization. Lone surrogate code units, floating-point numbers, negative zero, non-finite values, unsafe integers, custom prototypes, accessors, hidden or symbol properties, sparse arrays, and cyclic values are rejected.

For imported JSON text, the parser additionally rejects duplicate **decoded** property names, including `"a"` and `"\u0061"`, trailing data, unsafe object names, and non-integer numerical spellings such as `1.0`, `1e0`, and `-0`. Thus two different interpretations of a duplicate-key document cannot silently be signed or accepted. Integer-only input is a documented restriction of RFC 8785, not a claim to accept every RFC 8785 number.

Limits before cryptographic processing:

| Input | Limit |
| --- | --- |
| Public archive, UTF-8 encoded | 10 MiB |
| Signed records | 1–512 |
| Nesting | 24 |
| JSON values | 200,000 |
| Any string | 20,000 UTF-8 bytes |
| Ownership proofs | 8 |
| Checkpoint attachments | 512 |
| Source receipt | object or null, at most 4 KiB |
| Encrypted key backup | 16 KiB |

Every archive, payload, envelope, snapshot, source, ownership proof, and checkpoint has a field whitelist. Unknown fields are rejected. Public imports also reject explicitly named secret material fields. Public archive constructors accept only signed records and public attachments; signing keys and passwords are never parameters to public-export construction.

## Public source and deterministic body

Source fields are exactly:

```text
provider_name, endpoint_id, collected_at, sample_bytes,
sample_digest, collection_id, provider_receipt
```

`sample_bytes` encodes exactly 32 bytes as 64 lowercase hexadecimal characters. `sample_digest` is SHA-256 of those **raw 32 bytes**. `collected_at` is application acquisition time in the UTC ISO format `YYYY-MM-DDTHH:mm:ss.sssZ`. A source's hardware origin is a separate evidence question; its self-reported name or a valid specimen signature cannot prove a quantum physical process. The configured LfD source has no signed device receipt, so its `provider_receipt` is `null`.

Body Schema v1 is fixed as:

```text
schema_version = "milono.body.v1"
IKM  = raw 32-byte public source sample
salt = UTF8("MILONO Quantum Life Archive / Body Schema v1")
info = UTF8("milono/body/v1")
vector = HKDF-SHA-256(IKM, salt, info, 256 bytes)
body_digest = SHA256(UTF8("milono/body-digest/v1\0") || vector)
```

The `\0` above is one zero byte. It is not two literal characters. Expanding 32 public bytes into 256 public bytes does not add independent entropy. The vector maps one-to-one onto the 256 fingerprint cells.

The optional deterministic node representation consists of 32 nodes. Node `i` uses vector bytes starting at `8*i`:

- `x = 100 + round(v[8*i] * 800 / 255)` and similarly `y` from the next byte. Coordinates use a 1,000-unit square.
- `radius = 3 + (v[8*i+2] mod 6)`; `phase = v[8*i+3]` on a 0–255 phase scale.
- `parent = 0` for node 0, otherwise `v[8*i+4] mod i`.

The remaining vector bytes continue to provide inspectable fingerprint data. Animation posture may vary while this public birth vector stays fixed.

## Fixed specimen identity

Each specimen independently generates a secret/public key pair with the standard library's CSPRNG. The public source sample never generates the secret key. `creation_nonce` is a separate 32-byte secure random nonce.

```text
public_key_fingerprint = SHA256(raw 32-byte public key)
signer_key_id = public_key_fingerprint
specimen_id = "milono:" + SHA256(UTF8(JCS({
  domain: "milono/specimen/v1",
  algorithm: "SLH-DSA-SHA2-128s",
  public_key: lowercase_hex_public_key,
  creation_nonce: lowercase_hex_nonce
})))
```

All displayed SHA-256 values use 64 lowercase hexadecimal characters. Public-body equality does not establish specimen identity. The fixed public key, birth nonce and signed genesis record establish the archive's self-consistent identity; an expected birth record, public key, or application registration is needed to associate an unknown archive with an already-known specimen.

## Signed record format and domains

A signed record is `{payload,envelope,record_hash}`. The payload has exactly:

```text
schema_version: "milono.record.v1"
record_type: "GENESIS" | "TUN" | "WAKE"
specimen_id
sequence
previous_record_hash
genesis_record_hash
created_at
state: "ACTIVE" | "TUN"
body_schema_version: "milono.body.v1"
body_digest
snapshot: {integrity:"intact", pose:state, revision:1}
signer_key_id
data
```

GENESIS is sequence 0, state ACTIVE, with both predecessor and genesis-reference fields `null`. Its `data` is `{source,public_key,creation_nonce,algorithm,body_vector}`. Genesis time cannot precede the recorded source collection time. Its body vector and digest must reproduce from the source.

TUN and WAKE refer to the exact signed genesis hash and the immediately preceding signed record hash. Sequence numbers increment by one, times do not move backwards, and lifecycle transitions strictly alternate ACTIVE → TUN → ACTIVE. Their `data` is `{reason:"user_requested"}`. Every event keeps the genesis public key, key fingerprint, body schema and body digest.

The envelope is:

```text
{algorithm:"SLH-DSA-SHA2-128s", key_id, encoding:"hex", signature}
```

Record signatures use standard **pure SLH-DSA**, over `UTF8(JCS(payload))`, with the FIPS 205 `context` parameter set to `UTF8("milono/record/v1")`. The library performs the standard message formatting; this code does not invent a prehash variant or pass a SHA-256 digest to the pure-signature interface. Per-signature entropy remains the standard library default. Newly produced signatures are immediately verified.

```text
record_hash = SHA256(UTF8(JCS({payload,envelope})))
```

`record_hash` never hashes itself. Ownership proofs and checkpoint receipts are separate attachments and do not change signed payloads or signed-record hashes.

## Public archive and verification scope

```text
{
  schema_version:"milono.archive.v1",
  specimen_id,
  records:[signedRecord, ...],
  ownership_proofs:[],
  checkpoints:[]
}
```

`parseArchive(text)` parses and checks bounds/schema. It does **not** certify signatures. `verifyArchive(archive, options)` performs body reproduction, fixed identity derivation, every record hash, every record signature, fixed-key history/state/time linkage, and available wallet dual signatures. It returns `valid` with individually named `pass`, `fail`, or `not_checked` checks.

`expectedSpecimenId`, `expectedGenesisHash` and `expectedPublicKey` are optional **known identity anchors**. Every supplied anchor must match. With no anchor, `known_identity` is `not_checked` even for a structurally and cryptographically valid archive. Replacing an entire birth/key/history with another self-consistent archive cannot pass the old specimen's anchors.

Offline verification never promotes either the application-registered current head or imported Solana receipts to confirmed facts. `registry` and `checkpoint` remain `not_checked` until the integration layer performs the corresponding live service checks. A historical archive can have valid linked signatures while no longer being the latest registered archive. A valid signature chain alone does not prevent its signing key from creating branches; the application's atomic compare-and-swap registry handles that separate property.

`verifyRecord(record, archive)` accepts an archive containing genesis, or genesis itself for its direct successor. A non-genesis predecessor alone is insufficient to establish the fixed birth public key and is rejected.

## Wallet binding and checkpoint attachments

The wallet binding payload is exactly:

```text
domain, purpose:"milono/ownership/v1", network:"solana:devnet",
wallet, specimen_id, genesis_record_hash, public_key_fingerprint,
nonce, issued_at, expires_at
```

The wallet signs `UTF8(JCS(payload))` using Ed25519. The specimen signs the **same canonical bytes** using pure SLH-DSA with context `UTF8("milono/ownership/v1")`. An ownership proof is `{payload,wallet_signature,pq_signature,registered_at?}`. The server adds `registered_at` after its one-time challenge check. Challenge lifetimes must be positive and at most 15 minutes. Historical proof checks compare the stored registration time with issue/expiry time, not the current clock. Offline dual-signature verification does not prove a server consumed a challenge exactly once.

A checkpoint attachment has exactly `{network,signature,record_hash,specimen_id,wallet,memo,slot,block_time,confirmed_at,confirmation_status}`. Network is `solana:devnet`; block time is UTC ISO or null. Its memo is the canonical JSON encoding of `{record_hash,schema_version:"milono.checkpoint.v1",specimen_id}`. Offline parsing checks field sizes, reference membership and memo consistency; it cannot establish live chain confirmation.

## Encrypted signing-key backup

The backup format is a separate `milono.key-backup.v1` file, never a public-archive attachment. Authenticated metadata contains the algorithm, specimen identifier, genesis hash, public key, KDF and cipher parameters. The encrypted plaintext contains only `{secret_key,public_key,specimen_id,genesis_record_hash}`.

Parameters are fixed, not importer-controlled cost knobs:

- PBKDF2-HMAC-SHA-256, **600,000 iterations**, fresh **32-byte salt**, 256-bit derived AES key.
- AES-256-GCM, fresh **12-byte IV**, **128-bit authentication tag**.
- AES additional authenticated data is `UTF8(JCS(all backup metadata except ciphertext))`. Thus public identity and KDF/cipher metadata cannot be silently edited.
- Ciphertext is lowercase hexadecimal; the WebCrypto output includes its authentication tag.
- Passwords use their exact UTF-8 bytes, without normalization. Require at least 12 Unicode characters and at most 1,024 UTF-16 code units; encourage a long unique passphrase. Passwords and unlocked key material remain client/Worker-controlled values, not URLs, logs, registry requests, public state or terminal history.

Restoration first rejects unsupported schema, excessive input and unsupported KDF parameters, then authenticates/decrypts. It checks encrypted identity metadata and **recomputes the SLH-DSA public root from the 48-byte seed prefix**, comparing both the regenerated expanded secret key and public key. Merely extracting the embedded public bytes would fail to detect damaged secret seeds, so it is not used as the recovery check.

The integration layer must additionally compare recovered identifiers with the selected verified genesis archive and synchronize the registered head before enabling a new event. Wallet login and possession of a public archive do not restore the secret signing key. Mutable byte arrays are wiped where practical; JavaScript strings and runtime copies cannot provide a guarantee of complete memory erasure.

## Reproducible verification

`npm run test:unit` runs the portable protocol, client, registry and wallet suites, including all noble NIST known-answer checks. The existing Node 22 CI can run this suite without pretending to have a native SLH-DSA implementation.

`npm run test:interop` separately runs `tests/quantum-interop.mjs` and **requires Node 24 with OpenSSL 3.5 SLH-DSA support**. Unsupported runtimes fail this command rather than silently skip it. The full `npm run test:acceptance` combines unit tests, independent interoperability and browser tests. Ordinary `npm test` / `npm run test:ci` runs portable unit and browser checks and does not constitute independent SLH-DSA interoperability acceptance.

- `tests/vectors/slh-dsa-sha2-128s-nist.json` contains two NIST ACVP FIPS205 key-generation KATs plus positive and negative external pure-SLH signature-verification vectors. Provenance includes the official URLs and SHA-256 digests of every retrieved original JSON file. These are public standard test keys, never user keys.
- The NIST vectors pass both noble and **independent Node/OpenSSL** verification, including non-empty standard contexts. Actual signed application records and ownership statements are also checked through native OpenSSL in the dedicated interoperability suite. A fresh native OpenSSL signature is checked in the opposite direction with noble.
- The interoperability suite also reads the three actual downloadable `dist/references/reference-*.json` public archives, verifies their manifest identity anchors and body/history, and independently verifies each original record's canonical payload and standard context with OpenSSL. It does not rely only on newly manufactured test records.
- Native HKDF independently reproduces the application body derivation. Tests cover canonical sorting, unsafe/ambiguous JSON, strict bounds, tampering, history gaps, fixed-key substitution, unknown identity anchors, secret-field rejection, encrypted backup recovery, wrong passwords, metadata damage and secret-seed mismatch.
- `tests/vectors/milono-body-v1.json` fixes a 32-byte public sample, the complete 256-byte result, mapped nodes, body digest, and specimen-identifier example for cross-environment reproduction. It is explicitly labeled test data, not a live QRNG sample.

## Primary references

- [NIST FIPS 205](https://csrc.nist.gov/pubs/fips/205/final)
- [NIST ACVP-Server FIPS205 vectors](https://github.com/usnistgov/ACVP-Server/tree/master/gen-val/json-files)
- [noble-post-quantum 0.7.1](https://github.com/paulmillr/noble-post-quantum/tree/0.7.1)
- [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html)
- [RFC 5869: HKDF](https://www.rfc-editor.org/rfc/rfc5869.html)
- [Node crypto: SLH-DSA key types and verification contexts](https://nodejs.org/docs/latest-v24.x/api/crypto.html)
- [Web Cryptography API](https://www.w3.org/TR/WebCryptoAPI/)
