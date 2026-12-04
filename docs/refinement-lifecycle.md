# Lifecycle and interaction refinement — 2026-12-04

Current brand: **QUNORIN**. This document preserves the 2026-12-04 refinement and release evidence under its then-current names. For the later display-only rename and domain plan, see [QUNORIN migration](qunorin-migration.md).

This is an incremental refinement of the existing MILONO Quantum Life Archive. It keeps the HTML/CSS/Canvas presentation, cryptographic protocol, public archive schema and existing signed records. It does not create another project or treat a local test as a hosted release.

## Protocol compatibility and trust anchors

`milono.archive.v1`, `milono.record.v1`, `milono.body.v1`, SLH-DSA-SHA2-128s, signature contexts, HKDF inputs and encrypted-backup parameters are unchanged. The exact encodings remain in [Quantum protocol v1](quantum-protocol.md). No selection, feedback or freshness field is written into a signed payload.

Reference identity comes from the trusted static manifest's specimen identifier and genesis hash. The same fixed expectations are reused by initialization, Explore/selection, explicit verification and imports matching a known reference. A reference object cannot establish a different expected identity by replacing its own archive or reported identifier.

Personal identity expectations come from the previously saved or locally created birth record, including its fixed public key. An unknown public import is checked for self-consistency without converting its own reported identifier into a known-identity anchor. A valid unknown archive therefore retains the protocol verifier's distinction between valid signatures and a match to an already-known individual.

## Business API and shared capabilities

The controller is implemented in [archive-store-source.mjs](../dist/assets/archive-store-source.mjs). Buttons, state-diagram actions and Terminal commands use its business methods rather than independently changing organism state.

| Method | Actual responsibility |
| --- | --- |
| `initialize()` | Load saved personal records, reverify the selected valid archive and keep signing handles locked |
| `select(id)` / `openRegistered(id)` | Select or read an archive without changing its signed records; preserve applicable trusted birth expectations |
| `verificationOptions(itemOrArchive)` / `verify()` | Reuse fixed known expectations, or explicitly leave unknown identity association unchecked |
| `create(password)` | Collect a real source, generate and protect an independent Worker key, bind the wallet and register the fixed signed birth |
| `transition('TUN'|'WAKE')` | Synchronize the registered head before creating and submitting a legal next signed event |
| `unlock(password, backup?)` | Validate the matching encrypted backup and synchronize history before exposing signing authority |
| `retry()` | Resolve a saved request using its original receipt and idempotency identity; never silently sign a replacement while its outcome is unknown |
| `checkLatest()` | Probe service availability and verify a matching live archive/head without signing |
| `anchor(recordHash?)` | Request a wallet-approved devnet checkpoint only for an eligible registered record and its bound owner |
| `checkCheckpoint()` | Check an original saved attempt, or independently inspect a public attachment without requiring a new transaction |
| `exportPublic()` / `exportBackup()` | Export separate public and encrypted files; exporting does not prove permanent storage |

`capabilities()` and `state().capabilities` expose the same nine actions: `create`, `seal`, `wake`, `anchor`, `unlock`, `retry`, `checkLatest`, `exportPublic` and `exportBackup`. Each is `{allowed, reason}`. Business entry points enforce the corresponding restrictions; disabled UI controls are not the sole enforcement layer.

- Reference specimens remain read-only. An imported public archive remains read-only until a matching encrypted backup has actually restored its signing key and the registered history is synchronized.
- Seal/Wake require a matching unlocked post-quantum key, the correct stable state, an available registry and no unresolved submission/device-save condition. The wallet need not remain connected merely to use an already-authorized local signing key.
- Creating a specimen requires available registration and a connected Solana wallet. Unknown source availability or a previous source-request failure is not a permanent creation lock: a later authorized attempt makes a fresh real source request and reports its actual result.
- Anchoring additionally requires a fresh matching registered head, the connected wallet matching the birth ownership proof, and no unresolved prior checkpoint attempt.
- Offline signature verification and public/encrypted exports remain possible for a valid saved archive. They do not become live registry checks.
- Busy operations prevent competing actions. `operation` status/messages and the UI's scoped feedback describe progress or failure without appending signed lifecycle events.

## Personal selection, reopening and local checks

