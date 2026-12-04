# QUNORIN Solana ownership and checkpoints

The archive's SLH-DSA signature and its optional Solana checkpoint are separate
claims. A wallet connection does not authenticate an archive. A transaction
signature or an Explorer URL does not establish successful checkpoint execution.

## Network and dependencies

This implementation is restricted to `solana:devnet`. Before preparing a
transaction, the RPC's `getGenesisHash` result must equal
`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`. This exact value was read from
the official `https://api.devnet.solana.com` endpoint during implementation.
Explorer links always include `?cluster=devnet`. No mainnet fallback exists.

The dependency versions are locked by the project package and lockfile:

- `@solana/web3.js` 1.98.4: legacy Memo transaction construction and decoding.
- `@wallet-standard/app` 1.1.0: standard discovery, including wallets installed
  before or after the application loads.
- `@noble/curves` 2.4.0: strict Ed25519 verification of ownership messages and
  actual transaction signatures. This is separate from SLH-DSA archive signing.
- `buffer` 6.0.3: portable transaction/RPC encodings; no Node-only modules are
  imported by `dist/assets/wallet-source.mjs` or `lib/solana.mjs`.

Build the browser entry with the project's browser bundler. The source file's
bare npm imports are deliberately not loaded directly from the static server.
The implementation preserves the existing native JavaScript/Canvas stack.

## Wallet discovery and capability checks

`WalletController` in `dist/assets/wallet-source.mjs` provides:

```js
const wallet = new WalletController({
  persistCheckpoint: attempt => archiveDatabase.saveCheckpointAttempt(attempt)
});
const available = wallet.discover(); // id/name/network/capabilities descriptors
const unsubscribe = wallet.subscribe(state => renderWalletState(state));
await wallet.connect(available[0]?.id); // optional id or exact display name
const state = wallet.getState();
await wallet.disconnect();
unsubscribe();
```

Without an explicit choice, `connect()` uses the first compatible discovered
wallet. Applications can present `availableWallets` to let the user choose.
Each connection still requires the selected wallet's normal authorization.

A standard wallet must declare `solana:devnet`, standard connect/events,
`solana:signMessage`, and legacy transaction signing or standard
`solana:signAndSendTransaction`. The authorized account must separately declare
the same chain and relevant features, and its public-key bytes must match its
address. Unsupported or read-only accounts are not shown as connected signers.
An explicit `selectAccount(address)` selects among the authorized accounts.
Account removal, chain/capability loss, unregistration and disconnection invalidate
the current signing context. Late responses for an old account cannot create a
new binding or be broadcast by the app.

Wallet Standard is the first path for Phantom, OKX and MetaMask Solana. As a
compatibility path, genuine injected Solana objects in `phantom.solana`,
`okxwallet.solana`, `metamask.solana`, or a recognized Solana `window.solana`
object can provide `connect`, `signMessage` and `signTransaction`. An EVM-only
`window.ethereum`, `isMetaMask`, address string, or `request()` method does not
satisfy discovery. These injected adapters sign locally; the app submits their
signed bytes through its own verified devnet RPC. They never call the provider's
network-selected legacy `signAndSendTransaction` method.

The interface returns semantic state and English errors. UI code should render
wallet names and error text as text, not HTML, and retain the operation's captured
wallet/network even if the currently selected wallet changes during confirmation.

## Dual ownership binding

`signBinding(payload)` returns a 64-byte Ed25519 signature encoded as 128
lowercase hexadecimal characters. It signs exactly:

```text
UTF8(canonicalize(bindingPayload))
```

No prefix or digest is substituted. The PQ signer signs the same canonical bytes
using its separately specified SLH-DSA context. Before and after the wallet
request, the controller checks the fixed field set, this site's exact host,
`purpose: "milono/ownership/v1"`, network, connected address, specimen ID, genesis
hash, key fingerprint, nonce and UTC issue/expiry times. It independently checks
the returned Ed25519 signature and exact signed message. Mutated challenges,
substituted addresses, expiry while the popup is open and account changes fail.

