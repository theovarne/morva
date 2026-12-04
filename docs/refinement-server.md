# Registration infrastructure refinement — 2026-12-04

## Observed cause

The production deployment `dpl_6yg2veZLCmdviCccxJRJKKz9atS1` was checked with
`Origin: https://milono.xyz` and without acquiring samples or creating records:

- `GET /api/quantum?op=health`: HTTP 200, `registry.available:false`.
- `POST /api/quantum?op=challenge` with `{}`: HTTP 503, `REGISTRY_UNAVAILABLE`.
- Runtime request logs confirmed that POST 503 and contained no exception text.

The CLI resolved the exact project `zs2/milno-restored`, ID
`prj_doRRorxFzjH1BVO6Htk42WFFcyZo`, with root `.` and Node 24.x. Both Production
and Preview project-variable lists were empty, and no Marketplace resource was
connected to the project. This establishes missing persistent-registry
configuration as the observed blocker, rather than evidence of a failed known
Redis connection. Deployment-inline origin settings and Vercel system variables
are separate from the project-variable lists.

The source's `available:false, checked_at:null` meant it had not been requested
by that instance. It was not evidence of an LfD outage: source acquisition stops
before contacting the provider when its collection cannot be persisted.

## Safe diagnostics

The API now adds `registry.reason_code` to health and `error.reason_code` to
registry 503 responses. Existing `available`, business messages, HTTP statuses
and `REGISTRY_UNAVAILABLE` error code remain compatible. Codes are fixed public
identifiers; they never contain variable names, endpoint URLs or provider errors.

| Reason | Meaning |
| --- | --- |
| `REGISTRY_AVAILABLE` | The configured store answered the live health check |
| `REGISTRY_CONFIG_MISSING` | No complete supported cloud configuration exists on Vercel/production |
| `REGISTRY_CONFIG_INCOMPLETE` | One member of a configured REST pair is missing |
| `REGISTRY_CONFIG_INVALID` | Endpoint configuration is malformed or not acceptable HTTPS |
| `REGISTRY_UNREACHABLE` | Network, timeout, unavailable upstream or unusable response |
| `REGISTRY_AUTH_FAILED` | Storage HTTP 401/403 |
| `REGISTRY_RATE_LIMITED` | Storage HTTP 429 |
| `REGISTRY_COMMAND_FAILED` | Storage rejected the command or response envelope |
| `REGISTRY_INITIALIZATION_FAILED` | Other store initialization failure, including local disk setup |

Initialization logs contain only `{event,reason_code}`. Arbitrary exceptions and
credential-bearing responses are not logged or returned. A failed health check
does not silently switch databases, and health can recover after the real store
recovers. PING availability is not proof that a full signed registration has
already succeeded; that needs the actual application submission flow.

## Provider-managed environment injection

Two complete REST pairs are supported, in this order:

