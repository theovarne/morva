# QUNORIN Quantum Life Archive protocol

This is an overview of the implemented v1 archive protocol. Exact field sets, byte encodings, derivation formulas, backup parameters and test-vector provenance are specified in [Quantum protocol v1](docs/quantum-protocol.md) and implemented in `lib/protocol.mjs`. Earlier proposed Ed25519/private-body simulation documents remain in Git history.

## Fixed profile

| Property | v1 value |
| --- | --- |
| Archive / record / body schemas | `milono.archive.v1` / `milono.record.v1` / `milono.body.v1` |
| Specimen signature | SLH-DSA-SHA2-128s; 32-byte public key, 7,856-byte signature |
| Wallet signature | Ed25519, for the independent Solana ownership statement |
| Public sample | Exactly 32 bytes, lowercase hex plus raw-sample SHA-256 |
| Public body | HKDF-SHA-256 to 256 bytes with fixed public salt/info |
| Serialization | RFC 8785 JCS restricted to safe integers and other explicitly supported JSON types |
| Record digest | SHA-256 of canonical `{payload,envelope}` |
| Lifecycle | GENESIS→ACTIVE; TUN: ACTIVE→TUN; WAKE: TUN→ACTIVE |
| Network | `solana:devnet` only |
| Import limit | 10 MiB, up to 512 signed records |

The library implements the standard algorithm; QUNORIN is not a FIPS-validated cryptographic module. SLH-DSA record signing uses the standard pure-signature interface and context `milono/record/v1`, not a privately invented prehash variant.

## Birth and stable identity

1. The backend retrieves and persists a real source object. Source metadata records actual application acquisition time, raw bytes, their digest and a QUNORIN collection ID. A supplier receipt is included only if one exists.
2. Public HKDF derivation reproduces the body vector and its digest. Expanding the public sample does not create additional independent entropy.
3. An independent securely random specimen key pair and 32-byte creation nonce establish `specimen_id`. Public source bytes, wallet addresses and wallet signatures do not derive the secret key.
4. GENESIS signs the source, public body, fixed public key, creation nonce, identity and initial ACTIVE snapshot. Sequence is 0; predecessor and genesis-reference fields are null.
5. A separate wallet/specimen dual proof binds the already-signed genesis hash and key fingerprint to an address and a server challenge. Both signatures cover the same canonical binding payload.
6. The server verifies the public archive, saved source match, both signatures, domain/purpose/devnet/address/identity/nonce/time binding, then atomically consumes source/challenge and registers birth.

Reference Specimens may have valid real-source signed records without wallet ownership or application registration. Their read-only status must be explicit.

## Signed history

Each signed record is `{payload,envelope,record_hash}`. The payload contains schema/type/identity/sequence, predecessor and genesis references, UTC creation time, resulting stable state, fixed body schema/digest, snapshot, signer key ID and event-specific data. The envelope contains the fixed algorithm, key reference, encoding and signature. The record hash excludes its own field.

Non-genesis records reference the exact signed genesis and immediate predecessor. Sequence increments by one, time does not move backwards, body/public key remain fixed, and ACTIVE/TUN transitions alternate. A new event is accepted only if `expected_head_hash`, predecessor and sequence match the application's registered head. No ordinary wallet login or imported replacement key can change the birth signing key.

Clients save fixed signed bytes and an idempotency identifier before submitting. Same key/same request returns the original receipt; same key/different request fails. Unknown outcomes use receipt lookup or retry of those original bytes before another event is allowed. A stale archive can be viewed historically but does not replace the registered head or initiate an implicit branch merge.

## Public verification and tampering

The verifier rejects duplicate decoded property names, unsupported fields/versions/types, ambiguous numerical spellings, unsafe sizes and secret-bearing public structures. It recomputes source/body/identity/record hashes, verifies every signature and checks fixed-key/state/time ancestry. A self-reported hash is never its own evidence.

The caller can anchor an already-known identity with expected specimen ID, genesis hash and public key. With no identity anchor, a new archive can be internally valid without being authenticated as an existing known individual. Tampered signed fields, broken signatures, substituted keys and history gaps fail without altering the valid original archive.

Results are separate: **Signature valid**, **History linked**, **Latest registered with QUNORIN**, and **Solana checkpoint confirmed**. Offline verification does not establish current server state or fresh chain finality. Invalid imports are rejected; they do not permanently turn an existing specimen into DEAD.

## Ownership and chain attachments

Ownership payload fields are fixed: application domain, `milono/ownership/v1` purpose, `solana:devnet`, wallet, specimen ID, signed genesis hash, public-key fingerprint, nonce, issue time and expiry. New server challenges last five minutes and are consumed once. Historical proof checks use the recorded registration time rather than treating later expiry as an invalid past binding.

A Solana checkpoint is a separate attachment referencing an existing signed record. Its single Memo encodes `{record_hash,schema_version:"milono.checkpoint.v1",specimen_id}`. Both browser and backend independently require devnet, exact transaction message/signature, expected owner signer, successful execution, matching evidence slots and confirmed/finalized status. Merely obtaining a transaction signature or Explorer link is not success. Solana is not claimed to verify the archive's SLH-DSA signature on-chain.

## Secret backups and recovery

Public Archive and Encrypted Key Backup are separate files. The latter uses fixed authenticated PBKDF2-HMAC-SHA-256/AES-256-GCM parameters documented in the exact specification. Import/decrypt first, regenerate and compare the signing public key with genesis, then synchronize the application head before signing. A wrong password, damaged backup or missing key cannot overwrite the valid public archive. Wallet login alone cannot recover a lost specimen key. No key-rotation or wallet-reset protocol is implemented.

## Scope and deployment

TUN means that a snapshot was signed and saved. It does not freeze wallet funds or guarantee permanent storage. Source-provider claims without a device signature remain a trust boundary. This revision is for preview; actual QRNG access, durable cloud configuration, wallet approvals and chain confirmations need separately recorded external evidence.

See [Architecture](ARCHITECTURE.md), [Identity](docs/identity.md), [Backend and API](docs/quantum-server.md) and [Wallet/checkpoints](docs/quantum-wallet.md).