A small personal-selection metadata row is stored in the existing IndexedDB store. It is device metadata, not a public-archive field. Exploring a reference does not erase the remembered personal selection.

On reopen, all cached verification results are discarded and all personal `registeredFresh` flags are reset to false. The controller prioritizes an unknown/pending signed submission, then an unresolved checkpoint attempt, then the remembered personal specimen, then another valid recent personal archive. It rechecks the selected bytes before opening them. The key remains locked; no plaintext key is recovered from the database or public export.

A saved personal archive can reopen and verify locally even if fetching reference files or contacting the registry fails. Those failures do not force a valid personal archive back into the reference view. An invalid local candidate cannot replace a previously valid selected view during a selection attempt.

The supported personal cycle is Create → register GENESIS → seal TUN → reload/reopen → locally verify → unlock and synchronize the registered head → sign/register WAKE. The specimen identifier, original genesis, body vector and prior signed records remain unchanged throughout that cycle.

## Submission certainty and storage failures

Every POST requires the exact signed request and idempotency key to pass the durable local save/read-back barrier first. A failed save prevents the initial POST and every retry from bypassing that barrier.

For an unknown outcome, retry first requests the receipt for the original submission identifier. A matching receipt must identify the same immutable record. A 404 allows only an idempotent resubmission of the **same signed bytes and same identifier**. A failed/unavailable receipt lookup does not allow another POST or a new signature. A returned archive may contain later valid successors; the accepted target need not still be its head.

An explicit rejection is handled separately. The client reads the authoritative current head, retains the rejected request for inspection, and waits for a new user action before signing a different event. A rejected birth may renew its wallet challenge after the key is unlocked without regenerating the key or rewriting the already-signed birth.

After the registry accepts a record, a failed device read-back does not roll the individual back to its old local head. The accepted archive remains authoritative in the current view, its device save is marked unconfirmed, and new signing/anchoring stays blocked until recovery succeeds. Wrong passwords, mismatching backups, mismatching birth records and failed imports do not replace a valid active archive.

## Cached registration versus a fresh check

`registeredHead` is useful cached metadata, but equality between a cached head and an archive hash does not establish current registry freshness. Every reopened personal item starts with `registeredFresh:false`, even if a previous session saved it as true. Local signature verification does not raise that flag.

A verified real registration response or a successful matching archive/head query sets `registeredFresh:true` with `registryCheckedAt`. A failed service check or a new head query clears freshness. The UI distinguishes cached registration from a live observed match and displays its check time. The flag is an observation at that time, not a promise that another authorized device cannot subsequently append history.

## Integrity experiments, linkage and local feedback

Integrity experiments operate on structured copies. The returned `experiment` metadata records `kind`, actual record `index`, exact field `path`, `before`, `after` and a summary. The history-gap experiment removes an actual interior event and requires at least three signed records. It does not remove a final record and misleadingly call a still-valid prefix a detected gap.

Reset discards the experiment result in the UI. It does not modify the original archive, create a signed event or change its state. Signature checks, known identity, registered head and Solana confirmation retain separate meanings.

Body nodes, exact eight-byte genome groups, fingerprint selection, focus and inspection share the current specimen and committed selection. Hover/focus previews remain distinct from committed selection. Feedback stays with the operation's section and identifies the failed stage or next action; an operation's error text is rendered as text rather than executable imported markup.

For checkpoint inspection, a saved original attempt takes priority. If a personal archive restored from a public file has only a checkpoint attachment, it can receive the same independent read-only RPC check as a reference/import view: no wallet prompt, new signature, registry POST or device-save claim is made. When an ownership proof exists, the expected owner comes from that proof, not from an editable attachment field. The referenced signed record must belong to the current archive.

## Recorded local QA and independent public-file check

At this documentation checkpoint, the collected local reports recorded **99/99 unit checks**, **5/5 independent OpenSSL interoperability checks** and **14/14 browser scenarios**. Later dated release results supersede these counts if the suite changes.

