# QUNORIN development and operations

Use Node 24.x. Install the locked dependencies with `npm ci`, run `npm run build`, then `npm run dev` and open `http://127.0.0.1:4173/`. The native HTML/CSS/Canvas source remains in `dist/`; the build bundles `ui-source.mjs` and the crypto Worker with esbuild. It also validates metadata, references and the root API layout. Do not replace this existing application with a new stack.

The actual Git remote is still `theovarne/morva`. The website's public GitHub and X destinations are empty at the owner's request. No QUNORIN account, renamed remote or new purchased domain is assumed. A maintainer should use the already configured remote and existing Vercel project.

| Path | Role |
| --- | --- |
| `dist/index.html`, `dist/assets/styles.css` | Existing layout, static display copy and metadata |
| `dist/assets/site-config.js` | Central display brand, real current URL, empty social links and empty CA |
| `dist/assets/ui-source.mjs`, `archive-store-source.mjs` | UI, one archive state machine and existing IndexedDB persistence |
| `dist/assets/crypto-worker-source.mjs` | Worker-held key generation, unlock, signing and encrypted backup |
| `lib/protocol.mjs`, `lib/strict-json.mjs` | Fixed v1 crypto and strict public-file validation |
| `lib/solana.mjs`, `dist/assets/wallet-source.mjs` | Devnet wallet binding and independently checked Memo evidence |
| `api/quantum.mjs`, `lib/server/` | Registry API and durable SQLite/Redis storage |
| `scripts/build-quantum.mjs`, `scripts/validate-quantum.mjs` | Current build and structural validation |

Local data lives in `.local/quantum.sqlite`, or the existing `MILONO_SQLITE_PATH`. The production cloud path requires the configured durable Redis service; see [backend configuration](quantum-server.md) and [.env.example](../.env.example). Credentials stay server-side. An unavailable registry does not become successful through a preview or a brand change.

## Validation

Run `npm run test:unit`, `npm run test:interop` and `npm run test:browser` after building. Interoperability requires native SLH-DSA support in Node/OpenSSL. `npm test` runs ordinary unit and browser checks; `npm run test:acceptance` adds independent crypto verification.

Playwright uses its own **http://127.0.0.1:4187** server and a disposable SQLite path. Its real Worker/registration flows use an ephemeral QA Ed25519 wallet and replayed public source data; they must never target production. `MILONO_TEST_URL` rejects other origins. `MILONO_CHROME` can select an installed Chrome executable. Browser artifacts go under ignored `qa/test-results/`. New brand coverage uses 390, 430, 768 and 1440 widths; prior regression coverage remains active.

The CI workflow performs locked installation, build/browser checks and its separate history secret scan. Local checks are not proof of a hosted database, real wallet extension or actual chain transaction. Keep public evidence separate from encrypted backups; never record keys, passwords, credentials or wallet seeds in logs/screenshots.

## Preview and future domain release

The current production URL remains `https://milono.xyz/`. This rename prepares a Preview while that production release and its data stay in place. Deploy from the repository root so the root API is included with `dist/`; do not deploy only the old static directory. Preserve the actual cloud data connection, Redis prefix, API origin allowlist and devnet configuration.

No new domain has been provided. Do not write a guessed domain into canonical metadata, wallet authorization, CORS or redirects. The precise configuration inventory, recovery procedure and rollback conditions are in the [QUNORIN migration runbook](qunorin-migration.md). Historical Mac handoff and simulation reports describe their dates, not the current runtime.
