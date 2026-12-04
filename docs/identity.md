# QUNORIN identity and continuity

QUNORIN separates a reproducible public body from the secret authority that signs its history. This implemented archive model replaces the earlier proposed coupling `W = HKDF(sk)`; that earlier research material remains in Git history.

## Public body and fixed individual

A real 32-byte public source sample is expanded with the fixed Body Schema v1 HKDF-SHA-256 profile into 256 public bytes. Anyone with the public archive can reproduce its genome and body digest. This does not disclose a signing key or create additional independent entropy.

The specimen's independent SLH-DSA key and separate securely random creation nonce define the identifier:

```text
specimen_id = "milono:" + SHA256(UTF8(JCS({
  domain:"milono/specimen/v1",
  algorithm:"SLH-DSA-SHA2-128s",
  public_key,
  creation_nonce
})))
```

Its fixed public-key fingerprint is SHA-256 of the raw 32-byte public key. The signed GENESIS record binds that identity, key, source and public body. Equal visible bodies or equal source samples do not automatically mean equal individuals. Copying a public archive reproduces its display and verification material; it does not grant signing authority.

## What establishes continuity

An accepted archive requires reproducible body data, recomputed identity and record hashes, the fixed birth public key, valid SLH-DSA signatures, and an unbroken sequence/predecessor/genesis/state/time chain. Known identity additionally requires comparison with an expected genesis hash, public key, specimen ID or trusted registered counterpart. Replacing a whole archive/key/history with another self-consistent individual cannot authenticate it as the original.

A signature key can theoretically sign conflicting successors. The application registry therefore separately enforces atomic compare-and-swap against its current head and stores durable idempotent receipts. Signature-valid historical copies can still be older than the latest registered archive. The application registry is not global blockchain consensus.

## Wallet association and Solana

A Solana address alone is not ownership evidence. A one-time server challenge binds domain, purpose, devnet, wallet, specimen, signed birth hash, key fingerprint and issue/expiry times. The wallet and specimen sign the same canonical message. The backend validates both signatures and consumes the challenge only on a successful durable birth registration.

An optional confirmed devnet Memo attaches a selected signed-record hash to a successful transaction by the registered owner. It does not replace the birth key, make the public body private, or mean that Solana verified SLH-DSA. Imported receipts remain unconfirmed until independent RPC checking.

## Dormancy, restoration and lost keys

GENESIS starts ACTIVE. A registered signed TUN event seals the snapshot; a registered signed WAKE event returns it to ACTIVE. Posture and animation can vary while public birth parameters and the signing key remain fixed. A failed import or tampering experiment affects only the candidate copy and does not permanently kill the valid individual.

The Public Archive is shareable verification material. The Encrypted Key Backup restores signing authority only with the correct password and a key that regenerates the exact genesis public key. The client synchronizes the registered head before creating a successor. Wallet login and public files cannot replace a missing specimen secret key.

First-version keys are fixed. There is no wallet-based key reset, rotation or recovery from lost secret material. If both the usable local key and encrypted backup are lost, public history remains viewable/verifiable but new authorized records cannot be signed. Private material is never part of a public export or backend record.

## Evidence limits

A real acquisition record identifies the saved provider response and application time; without a supplier device signature it does not independently establish the physical quantum process. SLH-DSA authenticates signed content and key association, not permanent storage or chain finality. Local read-back, current application registration and confirmed Solana checkpoints have different evidence and must be displayed separately.

Reference Specimens use real previously acquired public samples and signed histories but are explicitly read-only and do not claim the visitor's wallet, application registration or a chain checkpoint.

See [exact protocol and vectors](quantum-protocol.md), [record overview](../PROTOCOL.md), [backend registration](quantum-server.md), [wallet integration](quantum-wallet.md) and [architecture](../ARCHITECTURE.md).