- [Client state-machine tests](../tests/quantum-client.mjs) cover fixed reference/local birth expectations, personal reopening and locked keys, unknown-result receipt handling, durable save barriers, confirmed rejection, backup failures, capability gates, stale registration, read-only checkpoint inspection and exact tamper metadata.
- [Browser lifecycle tests](../tests/quantum-ui.spec.mjs) exercise the real Worker, post-quantum signatures, IndexedDB, local SQLite service, public file export/import, failed and successful key recovery, reload/reopen and WAKE. Wallets are controlled QA adapters; this is not proof of a live human wallet approval or devnet transaction.
- [Refinement browser tests](../tests/refinement-ui.spec.mjs) cover native reference fetching, trusted manifest anchors through Explore/Verify/A–B–C, body/fingerprint click and keyboard linkage, four copy experiments/reset, local feedback and responsive touch behavior. The review bundle includes desktop/mobile evidence, with checks at 375, 390, 430, 768 and 1440 pixels across the browser/responsive runs.
- The actual browser-exported `sealed-public-archive.json` was independently read as a public file. Its 55,608 bytes have SHA-256 `5e2666df7407d94787345de3338a4704c4a0617b50245cf20ba6245f31b4c291`. Native Node/OpenSSL verified its GENESIS and TUN SLH-DSA signatures, ownership SLH-DSA and wallet Ed25519 signatures, record/source SHA-256 values, HKDF body vector, body digest and specimen identifier. No encrypted key backup was opened for that independent inspection. The accompanying `browser-export-independent.json` records the runtime and exact checks.

These local results do not independently establish quantum-device provenance, current hosted registry state, live wallet approval, confirmed chain execution or a production release. The separately completed hosted API check below has a narrower, explicitly recorded scope. Consult [registration infrastructure evidence](refinement-server.md), live health and the final dated release record for the deployed environment.

## Recorded hosted Preview API check

The public `cloud-lifecycle-result.json` records a successful run from **2026-12-04T10:40:33.841Z to 10:41:19.394Z** against the [checked Preview deployment](https://milno-restored-pabm5s801-zs2.vercel.app), deployment `dpl_5EzpWu4B7XC3H3Bo1NPyq5efQzKM`. It used the actual LfD collection endpoint and actual Redis-backed application API, not the local SQLite test store or an in-memory registry.

The recorded scope is:

- Health, source collection, challenge, dual-signed birth registration, subsequent lifecycle writes, archive/head reads and accepted-record receipt reads returned HTTP 200. The actual source sample was acquired at `2026-12-04T10:40:38.803Z`; its provider still supplied no signed device receipt.
- The application deliberately discarded a delivered HTTP 200 TUN response, then recovered acceptance from the saved cloud receipt. This simulates an application ignoring a response **after delivery**; it is not evidence of an actual socket interruption.
- Retrying the same signed TUN request bytes and idempotency identifier returned the original accepted receipt. This was not a newly signed replacement event.
- GENESIS → TUN → WAKE completed. Two later TUN candidates competed against the same head: exactly one returned HTTP 200 and one returned HTTP 409 `HEAD_CONFLICT`. The rejected branch had no record in the final archive and its receipt lookup returned HTTP 404 `RECEIPT_NOT_FOUND`.
- The resulting cloud archive contained four records, GENESIS/TUN/WAKE/the accepted TUN, with final sequence 3 and state TUN. Separate cloud archive/head/receipt reads agreed with that accepted history.

The signatures were real SLH-DSA and Ed25519 signatures produced with ephemeral QA keys held by the test process. The wallet was an in-process QA Ed25519 signer, **not a physical browser wallet approval**. No wallet funds were used and no chain transaction or confirmed Solana checkpoint was performed in this run. The result therefore does not establish live Phantom/OKX/MetaMask approval or chain execution.

The actual public `cloud-archive-final.json` was then checked independently with native Node/OpenSSL. Its **89,476 bytes** have SHA-256 `9247b380f64ec6c17e7f97edb3e40652f3a08769d1b5e6ef04fb1ded48277ceb`. Every one of its four original record signatures and record hashes passed, as did the ownership post-quantum signature, wallet Ed25519 signature, source digest, native HKDF body vector, body digest and specimen identifier. Its birth key/hash/identifier matched the separate cloud-run report; the rejected CAS branch was absent. The public `cloud-export-independent.json` records these checks. No private key, encrypted backup, password or storage credential was read for that inspection.

This is evidence for the recorded Preview API lifecycle and its resulting public archive. It is not a production-promotion claim, an independent quantum-device attestation, a permanent-storage guarantee or a live-wallet/chain acceptance result.
