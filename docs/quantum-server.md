# QUNORIN quantum archive registry

Configuration names below remain the existing `MILONO_*` compatibility values. The initial local-validation limitations are retained as historical scope; later real cloud/production results are recorded in [the dated lifecycle evidence](refinement-lifecycle.md). A prior cloud pass does not establish this rename Preview's current health.

The incremental Node backend is `api/quantum.mjs`. It uses the same portable
`lib/protocol.mjs` verifier as the browser. It never receives or stores specimen
secret keys, backup passwords, wallet seed phrases or wallet signing keys.

## Persistence and configuration

Local development requires Node 22.13 or later; Node 24 was used for validation.
`node:sqlite` is dynamically imported only by the local storage path. The default
file is `.local/quantum.sqlite`, relative to the project working directory.
`MILONO_SQLITE_PATH` can select another local persistent file. SQLite uses WAL,
`BEGIN IMMEDIATE` and a 5-second busy timeout. Closing and reopening that file
preserves source collections, consumed challenges, public archives, heads and
idempotency receipts. Back up the file with an SQLite-aware method; local disk
availability is not a permanent storage guarantee.

Vercel or `NODE_ENV=production` requires both server-only environment variables:

| Variable | Meaning |
| --- | --- |
| `UPSTASH_REDIS_REST_URL` | Existing HTTPS Redis REST endpoint |
| `UPSTASH_REDIS_REST_TOKEN` | Write-capable server credential, never public |
| `MILONO_REDIS_PREFIX` | Optional isolated registry namespace; default `milono:quantum:v1:` |
| `MILONO_PUBLIC_ORIGIN` | Exact application origin, e.g. a preview origin |
| `MILONO_ALLOWED_ORIGINS` | Optional additional exact origins, comma-separated |
| `MILONO_BINDING_DOMAIN` | Optional fixed binding host; normally leave unset so the allowed origin's host is used |
| `MILONO_DEVNET_RPC_URL` | Optional operator-controlled HTTPS devnet RPC; default is Solana's public devnet RPC |
| `NODEJS_HELPERS` | Set to `0` for framework-free Vercel builds and runtime to preserve raw requests before application cost checks |

On Vercel, `MILONO_PUBLIC_ORIGIN` defaults to the current `VERCEL_URL` origin.
Local default is `http://127.0.0.1:6100`; set it to the actual preview origin if
using another port. `localhost` and `127.0.0.1` are different allowed origins.
The allowlist accepts exact origins, not wildcard suffixes. The binding's domain
is the selected origin's host, including a local port and excluding the scheme.
No browser-supplied host, endpoint URL or imported URL becomes a server fetch
destination. Origin checks are browser isolation, not proof of ownership;
ownership still requires both actual signatures.

