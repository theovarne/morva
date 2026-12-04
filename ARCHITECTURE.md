# QUNORIN Quantum Life Archive architecture

This document describes the implemented archive revision. Earlier MORVA simulation architecture remains in Git history and is not the current cryptographic execution path.

## One specimen, four separate responsibilities

```text
Controlled LfD QRNG request → persisted public source collection
                                      │
                                      ▼
                         HKDF-SHA-256 public body
                                      │
Independent CSPRNG → specimen SLH-DSA key → signed GENESIS
                                                │
Solana wallet + specimen key → dual ownership → registry
                                                │
                                  signed TUN / WAKE events
                                                │
                         IndexedDB + durable application copy
                                                │
                            public export / strict verification
                                                │
                           optional confirmed devnet Memo
```

The public source shapes the body. It never derives the secret signing key. The fixed public key and creation nonce determine the specimen identifier. Ownership and chain receipts are separate attachments, avoiding self-referential record hashes.

## Browser components

| Component | Responsibility |
| --- | --- |
| `dist/index.html`, styles and Canvas | Existing narrow research-console presentation, deterministic genome/body, shared committed lifecycle |
| `dist/assets/ui-source.mjs` | Panel rendering, accessible controls, dialogs and Terminal dispatch |
| `dist/assets/archive-store-source.mjs` | One current specimen, draft/receipt recovery, IndexedDB read-back, import/export and signing authorization |
| `dist/assets/crypto-worker-source.mjs` | Key generation/unlock, signing, public verification and encrypted backups in a Worker |
| `dist/assets/wallet-source.mjs` | Actual Solana capability discovery, message signing and recoverable checkpoint attempts |
| `dist/assets/site-config.js` | QUNORIN display metadata, current public URL, empty social destinations, fixed devnet and one optional CA |

`lib/protocol.mjs` is the portable record/crypto implementation. `lib/strict-json.mjs` checks raw import text before schema or signature processing. `lib/solana.mjs` constructs and independently verifies the supported Memo transaction shape. The browser build bundles native modules and the Worker separately; source files with bare npm imports are not standalone browser entry points.

## Secrets and local persistence

Each specimen has an independent SLH-DSA key. Main-thread application state uses an opaque Worker handle and public key, not an exported plaintext signing key. Public archives and encrypted key backups use separate formats and download actions.

The authenticated backup uses fixed PBKDF2-HMAC-SHA-256/AES-256-GCM parameters. Only encrypted signing material is persisted in IndexedDB. Unlock validates the regenerated public key against the selected genesis and synchronizes the registered head before a new event can commit. Locking removes the active Worker handle. JavaScript memory cleanup is best effort and cannot guarantee erasure of strings or runtime copies.

IndexedDB commits are followed by a read-back comparison. A successful server registration remains authoritative if a later device save fails; the UI retains a reconciliation state instead of reverting an accepted head. Public imports are validated in a temporary view and cannot silently overwrite a newer registered archive.

## Backend and atomic history

`api/quantum.mjs` exposes one operation-dispatched API. `lib/server/` handles controlled QRNG requests, challenge issuance, strict request parsing, wallet/PQ verification, durable storage, head CAS, idempotency receipts and independent Solana evidence checks.

Local development uses Node SQLite with `BEGIN IMMEDIATE`. Vercel uses a configured Upstash Redis REST database; a single Lua command validates conditions and atomically writes the archive/head, receipt and consumed challenge/source. Authoritative reads use primary-routed EVAL rather than a lagging replica GET. Vercel without cloud storage returns actual 503 responses and never acknowledges a memory-only or ephemeral SQLite registry.

Every accepted TUN/WAKE event must extend the currently registered head with the next sequence and the fixed birth public key. Concurrent branches and stale predecessors fail explicitly. Checkpoint attachments preserve concurrently accepted events, and event updates preserve concurrent attachments.

## Submission and recovery

```text
Verified committed head
  → sign a fixed successor
  → save successor + idempotency key on device
  → submit to registry
       ├─ accepted → verify returned archive → device read-back → show new state
       ├─ definite conflict → preserve last committed state and signed draft
       └─ unknown response → query/retry same bytes + same key → synchronize head
```

A timeout is not rollback. An uncertain submission blocks another signed event. The same idempotency key with different content is rejected. The signature chain alone cannot prevent its owner signing branches; the application registry supplies the separate current-head rule. Provider failover guarantees and availability still apply; this is not decentralized consensus.

## Verification scopes

- Offline: bounded schema, public source digest, deterministic body, specimen identity, each signed-record hash, SLH-DSA signatures, fixed-key/time/state ancestry and included dual ownership signatures.
- Application service: previously acquired source match, origin/purpose/network binding, challenge freshness and one-time consumption, durable receipt and current head.
- Solana RPC: fixed devnet genesis, successful and confirmed execution, exact Memo, owner signer and actual transaction signature.

These outcomes stay separate in the UI. Imported attachments do not become fresh chain confirmation. An unknown self-consistent archive does not establish an already-known identity without an expected genesis/public key or registered counterpart.

## Deployment and limits

The repository keeps the existing static stack and adds one root Node function. The static output is `dist/`, with the root `api/` function included separately. Node 24.x is the intended deployment major version. Vercel helpers are disabled to preserve raw JSON; the adapter also supports the platform's raw replay stream without touching its parsing getter. Large JSON responses use explicit streaming.

Protocol limits are 10 MiB/512 signed records with strict field/size/cost bounds. New event requests are individually bounded. Creation needs real source access and writable durable storage; existing public verification does not. The QUNORIN rename is prepared for Preview verification; the pre-rename production release remains in place until the separately authorized domain migration. Configuration and external-service validation requirements are in [Backend](docs/quantum-server.md).

See [brand and domain migration](docs/qunorin-migration.md), [Protocol](PROTOCOL.md), [exact protocol parameters](docs/quantum-protocol.md), [Identity](docs/identity.md) and [Solana integration](docs/quantum-wallet.md).