1. `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for a direct integration.
2. `KV_REST_API_URL` and `KV_REST_API_TOKEN` for the Vercel Marketplace product.

The Marketplace's published guide names the second pair. Credentials stay in
the provider → Vercel connection and are not read, copied into chat, or pulled
to a local file. A partial higher-priority pair is rejected; members of different
pairs are never mixed. `KV_REST_API_READ_ONLY_TOKEN`, TCP URLs and arbitrary
browser-supplied endpoints are not used for registry writes.

SQLite remains the local development store when no cloud pair is configured.
Vercel/production still fails with 503 rather than using memory or ephemeral
SQLite. The existing SQLite table, Redis keys, archive schemas, CAS rules,
challenge/source consumption and idempotency receipts are unchanged.

## One approved free Preview resource

The team already had a completed Upstash Marketplace installation
`icfg_nGCjewxfQLC3xjVgYKbSn4nY`, but no Upstash resource. A read-only billing-plan
query for that installation returned plan `free`, no payment method required,
and zero preauthorization. After the root agent approved the exact operation,
one resource was created:

| Property | Verified metadata |
| --- | --- |
| Resource | `store_jRoAczhJDqA0krWF` |
| Name | `milono-quantum-preview-20261204` |
| Product | `upstash/upstash-kv` |
| Status / ownership | `available` / `owned` |
| Billing plan | `free` / `Free` / resource subscription |
| Payment method required | `false` |
| Preauthorization | `0` |
| Primary region | `iad1` |
| Read regions | none |
| Eviction | `false` |
| Automatic upgrade | `false` |
| Prod Pack | `false` |
| Project connection | `milno-restored`, Preview only |

The operation explicitly used `--plan free`, `--environment preview`,
`--no-env-pull`, `--no-claim`, the existing installation ID and the exact linked
project. No paid plan, payment method, upgrade, policy-acceptance command or
production deployment was requested. No second resource was created.

Post-operation environment **metadata only** showed these five encrypted names,
all targeted solely to Preview: `KV_URL`, `KV_REST_API_READ_ONLY_TOKEN`,
`KV_REST_API_URL`, `KV_REST_API_TOKEN`, `REDIS_URL`. The Production project-variable
list remained empty. Resource metadata independently confirmed the free plan
and disabled eviction/upgrade/Prod Pack settings. No secret-value endpoint was
called and no environment pull was executed.

The listed free allowance is 250 MB and 500,000 commands/month, one free database
per account. It is a bounded prototype allowance, not a production SLA. The
provider's request/value/script limits still apply to large archives. Reaching a
limit must reject work rather than evict accepted history or activate billing.

## First cloud application check and serialization fix

The first isolated Preview reached `REGISTRY_AVAILABLE`, collected one real LfD
source, issued a challenge and accepted one dual-signed QA birth. Independent
verification immediately rejected the returned archive: the Lua provider's
`cjson` round trip dropped `previous_record_hash:null`,
`genesis_record_hash:null` and `provider_receipt:null`. A fresh public archive
read confirmed the same stored damage. No TUN, WAKE or chain operation followed
that failure. The original failed report and public request/archive evidence
are retained under `outputs/refinement-20261204/cloud-initial-*` and
`cloud-archive-persisted-broken.json` in the chat workspace.

The Redis store now uses an internal `milono.redis.specimen.v2` envelope. It
keeps the signed archive JSON and each checkpoint's JSON as opaque strings;
Lua decodes only transaction metadata. Event CAS still merges the current
stored checkpoint strings rather than stale incoming attachments. Limits count
the public archive's actual JSON bytes, not its escaped storage representation.
Idempotent duplicates return the original stored specimen/receipt strings.
Existing plain JSON specimens remain readable; successful writes migrate their
archive and checkpoint tokens without decoding signed values through `cjson`.
This does not add missing fields to a previously damaged archive, change a
signature or alter the public archive schema or Redis key namespace.

A local Lua VM ran the actual production commit script with a deliberately
lossy provider-style `cjson` fixture. It passed real SLH signature verification,
legacy read/migration, null/array/integer preservation, idempotent raw reads,
current attachment merge, CAS conflict and rejection of the previously damaged
shape. This fixture is evidence about the codec and Lua logic; a new live
Preview lifecycle must pass before cloud registration is declared complete.

## Remaining application check

The root agent owns the next Preview deployment. New environment injection does
not change the already running production deployment, and no deployment was
performed by this refinement task. Give Preview a distinct non-secret
`MILONO_REDIS_PREFIX` if it may ever share an account/resource with production.

After deploying the owned code to Preview, check health for
`REGISTRY_AVAILABLE`, then exercise the real signed submission/receipt/head flow
through that deployed API. Do not extract the cloud token for local tests. At
this handoff, the resource and Preview connection are verified; live application
CAS, QRNG collection persistence and restart/retry against this new cloud
resource are not yet claimed. Production registration remains unavailable until
the owner separately authorizes an appropriate production connection/deployment.

## Validation

`node --test tests/quantum-server*.mjs` passed 22 tests. Coverage includes the
new diagnostic distinctions, exception/credential redaction, provider-pair
selection without mixing, outage/recovery, plus the existing actual SLH/Ed25519
registration, SQLite restart, CAS/idempotency, input limits and temporary local
HTTP routing checks and a regression for lossy provider serialization. One real
source and one isolated Preview QA birth were created in the first cloud check;
no production record or chain transaction was created.

Primary references:
[Vercel Marketplace Upstash](https://vercel.com/marketplace/upstash/upstash-kv),
[Vercel billing-plan API](https://vercel.com/docs/rest-api/integrations/list-integration-billing-plans),
[Upstash Vercel integration](https://upstash.com/docs/redis/howto/vercelintegration),
[Upstash pricing](https://upstash.com/pricing/redis).