Domain defaults to `window.location.host` (including a non-default local port).
An explicit `bindingDomain` constructor option must match the backend's controlled
`MILONO_BINDING_DOMAIN` configuration if one is used. Only a newly issued server
challenge may establish ownership; server-side nonce consumption, origin policy,
PQ verification and anti-replay checks remain required. A historical registered
binding is checked according to its recorded registration time, not resubmitted
as a new challenge.

## Exact Memo and on-chain verification

The compact Memo is the RFC 8785 ordering of this fixed object:

```json
{"record_hash":"<64 lowercase hex>","schema_version":"milono.checkpoint.v1","specimen_id":"milono:<64 lowercase hex>"}
```

It references the hash of the complete signed record, not only its unsigned
payload. The archive and SLH-DSA signature remain off-chain. Checkpoint data is an
attachment; adding it cannot change an already signed record.

`checkpoint({ specimenId, recordHash, record })` first recomputes the selected
record's canonical signed-content hash. It obtains a fresh confirmed blockhash,
its context slot and `lastValidBlockHeight`. The prepared transaction contains
exactly one instruction to the standard Memo program
`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`. The sole signer and fee payer is
the captured connected wallet, also supplied as the Memo's signer account. There
are no transfers, token approvals, authority changes or custom programs.

The preferred standard/injected sign-only path verifies the returned signature
and byte-for-byte message before submission. Wallet-added instructions, a changed
blockhash, different signer or replaced Memo are rejected before the app sends
anything. App RPC submission uses base64 encoding, enabled preflight, confirmed
preflight commitment, bounded retries and the blockhash context slot.

The application's `persistCheckpoint(attempt)` hook is awaited before app RPC
submission. The saved public attempt already contains its actual signature,
captured wallet/network/record hash and exact blockhash lifetime. A storage error
at this point prevents submission. The hook receives an independent clone and
never any signing key. The hook must resolve only after its IndexedDB transaction
has committed. It is optional for isolated tests; the product must supply it.

A standard wallet with only `solana:signAndSendTransaction` receives an explicit
`chain: "solana:devnet"`. Its output is initially pending. Legacy injected
sign-and-send methods are not used because they can select a different network.
Before opening that combined approval/submission prompt, the same awaited hook
saves an `approval_pending` intent without a signature. It cannot be marked
successful. If the page closes then, the restored intent instructs the user to
check wallet activity and blocks preparation of a replacement transaction.

Both browser and backend independently call `validateCheckpointTransaction()`
with raw `getTransaction` JSON and `getSignatureStatuses` evidence. It requires:

- The fixed devnet network and independently checked genesis hash.
- The requested signature, successful `err: null` in both evidence objects, and
  actual `confirmed` or `finalized` status (a `processed` result is pending).
- Matching transaction/status slots and available execution metadata.
- A legacy transaction containing the expected sole signer/fee payer, exactly
  one Memo instruction, and its exact canonical payload and signer account.
- A cryptographically valid Ed25519 signature by that wallet over the exact
  reconstructed transaction message.

The supported transaction shape is intentionally narrow: added transfer or
compute instructions, lookup tables and versioned transactions are not accepted
as QUNORIN checkpoints. The backend also checks that the wallet is the registered
owner and the target signed record exists in that specimen's registered history.
Only then may it append a checkpoint receipt.

## RPC interface and outcomes

The default transport is `POST /api/quantum?op=rpc` with `{method, params}`; it
expects `{result: ...}` or a structured error. No archive-supplied URL is used.
The controlled backend permits only the required devnet methods:
`getGenesisHash`, `getLatestBlockhash`, `getBlockHeight`, `sendTransaction`,
`getSignatureStatuses`, `getTransaction` and `getAccountInfo`. An explicit direct
transport is restricted to the official devnet endpoint and is not an automatic
fallback when the application's backend fails.

Checkpoint results capture `signature`, `network`, `wallet`, `specimenId`,
`recordHash`, `blockhash`, `lastValidBlockHeight` and `contextSlot` when known.
They use distinct outcomes:

