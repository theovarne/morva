# QUNORIN — Quantum Life Archive

Quantum-born. Identity endures.

QUNORIN creates a public digital tardigrade from a traceable 32-byte quantum-source sample, signs its birth and state records with SLH-DSA-SHA2-128s, and verifies portable archives. Solana devnet wallets provide a separate ownership binding and optional signed-record Memo checkpoint.

[Current production domain](https://milono.xyz/)

Runtime readiness is determined by the live service health and actual registration results. Deployment and release status belongs in the dated release evidence; a domain alone does not establish backend readiness. The public X and GitHub destinations are empty, so the website exposes neither link. The actual source remote remains `theovarne/morva`; this rename does not rename that repository, alter its remote or change the existing Vercel source association. No final QUNORIN domain has been supplied. This round prepares and verifies a Preview; production promotion and domain migration wait for the owner's final domain.

## Implemented flow

- Explore three explicitly read-only Reference Specimens with real previously collected LfD samples, independently generated signing keys, and signed GENESIS/TUN/WAKE histories. Their manifest birth anchors remain fixed across Explore, selection and verification.
- Create a specimen using a supported Solana wallet, actual source acquisition, an independent Worker-held signing key and an encrypted local backup. Birth is complete only after dual ownership verification and durable application registration.
- Seal ACTIVE → TUN and wake TUN → ACTIVE using signed events, local read-back, server verification and atomic head updates.
- Export/import public archives, reproduce the 256-byte genome, inspect actual signed history and test tampered copies without changing the original.
- Restore signing authority only from a matching encrypted key backup. Public archives and wallet login cannot recover the signing key.
- Reopen the selected personal archive from this device, locally reverify its signed history, and keep its key locked. Pending submissions take priority; a lost response is checked by its original receipt before retrying identical signed bytes.
- Prepare optional devnet Memo checkpoints. Successful confirmation requires exact payload, signer, transaction signature, network, execution result and confirmation evidence; an Explorer link alone is insufficient.

The native HTML/CSS/Canvas presentation is retained. Archive operations share one controller, and cryptography runs in a dedicated Worker. Buttons, the state diagram and Terminal commands use the same capability checks and business methods. Local operation feedback, exact tamper differences and linked body/fingerprint selection keep the existing research-console presentation. See [lifecycle and interaction refinements](docs/refinement-lifecycle.md). The former simulation and amoebic experiments remain historical material in Git; their old telemetry and proposed private-key-derived body model do not describe this implementation.

## Run locally

Use **Node 24.x** and npm:

```sh
npm ci
npm run build
npm run dev
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). For an isolated preview, use `MILONO_PORT=4186 npm run dev`. The server binds only to loopback. Editable assets remain in `dist/`; the build bundles the browser entry and Worker without replacing the stack.

Local development persists public source/registry data in `.local/quantum.sqlite` and private encrypted backups in the browser's IndexedDB. Backups and public exports are separate files. Runtime state, credentials and `.local/` must remain outside Git.

**Vercel requires an existing durable cloud registry.** Missing cloud configuration produces actual 503 responses for registration, with truthful health status. Browsing/verifying published reference archives remains available. See [backend configuration](docs/quantum-server.md) and [.env.example](.env.example); do not paste credentials into public assets.

## Verification

```sh
npm run test:unit
npm run test:interop
npx playwright install chromium
npm run test:browser
```

The independent interoperability suite requires a Node/OpenSSL build with native SLH-DSA support. `npm test` runs the ordinary unit/browser checks; `npm run test:acceptance` also requires independent interoperability. Test fixtures are explicitly separated from actual external-source observations.

Live wallet approvals, successful devnet transactions, cloud persistence and hosted source/streaming behavior require their own end-to-end checks. Passing local fixtures does not establish those external outcomes. Consult the current health response, [infrastructure evidence](docs/refinement-server.md) and the dated release record for the deployed environment.

## Evidence boundaries

The LfD service describes Quantis PCIe hardware but returns no device-signed receipt. QUNORIN records its actual application acquisition time and sample; a specimen signature cannot independently prove the quantum physical process.

A valid signature proves signed content and its key relationship. It does not prove permanent storage, the latest application head, wallet ownership without the separate proof, or a confirmed chain checkpoint. The application uses CAS to select its registered history; the signature chain itself is not global consensus. TUN means a signed saved state, not protection for wallet funds.

The single CA slot is currently empty. No mint or mainnet transaction is configured. Product times use America/New_York; archive timestamps remain UTC.

## Documentation

| Topic | Current reference |
| --- | --- |
| Brand compatibility, Preview scope and future domain migration | [QUNORIN migration runbook](docs/qunorin-migration.md) |
| System and data flow | [Architecture](ARCHITECTURE.md) |
| Record/state overview | [Protocol](PROTOCOL.md) |
| Exact encodings, parameters and vectors | [Quantum protocol v1](docs/quantum-protocol.md) |
| Identity and recovery meaning | [Identity](docs/identity.md) |
| QRNG, persistence, API and deployment configuration | [Backend](docs/quantum-server.md) |
| Wallets, devnet and checkpoint verification | [Solana integration](docs/quantum-wallet.md) |
| Fixed birth anchors, personal reopening, capability gates and interaction QA | [Lifecycle refinement](docs/refinement-lifecycle.md) |
| Unified implementation requirements | [Project plan](docs/MILONO_Quantum_Project_Plan_v1.txt) |

## License and security

The repository retains its [MIT License](LICENSE); dependencies and marks retain their applicable terms. Review [third-party notices](THIRD_PARTY_NOTICES.md). This is an experimental application, not a FIPS-validated cryptographic module or an independently audited wallet/storage service. Never publish specimen secret keys, passwords, wallet seeds or deployment tokens.
