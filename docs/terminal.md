# QUNORIN Lab Terminal

The parser in [ui-source.mjs](../dist/assets/ui-source.mjs) calls the same archive-controller operations and capability checks as the buttons. It is a browser command interface, not a shell, AI chat or arbitrary RPC console. Input is trimmed and lowercased. Passwords belong only in the encrypted-key dialog; unknown input is not echoed verbatim.

| Command | Actual result |
| --- | --- |
| `help` | Implemented command list |
| `status` | Selected archive type, actual specimen ID, committed state, signed-event count, lock state and Solana devnet |
| `inspect source` | Public GENESIS source object |
| `inspect identity` | Actual specimen ID, birth public key and genesis hash |
| `inspect body` | Reproduced public body data |
| `inspect history` | Signed-record sequence, type and hash |
| `create` | Wallet guidance or the actual creation/backup dialog; requires available registry before creation |
| `seal` / `enter tun` | Sign and register ACTIVE → TUN when the matching key and current head allow it |
| `wake` | Sign and register TUN → ACTIVE under the same checks |
| `verify` | Local signature/history verification; registry and chain results stay separate |
| `export` | Download the public archive, never a signing key |
| `connect` | Open the supported Solana wallet connection flow |
| `latest` | Query the selected specimen's actual application registration |
| `retry` | Reconcile a saved submission by its original receipt, then retry identical bytes/key if required |
| `anchor` | Request the existing optional devnet checkpoint flow; requires the registered owner, an unlocked matching key and a fresh synchronized head |
| `lock` | Discard the active Worker key handle |

The prompt is `qunorin@archive:~$`. `inspect identity` can legitimately return a `milono:<64 lowercase hex>` identifier: that is the real v1 identity namespace, not a display alias to rename. Protocol fields and historical signed domains remain unchanged.

References and public imports are read-only. A public file or wallet connection does not unlock the specimen signing key. Restore and unlock a matching encrypted backup through My Archive; the client then synchronizes its registered head. Pending or uncertain submissions block another signed event until reconciled. No Terminal command bypasses these checks.

Current commands do not include the former simulation's stress/risk procedures or illustrative DIDs. See [identity](identity.md), [protocol](quantum-protocol.md), [lifecycle behavior](refinement-lifecycle.md) and [brand/domain migration](qunorin-migration.md).