| Status | Evidence |
| --- | --- |
| `approval_pending` | A standard combined sign-and-send intent was saved before the wallet prompt; no signature is known yet. |
| `pending` | Bytes were submitted or wallet returned a signature; execution is not verified. |
| `confirmed` | Exact Memo, signature, signer, network and successful confirmed/finalized execution were checked. `valid` is true only here. |
| `rejected` | Wallet rejection before submission, or definite network/payload/signer validation rejection. |
| `failed` | Definite signing/validation/preflight/execution failure. |
| `expired` | Blockhash expired before app submission, or a fresh finalized-height/history reconciliation found no execution after expiry. |
| `status_unknown` | Submission response lost, wallet sign-and-send outcome unavailable, confirmation timeout or insufficient RPC evidence. |

Expiry uses block height, never elapsed time or a slot number. After submission,
a missing signature status is reconciled with history search and transaction
lookup. The recent-window expiry classification is bounded to 300 finalized
block heights past the lifetime; an old/pruned lookup remains unknown. This is
not proof that an arbitrary RPC has retained all history. There is no automatic
resigning, replacement or transfer retry.

A pending/unknown attempt blocks preparation of a new checkpoint. The original
signature can be reconciled with `await wallet.checkCheckpoint()`, including
after wallet disconnection; this only reads chain state. If a standard
sign-and-send request lost its response before revealing a signature, the user
must first inspect the wallet's activity to identify its outcome. Failed chain
operations never modify the selected record or local public archive.

On reload, restore an unresolved IndexedDB attempt with
`wallet.restoreCheckpoint(attempt)` before enabling a new checkpoint. Restored
attempts start as `status_unknown`, including a previously stored success label;
the saved label is not fresh chain evidence. A saved signature can be passed to
`checkCheckpoint(attempt)` for independent reads. Terminal results are also
persisted with the hook. A persistence failure after verified chain execution
preserves its actual `confirmed` result and signature, with an explicit
`persistenceWarning`; it cannot undo a transaction or manufacture a failure.

Wallet prompts have a bounded timeout. A late response from a sign-only popup
cannot cause the app to send a transaction. A timed-out sign-and-send popup may
already have broadcast, so its result remains unknown rather than a false
cancellation.

## Empty CA and future configured mint

An empty CA configuration makes no mint request and supplies no fake address or
copyable empty value. `validateMintAccount({ rpc, address, network })` is available
for a future explicitly configured address. It verifies devnet genesis, a
non-executable account owned by the SPL Token or Token-2022 program, initialized
mint layout and valid Token-2022 account type/TLV boundaries. It reads exact
integer supply as a decimal string and does not assume a token account is a mint.
This is a read-only mint identity check, not token safety or value analysis.

## Verification performed and remaining live checks

Run:

```bash
node --test tests/quantum-wallet-controller.mjs tests/quantum-wallet-solana.mjs
```

The isolated tests exercise registration, EVM-only rejection, devnet/signing
capabilities, Phantom/OKX/MetaMask-shaped injected providers, canonical ownership
signatures, independent OpenSSL Ed25519 verification, account switching,
disconnection and rejection, changed transaction detection, execution failure,
expiry, lost submission responses, retained signatures, public reconciliation,
exact Memo/network/signer validation and mint layouts. Signing keys in these
tests are disposable and exist only in process memory. They are never written
to a keypair file or application configuration.

Mock RPC and provider tests establish adapter/protocol behavior, not live browser
wallet compatibility or a live devnet checkpoint. The official devnet genesis
read is the only external chain interaction performed by this module's agent.
No real user wallet was connected, no transaction was signed by a user, and no
devnet or mainnet transaction was sent during these tests. A real extension
approval flow and funded disposable devnet transaction remain separate live
acceptance checks; missing test SOL must not be replaced by a simulated success.

Primary interface references:
[Wallet Standard](https://wallet-standard.github.io/wallet-standard/),
[Phantom Solana connection](https://docs.phantom.com/solana/establishing-a-connection),
[Solana getTransaction](https://solana.com/docs/rpc/http/gettransaction),
[signature statuses](https://solana.com/docs/rpc/http/getsignaturestatuses), and
[confirmation and expiry](https://solana.com/developers/cookbook/transactions/confirmation).
