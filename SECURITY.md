# QUNORIN Security

## Experimental Status

QUNORIN is experimental software. The current repository implements browser/Worker cryptography, a durable application registry and optional Solana devnet checkpoints. It is not an independently audited or FIPS-validated key-management system.

Do not use the interface to custody significant funds, production credentials, sensitive identity material, or any private key whose compromise would cause harm.

## Current Security Boundary

The current application:

- derives public bodies from recorded 32-byte source samples using a fixed HKDF profile;
- uses independent SLH-DSA keys held by a Worker while unlocked;
- persists only encrypted key backups in the existing IndexedDB namespace;
- strictly verifies public imports, record ancestry and matching-key restoration;
- uses SQLite locally and configured durable Redis for hosted registration;
- verifies separate Solana wallet ownership and optional devnet Memo evidence.

Offline signature validity, source provenance, device read-back, latest application registration and fresh chain confirmation are different claims. Reference specimens are read-only; a public file does not restore signing authority. Imported chain attachments require independent RPC verification before fresh confirmation. The brand change preserves all existing protocol and storage identifiers.

## Secrets

Never commit:

- private keys;
- wallet seeds or mnemonic phrases;
- API keys;
- database credentials;
- deployment tokens;
- RPC credentials;
- environment files;
- certificates or signing keys;
- browser exports or credential stores.

The repository ignores common secret file formats, but ignore rules are not a security control. Inspect staged content and history before every publication.

If a secret enters Git history, stop. Removing the visible file is insufficient. Revoke or rotate the credential first, then rewrite the affected history before publishing.

## Threat Model

The public source body is independent from the secret signing key. Reviews must account for:

- substrate theft or unauthorized signing;
- side-channel leakage during body derivation;
- weak entropy at genesis;
- domain-separation failure;
- ambiguous or non-canonical serialization;
- transition replay;
- ancestry substitution or truncation;
- commitment collision or equivocation;
- rollback after cryptobiosis;
- false provenance in user interfaces;
- compromised external providers;
- denial of access to reconstruction material.

## Cryptographic Implementation

Cryptographic changes must:

- use reviewed, maintained libraries;
- publish a versioned cryptographic profile;
- use explicit domain separators;
- define canonical encodings;
- include deterministic non-secret test vectors;
- fail closed on unsupported versions;
- keep private material outside the browser UI;
- undergo independent review before production use.

Custom cryptographic primitives are out of scope.

## Reporting a Vulnerability

Do not open a public issue containing exploit details, private keys, credentials, or information that would put users at risk.

Use [GitHub private vulnerability reporting](https://github.com/theovarne/morva/security/advisories/new) when available. If the private reporting form is unavailable to your account, withhold sensitive details until a project-controlled private channel is available.

This repository does not publish a personal email address as a security contact.

## Supported Versions

Release/deployment status belongs to the dated evidence and actual health checks. Security fixes target the latest implementation without a published long-term support or backport guarantee.