Use `engines.node: "24.x"` for the intended Vercel major version; a broad
`>=24` range can select a newer major. Vercel officially supports Node 24 and
automatically chooses its minor/patch version. The root `api/quantum.mjs` is a
supported native ESM Node function; `outputDirectory: "dist"` selects static
assets and does not mean the root function belongs inside `dist/`. Deploy from
the repository root and inspect the function list plus an actual health request.
[Node versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions),
[root API and ESM support](https://vercel.com/docs/functions/runtimes/node-js).

The default Vercel helpers buffer the request and expose a lazy parsed
`request.body`. `config.api.bodyParser:false` by itself is a Next.js convention,
not the framework-free helper switch. The adapter leaves any lazy getter
untouched and consumes the raw event/replay stream; its equivalent-platform
replay test verifies that duplicate JSON names remain visible. Set
`NODEJS_HELPERS=0` in build/runtime configuration to prevent helper pre-buffering.
Root `env` and `build.env` remain supported legacy configuration fields and can
carry this non-secret value; deployment-specific CLI flags can also supply it.
[Helper configuration](https://vercel.com/docs/functions/runtimes/node-js/advanced-node-configuration),
[configuration fields](https://vercel.com/docs/project-configuration/vercel-json#env).

The package override pins `rpc-websockets` to **9.3.8**, with lockfile-resolved
`uuid` **11.1.1**. The unpinned 9.3.9 release requires ESM-only uuid 14 from a CJS
entry, which failed in the actual Vercel loader. The pinned version declares
uuid 11 and its dual CJS/ESM exports. The server import is tested with
`--no-experimental-require-module`; ordinary local Node 24 loading alone would
have hidden this deployment failure. Dependency manifests and the project
lockfile are the version-specific evidence.

The handler streams JSON responses larger than 1 MiB in bounded chunks while
honoring stream backpressure. This preserves the same JSON API for large public
archives and avoids relying on Vercel's 4.5 MB buffered-response limit.
[Vercel documents the streaming exception](https://vercel.com/docs/functions/limitations#request-body-size).
Live deployment verification is still required; local large-response tests are
not evidence that a particular hosted preview's streaming configuration works.

The Redis implementation uses one atomic `EVAL` for nonce consumption, source
consumption, birth registration, compare-and-swap head updates and receipt
storage. No archive or receipt is acknowledged before the persistent command
succeeds. A Redis transport failure returns 503. When its outcome is uncertain,
the client must query the same receipt or retry the same bytes and key; a 503
does not prove that the database rejected the command. Registered data has no
automatic TTL. Configure durable storage/backup and a non-evicting database
policy for the intended deployment. No cloud database was provisioned by this
implementation, and an actual Upstash connection was not available for this
validation. REST command shape is covered by tests; a live cloud smoke test
remains necessary after the owner supplies an existing database.

Registry reads deliberately use a small `EVAL` (not replica-routable `GET` or
`EVAL_RO`) to query the primary. This avoids using stale read replicas as proof
of an absent receipt or current head; [Upstash describes this primary-routing
pattern](https://upstash.com/blog/replicated-cache-backed-by-redis). The deployment
still depends on its database provider's failover/replication guarantees and is
not a globally agreed blockchain history.

Missing/partial cloud credentials, an inaccessible database or disk errors
produce real unavailability. The production path never falls back to memory or
an ephemeral SQLite file. The public health endpoint remains readable and
reports `registry.available:false`. Actual offline/public archive verification
can continue independently of registration availability.

## Real quantum source

The sole allowed QRNG endpoint is
[`https://lfdr.de/qrng_api/qrng?length=32&format=HEX`](https://lfdr.de/qrng_api/qrng?length=32&format=HEX).
[LfD's official documentation](https://www.lfdr.de/QRNG/) describes its ID Quantique
Quantis PCIe hardware and an HTTP GET API returning `length` and `qrn`. Its
documented length range is 1–2147483647 bytes; QUNORIN always requests exactly 32.
The documentation and linked institutional contact/privacy pages reviewed on
2026-12-04 did not state a request-frequency quota, availability SLA or an
explicit commercial-use license. This is not evidence of unlimited use or an
availability guarantee. Check conditions with the provider before increasing
traffic or launching a public service that depends on it.

The adapter allows one active collection per instance, uses an 8-second timeout,
rejects redirects, requires exactly 32 returned bytes, limits the response to
4 KiB, and has no random fallback or automatic retry. The registry additionally
permits at most 3 collections per client bucket/minute and 12 globally/minute.
It persists the collection before returning it. If either the real request or
the persistence fails, creation receives an explicit failure.

`collected_at` is the application's real UTC response-receipt time, not the
hardware generation time. `collection_id` is a QUNORIN collection UUID, not a supplier job
ID. `sample_digest` is SHA-256 of the raw 32 bytes. LfD supplies no device-signed
receipt in this API, so `provider_receipt` is `null`; neither the returned JSON
nor QUNORIN's later signature independently certifies the physical process.

Three live HTTPS requests successfully returned data and were saved into the
local collection registry for read-only reference specimens:

| MILONO collection ID | Application collection time (UTC) | Raw-sample SHA-256 |
| --- | --- | --- |
| `lfd:169a6356-073e-4f28-b977-adee3707fb4f` | `2026-12-03T19:34:39.250Z` | `578903f6ae30a0072bcd481f23bf9593dbc11ac1a907f25c294536c7c9fe0081` |
| `lfd:98ecd8c6-194d-4284-9e13-d4aa1ee9d686` | `2026-12-03T19:35:50.113Z` | `67284c892353343bdd399b807805fbaebdc3938e5dedff9e3686aa98cfdbc07b` |
| `lfd:5b1cc72c-4019-4af2-ae83-a046edd7b3bc` | `2026-12-03T19:35:50.865Z` | `bcb56906647443189c78e6601ed190e6c9589e86b88118377aacc6c2469137af` |

These are previously collected real samples, not newly scheduled device jobs.
Their source objects are also in `.local/reference-sources.json` for reference
archive authoring. They do not establish wallet ownership or an application
head; the reference UI must keep those statuses separate.

## Single API

Requests use `/api/quantum?op=...`. JSON responses set `Cache-Control:no-store`
and `X-Content-Type-Options:nosniff`. Errors are
`{error:{code,message}}`; no raw external responses, credentials or exceptions
are leaked. POSTs require `Content-Type:application/json`; raw JSON is checked
for duplicate names, unsafe/non-integer numbers, prototype fields, unpaired
surrogates and excessive depth before business validation.

| Method/op | Input | Successful response |
| --- | --- | --- |
| GET `health` | none | Network, actual registry availability, last source request status |
| GET `source` | none | Persisted real source object |
| GET `archive` | `id=specimen_id` | Public archive object |
| GET `head` | `id=specimen_id` | Registered head and fixed birth key fingerprint |
| GET `receipt` | `id=idempotency_key` | `{archive,head,receipt}` or explicit 404 |
| POST `challenge` | `{wallet,network,specimen_id,genesis_record_hash,public_key_fingerprint}` | Exact binding payload |
| POST `genesis` | `{record,ownership:{payload,wallet_signature,pq_signature},idempotency_key}` | `{archive,head,receipt}` |
| POST `event` | `{specimen_id,record,expected_head_hash,idempotency_key}` | `{archive,head,receipt}` |
| POST `checkpoint` | `{specimen_id,record_hash,signature,network}` | Explicit `pending` or `confirmed`; rejected evidence is 422 |
| POST `rpc` | `{method,params}` | `{result}` from controlled devnet RPC |

The 5-minute challenge binds all of: allowed application domain, purpose
`milono/ownership/v1`, `solana:devnet`, wallet address, specimen ID, signed birth
hash, public-key fingerprint, 32-byte server nonce, issued time and expiry.
Both signatures cover UTF-8 RFC 8785 canonical JSON of exactly that payload.
The PQ signature additionally uses the standard context defined by the shared
protocol. The server checks actual Ed25519 and SLH-DSA signatures, the stored
challenge, its expiry at commit, and exact correspondence with the saved source.
Successful birth atomically consumes both nonce and source collection. Historical
proof verification uses its original `registered_at`, so later challenge expiry
does not invalidate an already registered binding. No wallet-only key reset
operation exists.

Every event is independently checked against the registered birth, fixed birth
public key, actual signatures, identity/body hashes and entire linked history.
Only ACTIVE→TUN and TUN→ACTIVE transitions can register. The predecessor and
expected head must match, with sequence increasing by one. A stale or concurrent
branch receives 409 instead of silently overwriting history. Checkpoint attachment
updates preserve any concurrently accepted event and event updates preserve
concurrent attachments.

Clients must durably save the signed record and a random 16–128 character
idempotency key before submission. A successful persistent receipt identifies
the accepted signed record. The same key with the same immutable request returns
that receipt; the same key with different content is rejected with 409. Receipt
responses include the latest registered archive/head, which can have advanced
since the particular receipt's record. If a response is lost, query that key or
retry exactly the same bytes; do not re-sign or assume rollback. A 404 receipt
means no receipt was found by that read, so the client retries the original
idempotent request instead of inventing another event. Public reads do not
require a connected wallet and never overwrite client history by themselves.

## Solana evidence

RPC is restricted to `getLatestBlockhash`, `getGenesisHash`, `getBlockHeight`,
`getSignatureStatuses`, `getTransaction`, `getAccountInfo` (confirmed base64 mint
inspection), and bounded base64 `sendTransaction` with preflight enabled. There
is no airdrop, arbitrary URL, mainnet or arbitrary RPC-method proxy. A configured
RPC's real genesis hash is checked against the fixed devnet genesis hash,
including before every transaction submission.

Checkpoint registration independently obtains genesis hash, signature status
and raw transaction details. The shared Solana validator verifies successful
execution, confirmed/finalized status, matching slots, sole expected owner
signer/fee payer, exact Memo program and exact signed-record payload, plus the
actual Ed25519 signature of the transaction message. Only a supported legacy
single-Memo transaction is accepted; additional transfer/program instructions
are rejected. Missing or unconfirmed evidence stays pending. Only confirmed
evidence is persisted as a separate attachment, without changing signed records
or their hashes. This does not claim that a Solana program verified SLH-DSA.

## Cost limits and validation

Request limits: challenge/checkpoint 4 KiB, RPC 8 KiB, genesis/event 128 KiB;
public archive limit 10 MiB, 512 events and 512 checkpoint attachments. Signature
and body formats are fixed by the shared protocol. The adapter allows no more
than two simultaneous archive-verification operations per instance. Persisted
per-client minute buckets limit challenge issuance to 12, new registrations to
6, checkpoint requests to 12 and RPC requests to 100 when registry is available.
Without a registry, the RPC proxy still applies a 100/minute instance budget;
at most four RPC proxy calls run concurrently per instance. This temporary
request counter is never used as archive persistence.
Client IP bucket identifiers are hashed and kept separate from wallet records.
These bounds complement deployment-level traffic controls; no claim of a complete
abuse-protection system is made.

The conservative limits also count rejected new submissions after their
idempotency lookup; a repeated accepted request is answered before spending a
new-registration quota. Receipt/head reads remain available for reconciliation
when a write quota is exhausted. Six new registrations per client/minute means
an interactive seal/wake demonstration can legitimately hit 429; it is a retry
condition, not permission to skip saving or replace the signed bytes. Reassess
traffic budgets with the QRNG provider and database plan before wider launch.

The 128 KiB per-event request limit accommodates a 7,856-byte SLH signature in
hex, and a birth's separate wallet/PQ proof. Long archive responses are streamed;
10 MiB/512 events is a protocol ceiling, not a promise that an unconfigured
cloud plan accepts every size. The selected Redis account's request, value,
script-duration and storage quotas need a real configured-environment smoke
test. No local `redis-server` binary or configured Upstash account was available
for this run, so the Lua/REST path has review and transport-contract tests, not
a claimed live Redis execution result. SQLite persistence/CAS was actually run.

Run:

```sh
node --test tests/quantum-server*.mjs
```

Tests cover actual SLH-DSA and Ed25519 dual binding, expiry, context/address
mismatch, collection mismatch, replay, fixed birth key checks, persistent SQLite
restart, atomic competing branches, receipt recovery after a deliberately ignored
successful response, storage failure without a partial head, production missing
configuration, strict input/cost limits, the fixed QRNG adapter and RPC whitelist.
Checkpoint integration tests use real signed transaction bytes with explicitly
mocked RPC evidence to cover pending/failed/wrong-network/confirmed branches.
They do not claim a live wallet approval or live devnet transaction. Live QRNG
collection above is a separate, actual external-service observation.

Implementation references: [Node SQLite documentation](https://nodejs.org/api/sqlite.html),
[Upstash REST command-body documentation](https://upstash.com/docs/redis/features/restapi).
