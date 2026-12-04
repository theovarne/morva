# QUNORIN brand and domain migration

## Scope of this revision

QUNORIN is the display brand of the existing Quantum Life Archive. Its lowercase spelling is `qunorin`; the homepage tagline is **Quantum-born. Identity endures.** The title is **QUNORIN — Quantum Life Archive**. The black/ivory/terracotta organism, page order, Canvas/fingerprint interaction and existing archive lifecycle remain in use.

The current real production origin is **https://milono.xyz/**. The owner has not supplied the final purchased domain. This round prepares a Preview; it does not bind a guessed domain, promote the rename to production or redirect the existing production site. Runtime availability is established by actual health/registration results and dated release evidence.

The latest instruction removes both public social destinations: `SITE_CONFIG.x` and `SITE_CONFIG.github` are empty. No old account, replacement account or placeholder link is shown. The actual source remote remains `theovarne/morva`, and the existing Vercel source association is unchanged. Removing a public link does not rename, delete or disconnect the repository.

## Central display configuration

[site-config.js](../dist/assets/site-config.js) owns the public brand, lowercase spelling, subtitle, tagline, site URL, X/GitHub URLs and optional CA. It is display configuration, not a protocol-version switch. Build output keeps static HTML and runtime labels aligned so a script delay does not flash an older brand. Icon/share-image cache versions change through the normal build; no browser data is cleared.

There is one homepage CA slot and its address is empty. Network remains `solana:devnet`. Presentation times remain America/New_York with EST/EDT; signed UTC timestamps remain byte-for-byte unchanged.

## Preserved compatibility values

| Existing value | Why it stays |
| --- | --- |
| `milono.archive.v1`, `milono.record.v1`, `milono.body.v1` | Existing archive, signed-record and public-body schema versions |
| `milono:` specimen IDs; `milono/specimen/v1` | Real identity derivation; a displayed alias must not impersonate a new identity |
| `MILONO Quantum Life Archive / Body Schema v1`; `milono/body/v1`; `milono/body-digest/v1\0` | Exact HKDF salt/info and body-digest domain; changing these changes the public body |
| `milono/record/v1`, `milono/ownership/v1` | Fixed signature contexts and ownership purpose |
| `milono.checkpoint.v1` | Existing exact Solana Memo schema |
| `milono.key-backup.v1`, existing KDF/cipher parameters and authenticated metadata | Original encrypted-backup decryption and public-key matching |
| Old signed payload domains, source metadata, birth/previous hashes and record hashes | Historical signature and ancestry integrity; never rewrite or re-sign for a display rename |
| `milono.quantum-archive.v1`, version 1, object store `items`; `metadata:personal-selection:v1` | Same-origin encrypted IndexedDB items and the selected personal archive |
| `MILONO_*`, existing SQLite path, Redis connection and `milono:quantum:v1:` prefix | Read the same registry/data namespace; preserve existing environment names and values |
| `window.Milono`; historical localStorage names such as `milono.simulation.v2` | Existing public read API and retained legacy data identifiers; the new app does not purge them |
| Historical file paths, vectors and dated reports | Reproducibility and provenance; current labels can change without rewriting history |

The exact algorithm, canonical serialization, strict import bounds, trusted birth anchors and matching-public-key restoration checks are unchanged. A public archive remains read-only. Neither a wallet connection nor a brand change generates a replacement signing identity. See [protocol parameters](quantum-protocol.md) and [identity](identity.md).

## Current acceptance and evidence boundary

Before images at 390, 430, 768 and 1440 pixels were captured from a fresh, isolated production browser context. Only GET/HEAD/OPTIONS were allowed; no wallet or personal production storage was opened. Source/version and a public archive baseline are retained with the release evidence.

The targeted regression checks cover static/runtime branding, no old-brand flash, absent public social links, manifest/icons/share assets, four widths and retained v1 public identifiers. Compatibility uses a dedicated local SQLite registry, an ephemeral QA wallet and encrypted-backup bytes held only in RAM. Application encrypted IndexedDB persistence in a temporary test profile is allowed; plaintext signing keys and backup passwords must not enter files, traces, screenshots or logs. A same-origin reload must reopen the selected personal archive with its key locked, preserve all records/body/hash values, and still allow a matching original encrypted backup to restore authority. Actual pass/failure counts belong to the completed dated test output; this checklist alone is not a pass claim.

The isolated source replay and QA wallet do not establish a new live quantum acquisition, a physical wallet-extension approval or a funded chain transaction. Existing production registry data is not modified by this acceptance flow. No final-domain or cross-domain restoration check can pass before the owner supplies that domain.

## Final-domain checklist, after the owner supplies it

1. Use the same verified Vercel project and inspect its actual production data connection, environment scope and existing Redis namespace. Do not create a fresh empty registry. Check an existing dedicated test specimen by its fixed ID/birth and registered head.
2. Add only the supplied domain. Use the DNS records displayed for that exact Vercel project; do not copy a fixed IP/CNAME from an unrelated project. Select one canonical apex/www origin and redirect the other to avoid two local-storage origins.
3. Update the real public URL in `dist/assets/site-config.js` and the build-derived canonical, `og:url`, absolute share-image URL, robots/sitemap if present, and wallet application metadata if that integration exposes it. Rebuild and inspect the actual generated files.
4. Set `MILONO_PUBLIC_ORIGIN` to that exact HTTPS origin. Review `MILONO_ALLOWED_ORIGINS` for explicitly approved old/new origins only; normally leave `MILONO_BINDING_DOMAIN` unset so a new challenge binds the allowed request origin's host. Audit actual callbacks, wallet-service configuration and any domain rules. Keep CSP/CSRF/Origin checks; no wildcard or signature bypass.
5. Historical ownership proofs retain their original signed domains and registration times. New authorization must use a fresh challenge for the approved new origin, the correct devnet and wallet, fixed birth and public-key fingerprint, nonce and expiry. A valid old proof is not a fresh authorization for the new origin. This v1 app has no general wallet-rebinding endpoint: do not rewrite a historical proof to manufacture one; report any additional authorization requirement before claiming it implemented.
6. From the old origin, use a dedicated test specimen to export the public archive and matching encrypted key backup through the existing UI. Transfer these through the existing file workflow, with the password kept separate. On the new origin import the public archive read-only, verify fixed ID/body/hashes, restore the matching backup, connect the corresponding wallet, query the actual registered head and complete an allowed Seal/Wake. No secrets/passwords in URLs, logs or a new transfer service.
7. Verify HTTPS, root, `/verify`, `/specimen/:id`, assets, direct refresh, anchors, canonical/OG, noindex policy and redirects on the actual final-domain production deployment. Test an unapproved Origin remains rejected. Verify registry responses and backup/identity behavior separately from a successful page load.
8. Only after the new-origin restore flow passes, schedule the old-domain entry redirects. Preserve a working old-origin export/recovery route with its required API/assets so users can recover origin-local data. Do not delete the old deployment, database or domain configuration.

## Rollback

Keep the pre-rename source commit, static assets and public archive sample from the dated release record. Since this revision preserves protocol/storage/environment names, rollback restores the prior verified build without rewriting records or clearing IndexedDB. An authorized operator can redeploy the recorded commit to the existing project or promote its prior known-good deployment. Recheck asset hashes, health, an existing specimen head and local locked reopening. A Preview failure does not authorize production changes; retain the unchanged production site while correcting the Preview.
