// Wallet/RPC doubles are confined to this test file; no extension is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify as verifyEd25519 } from 'node:crypto';
import { Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { canonicalize, sha256Hex } from '../lib/protocol.mjs';
import { WalletController } from '../dist/assets/wallet-source.mjs';
import { NETWORK, DEVNET_GENESIS_HASH, encodeBase58, hexToBytes } from '../lib/solana.mjs';

const encoder = new TextEncoder();
const specimenId = 'milono:' + '34'.repeat(32);
const blockhash = Keypair.generate().publicKey.toBase58();
const walletA = Keypair.generate();
const walletB = Keypair.generate();
const address = key => key.publicKey.toBase58();

function registry(initial = []) {
  const wallets = [...initial]; const listeners = new Map();
  return {
    get: () => [...wallets],
    on: (event, listener) => { const set = listeners.get(event) ?? new Set(); listeners.set(event, set); set.add(listener); return () => set.delete(listener); },
    register: wallet => { wallets.push(wallet); for (const listener of listeners.get('register') ?? []) listener(wallet); },
    unregister: wallet => { wallets.splice(wallets.indexOf(wallet), 1); for (const listener of listeners.get('unregister') ?? []) listener(wallet); }
  };
}

function account(key, chains = [NETWORK]) {
  return { address: address(key), publicKey: key.publicKey.toBytes(), chains, features: ['solana:signMessage', 'solana:signTransaction', 'solana:signAndSendTransaction'] };
}

function standardWallet({ name = 'Phantom', key = walletA, chains = [NETWORK], sendOnly = false, signMessage, signTransaction, signAndSendTransaction } = {}) {
  const listeners = new Set(); const calls = [];
  const result = {
    version: '1.0.0', name, icon: 'data:image/svg+xml;base64,', chains,
    accounts: [account(key, chains)],
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: result.accounts }) },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => result.changeAccounts([]) },
      'standard:events': { version: '1.0.0', on: (event, listener) => { assert.equal(event, 'change'); listeners.add(listener); return () => listeners.delete(listener); } },
      'solana:signMessage': { version: '1.0.0', signMessage: async input => {
        calls.push({ method: 'signMessage', input });
        if (signMessage) return signMessage(input);
        return [{ signedMessage: input.message, signature: ed25519.sign(input.message, key.secretKey.slice(0, 32)) }];
      } },
      'solana:signAndSendTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signAndSendTransaction: async input => {
        calls.push({ method: 'signAndSendTransaction', input });
        return signAndSendTransaction(input);
      } }
    },
    changeAccounts: accounts => { result.accounts = accounts; for (const listener of listeners) listener({ accounts }); },
    calls
  };
  if (!sendOnly) result.features['solana:signTransaction'] = { version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signTransaction: async input => {
    calls.push({ method: 'signTransaction', input });
    if (signTransaction) return signTransaction(input);
    const transaction = Transaction.from(input.transaction); transaction.sign(key);
    return [{ signedTransaction: new Uint8Array(transaction.serialize()) }];
  } };
  return result;
}

function binding(key = walletA, changes = {}) {
  const now = Date.now();
  return { domain: 'archive.example', purpose: 'milono/ownership/v1', network: NETWORK, wallet: address(key), specimen_id: specimenId, genesis_record_hash: '45'.repeat(32), public_key_fingerprint: '67'.repeat(32), nonce: '89'.repeat(32), issued_at: new Date(now - 1000).toISOString(), expires_at: new Date(now + 60000).toISOString(), ...changes };
}

async function signedRecord() {
  // This is a controller test fixture, not a claim of valid PQ evidence.
  // Backend/protocol tests independently require a real SLH-DSA signature.
  const record = { payload: { specimen_id: specimenId }, envelope: { algorithm: 'test-double', signature: 'test-only' } };
  record.record_hash = await sha256Hex(canonicalize(record));
  return record;
}

function rpcFixture({ genesis = DEVNET_GENESIS_HASH, height = 150, status = 'confirmed', sendError, mutateEvidence } = {}) {
  let signed;
  const calls = [];
  const api = {
    calls,
    setSigned: value => { signed = value; },
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === 'getGenesisHash') return genesis;
      if (method === 'getLatestBlockhash') return { context: { slot: 155 }, value: { blockhash, lastValidBlockHeight: 200 } };
      if (method === 'getBlockHeight') return height;
      if (method === 'sendTransaction') {
        signed = Transaction.from(Buffer.from(params[0], 'base64'));
        if (sendError) throw sendError;
        return encodeBase58(new Uint8Array(signed.signature));
      }
      if (method === 'getSignatureStatuses') return { value: [status === null ? null : { slot: 160, confirmationStatus: status, err: status === 'failed' ? 'InstructionError' : null }] };
      if (method === 'getTransaction') {
        if (!signed || status === null) return null;
        const message = signed.compileMessage();
        const evidence = { version: 'legacy', slot: 160, blockTime: 1733400000, meta: { err: null }, transaction: {
          signatures: [encodeBase58(new Uint8Array(signed.signature))], message: { header: message.header, accountKeys: message.accountKeys.map(key => key.toBase58()), recentBlockhash: message.recentBlockhash, instructions: message.instructions }
        } };
        mutateEvidence?.(evidence);
        return evidence;
      }
      throw new Error('Unexpected test RPC call: ' + method);
    }
  };
  return api;
}

function controller(wallet, options = {}) {
  const r = registry(wallet ? [wallet] : []);
  const rpc = rpcFixture();
  return { registry: r, transport: rpc, controller: new WalletController({ registry: r, rpc: rpc.rpc, bindingDomain: 'archive.example', ...options }) };
}

test('Wallet Standard discovers register/unregister and rejects EVM-only or wrong-network objects', async () => {
  const r = registry();
  const c = new WalletController({ registry: r, rpc: async () => {}, window: { ethereum: { isMetaMask: true, request: async () => [address(walletA)] } } });
  assert.deepEqual(c.discover(), []);
  await assert.rejects(() => c.connect(), error => error.code === 'wallet_unavailable');
  r.register(standardWallet({ chains: ['solana:mainnet'] }));
  assert.equal(c.discover().length, 0);
  const wallet = standardWallet({ name: 'MetaMask' }); r.register(wallet);
  assert.equal(c.getState().availableWallets[0].name, 'MetaMask');
  assert.equal(c.getState().connected, false);
  await c.connect('MetaMask');
  assert.equal(c.getState().address, address(walletA));
  r.unregister(wallet);
  assert.equal(c.getState().connected, false);
  c.dispose();
});

test('read-only, non-devnet or non-signing accounts cannot establish a connection', async () => {
  for (const mutate of [wallet => wallet.accounts[0].features = [], wallet => wallet.accounts[0].chains = ['solana:mainnet'], wallet => wallet.accounts[0].publicKey = walletB.publicKey.toBytes()]) {
    const wallet = standardWallet(); mutate(wallet);
    const { controller: c } = controller(wallet);
    await assert.rejects(() => c.connect(), error => error.code === 'unsupported_account');
    assert.equal(c.getState().connected, false);
    c.dispose();
  }
});

test('binding signs the same canonical UTF-8 bytes as PQ binding, with independent Ed25519 verification', async () => {
  const wallet = standardWallet(); const { controller: c } = controller(wallet);
  await c.connect();
  const payload = binding();
  const signature = await c.signBinding(payload);
  assert.equal(signature.length, 128);
  assert.deepEqual(wallet.calls[0].input.message, encoder.encode(canonicalize(payload)));
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(walletA.publicKey.toBytes())]), format: 'der', type: 'spki' });
  assert.equal(verifyEd25519(null, encoder.encode(canonicalize(payload)), publicKey, Buffer.from(hexToBytes(signature, 64))), true);
  c.dispose();
});

test('binding refuses substituted site/wallet/network, expiry, altered message and forged signature', async () => {
  const wallet = standardWallet(); const { controller: c } = controller(wallet); await c.connect();
  for (const changes of [{ domain: 'phishing.example' }, { wallet: address(walletB) }, { network: 'solana:mainnet' }, { purpose: 'another-purpose' }, { expires_at: new Date(Date.now() - 1).toISOString() }]) {
    await assert.rejects(() => c.signBinding(binding(walletA, changes)));
  }
  assert.equal(wallet.calls.length, 0);
  c.dispose();
  for (const signMessage of [
    async input => [{ signedMessage: encoder.encode('prefix:' + canonicalize(binding())), signature: ed25519.sign(input.message, walletA.secretKey.slice(0, 32)) }],
    async input => { input.message[0] ^= 1; return [{ signedMessage: input.message, signature: ed25519.sign(input.message, walletA.secretKey.slice(0, 32)) }]; },
    async input => [{ signedMessage: input.message, signature: ed25519.sign(input.message, walletB.secretKey.slice(0, 32)) }]
  ]) {
    const state = controller(standardWallet({ signMessage })); await state.controller.connect();
    await assert.rejects(() => state.controller.signBinding(binding()));
    state.controller.dispose();
  }
});

test('a challenge that expires while awaiting wallet approval is rejected', async () => {
  let clock = Date.now(); let respond;
  const wallet = standardWallet({ signMessage: input => new Promise(resolve => { respond = () => resolve([{ signedMessage: input.message, signature: ed25519.sign(input.message, walletA.secretKey.slice(0, 32)) }]); }) });
  const { controller: c } = controller(wallet, { now: () => clock }); await c.connect();
  const payload = binding();
  const pending = c.signBinding(payload); await Promise.resolve();
  clock = Date.parse(payload.expires_at) + 1; respond();
  await assert.rejects(() => pending, error => error.code === 'challenge_expired');
  c.dispose();
});

test('account switch and disconnect invalidate outstanding binding requests', async () => {
  for (const disconnect of [false, true]) {
    let respond;
    const wallet = standardWallet({ signMessage: input => new Promise(resolve => { respond = () => resolve([{ signedMessage: input.message, signature: ed25519.sign(input.message, walletA.secretKey.slice(0, 32)) }]); }) });
    const { controller: c } = controller(wallet); await c.connect();
    const pending = c.signBinding(binding());
    await Promise.resolve();
    wallet.changeAccounts(disconnect ? [] : [account(walletB)]);
    respond();
    await assert.rejects(() => pending, error => error.code === 'wallet_changed');
    assert.equal(c.getState().address, disconnect ? null : address(walletB));
    c.dispose();
  }
});

test('rejecting connection or message signing keeps an accurate canceled state', async () => {
  const wallet = standardWallet({ signMessage: async () => { throw { code: 4001, message: 'User rejected' }; } });
  const { controller: c } = controller(wallet); await c.connect();
  await assert.rejects(() => c.signBinding(binding()));
  assert.equal(c.getState().error.code, 'rejected');
  assert.equal(c.getState().connected, true);
  c.dispose();
  const rejected = standardWallet(); rejected.features['standard:connect'].connect = async () => { throw { code: 4001, message: 'User rejected' }; };
  const second = controller(rejected).controller;
  await assert.rejects(() => second.connect());
  assert.equal(second.getState().status, 'rejected');
  second.dispose();
});

test('disconnecting during connect does not reconnect when an old popup responds', async () => {
  const wallet = standardWallet(); let respond;
  wallet.features['standard:connect'].connect = () => new Promise(resolve => { respond = () => resolve({ accounts: wallet.accounts }); });
  const { controller: c } = controller(wallet);
  const connecting = c.connect(); await Promise.resolve();
  await c.disconnect(); respond();
  await assert.rejects(() => connecting, error => error.code === 'wallet_changed');
  assert.equal(c.getState().connected, false);
  c.dispose();
});

test('Phantom and OKX genuine injected Solana providers can connect, switch, sign and disconnect', async () => {
  for (const name of ['Phantom', 'OKX', 'MetaMask']) {
    const listeners = new Map();
    const provider = {
      publicKey: walletA.publicKey,
      connect: async () => ({ publicKey: provider.publicKey }),
      disconnect: async () => {},
      on: (event, listener) => listeners.set(event, listener),
      off: event => listeners.delete(event),
      signMessage: async message => ({ publicKey: walletA.publicKey, signature: ed25519.sign(message, walletA.secretKey.slice(0, 32)) }),
      signTransaction: async transaction => { transaction.sign(walletA); return transaction; }
    };
    const window = name === 'Phantom' ? { phantom: { solana: provider } } : name === 'OKX' ? { okxwallet: { solana: provider } } : { metamask: { solana: provider } };
    const c = new WalletController({ registry: registry(), rpc: rpcFixture().rpc, window, bindingDomain: 'archive.example' });
    assert.equal(c.discover()[0].name, name);
    await c.connect(); assert.equal((await c.signBinding(binding())).length, 128);
    provider.publicKey = walletB.publicKey; listeners.get('accountChanged')(walletB.publicKey);
    assert.equal(c.getState().address, address(walletB));
    await c.disconnect(); assert.equal(c.getState().connected, false);
    assert.equal(listeners.size, 0); c.dispose();
  }
});

test('checkpoint signs exact Memo, submits only to verified devnet and confirms actual evidence', async () => {
  const wallet = standardWallet(); const transport = rpcFixture();
  const { controller: c } = controller(wallet, { rpc: transport.rpc }); await c.connect();
  const record = await signedRecord(); const before = canonicalize(record);
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.status, 'confirmed'); assert.equal(result.valid, true);
  assert.equal(result.wallet, address(walletA)); assert.equal(result.network, NETWORK);
  assert.equal(canonicalize(record), before);
  const request = wallet.calls.find(call => call.method === 'signTransaction');
  assert.equal(request.input.chain, NETWORK);
  const submission = transport.calls.find(call => call.method === 'sendTransaction');
  assert.equal(submission.params[1].skipPreflight, false);
  assert.equal(submission.params[1].preflightCommitment, 'confirmed');
  c.dispose();
});

test('RPC network mismatch prevents a wallet transaction prompt entirely', async () => {
  const wallet = standardWallet(); const { controller: c } = controller(wallet, { rpc: rpcFixture({ genesis: 'mainnet' }).rpc }); await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.valid, false); assert.equal(wallet.calls.length, 0);
  c.dispose();
});

test('wallet-added transfer and signer substitution are detected before RPC submission', async () => {
  const wallet = standardWallet({ signTransaction: async input => {
    const transaction = Transaction.from(input.transaction);
    transaction.add(SystemProgram.transfer({ fromPubkey: walletA.publicKey, toPubkey: walletB.publicKey, lamports: 1 }));
    transaction.sign(walletA);
    return [{ signedTransaction: new Uint8Array(transaction.serialize()) }];
  } });
  const transport = rpcFixture(); const { controller: c } = controller(wallet, { rpc: transport.rpc }); await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.status, 'failed'); assert.equal(result.submitted, false);
  assert.match(result.reason, /changed/);
  assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
  c.dispose();
});

test('legacy provider in-place transaction mutation cannot redefine the approved message', async () => {
  const provider = {
    publicKey: walletA.publicKey,
    connect: async () => ({ publicKey: walletA.publicKey }),
    signMessage: async message => ({ signature: ed25519.sign(message, walletA.secretKey.slice(0, 32)) }),
    signTransaction: async transaction => {
      transaction.add(SystemProgram.transfer({ fromPubkey: walletA.publicKey, toPubkey: walletB.publicKey, lamports: 1 }));
      transaction.sign(walletA);
      return transaction;
    }
  };
  const transport = rpcFixture();
  const c = new WalletController({ registry: registry(), rpc: transport.rpc, window: { phantom: { solana: provider } } });
  await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /changed/);
  assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
  c.dispose();
});

test('checkpoint rejection and expiry never create a confirmed checkpoint or mutate the record', async () => {
  for (const mode of ['reject', 'expired', 'execution-failed']) {
    const wallet = standardWallet(mode === 'reject' ? { signTransaction: async () => { throw { code: 4001, message: 'User rejected' }; } } : {});
    const transport = rpcFixture(mode === 'expired' ? { height: 201 } : mode === 'execution-failed' ? { status: 'failed' } : {});
    const { controller: c } = controller(wallet, { rpc: transport.rpc }); await c.connect();
    const record = await signedRecord(); const before = canonicalize(record);
    const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
    assert.equal(result.status, mode === 'reject' ? 'rejected' : mode === 'expired' ? 'expired' : 'failed');
    assert.equal(result.valid, false); assert.equal(canonicalize(record), before);
    if (mode !== 'execution-failed') assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
    c.dispose();
  }
});

test('lost submission response retains original signature and blocks duplicate checkpoint creation', async () => {
  const transport = rpcFixture({ sendError: new Error('network response lost') });
  const { controller: c } = controller(standardWallet(), { rpc: transport.rpc }); await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.status, 'status_unknown'); assert.equal(result.submitted, null);
  assert.ok(result.signature);
  await assert.rejects(() => c.checkpoint({ specimenId, recordHash: record.record_hash, record }), error => error.code === 'checkpoint_pending');
  // Public reconciliation needs no active wallet and performs no second send.
  await c.disconnect();
  const recovered = await c.checkCheckpoint();
  assert.equal(recovered.status, 'confirmed');
  assert.equal(recovered.signature, result.signature);
  assert.equal(transport.calls.filter(call => call.method === 'sendTransaction').length, 1);
  c.dispose();
});

test('Wallet Standard signAndSend receives explicit devnet and verifies its receipt; failures stay unknown', async () => {
  for (const mode of ['success', 'lost-response', 'malformed-response']) {
    const transport = rpcFixture();
    const wallet = standardWallet({ sendOnly: true, signAndSendTransaction: async input => {
      assert.equal(input.chain, NETWORK);
      const transaction = Transaction.from(input.transaction); transaction.sign(walletA); transport.setSigned(transaction);
      if (mode === 'lost-response') throw new Error('submission response lost');
      if (mode === 'malformed-response') return [{ signature: new Uint8Array(3) }];
      return [{ signature: new Uint8Array(transaction.signature) }];
    } });
    const { controller: c } = controller(wallet, { rpc: transport.rpc }); await c.connect();
    const record = await signedRecord();
    const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
    assert.equal(result.status, mode === 'success' ? 'confirmed' : 'status_unknown');
    assert.equal(result.valid, mode === 'success');
    assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
    c.dispose();
  }
});

test('wallet prompt timeout is explicit; no transaction is silently rebuilt or submitted', async () => {
  const wallet = standardWallet({ signTransaction: () => new Promise(() => {}) });
  const transport = rpcFixture(); const { controller: c } = controller(wallet, { rpc: transport.rpc, walletRequestTimeoutMs: 5 }); await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.valid, false); assert.equal(result.submitted, false);
  assert.match(result.reason, /timed out/);
  assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
  c.dispose();
});

test('sign-only checkpoint waits for durable signature/lifetime persistence before RPC submission', async () => {
  const transport = rpcFixture(); const saved = [];
  let entered; let release;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const { controller: c } = controller(standardWallet(), { rpc: transport.rpc, persistCheckpoint: async attempt => {
    saved.push(structuredClone(attempt));
    if (attempt.status === 'pending' && attempt.submitted === false) { entered(); await gate; }
  } });
  await c.connect();
  const record = await signedRecord();
  const operation = c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  await enteredPromise;
  assert.ok(saved[0].signature);
  assert.equal(saved[0].lastValidBlockHeight, 200);
  assert.equal(saved[0].recordHash, record.record_hash);
  assert.equal(saved[0].wallet, address(walletA));
  assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
  release();
  const result = await operation;
  assert.equal(result.status, 'confirmed');
  assert.equal(saved.at(-1).status, 'confirmed');
  c.dispose();
});

test('persistence failure blocks app submission and wallet sign-and-send approval', async () => {
  for (const sendOnly of [false, true]) {
    let walletSent = false;
    const wallet = standardWallet({ sendOnly, signAndSendTransaction: async () => { walletSent = true; throw new Error('must not call'); } });
    const transport = rpcFixture();
    const { controller: c } = controller(wallet, { rpc: transport.rpc, persistCheckpoint: async () => { throw new Error('IndexedDB unavailable'); } });
    await c.connect();
    const record = await signedRecord();
    const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
    assert.equal(result.status, 'failed'); assert.equal(result.submitted, false);
    assert.match(result.reason, /could not be saved/);
    assert.equal(walletSent, false);
    assert.equal(transport.calls.some(call => call.method === 'sendTransaction'), false);
    c.dispose();
  }
});

test('wallet sign-and-send persists approval intent and a restored unsigned intent blocks replacement', async () => {
  const saved = []; let approvalWasDurable = false;
  const wallet = standardWallet({ sendOnly: true, signAndSendTransaction: async () => {
    approvalWasDurable = saved.some(attempt => attempt.status === 'approval_pending' && !attempt.signature);
    throw new Error('wallet response lost');
  } });
  const { controller: c } = controller(wallet, { persistCheckpoint: async attempt => { saved.push(structuredClone(attempt)); } });
  await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(approvalWasDurable, true); assert.equal(result.status, 'status_unknown');
  const fresh = controller(standardWallet()).controller;
  const restored = fresh.restoreCheckpoint(saved[0]);
  assert.equal(restored.status, 'status_unknown'); assert.equal(restored.valid, false);
  assert.match(restored.reason, /wallet activity/);
  await fresh.connect();
  await assert.rejects(() => fresh.checkpoint({ specimenId, recordHash: record.record_hash, record }), error => error.code === 'checkpoint_pending');
  await assert.rejects(() => fresh.checkCheckpoint(), error => error.code === 'signature_unavailable');
  c.dispose(); fresh.dispose();
});

test('post-confirmation storage failure cannot relabel real success; restored labels require fresh verification', async () => {
  let lastSaved;
  const { controller: c } = controller(standardWallet(), { persistCheckpoint: async attempt => {
    if (attempt.status === 'confirmed') throw new Error('device write failed');
    lastSaved = structuredClone(attempt);
  } });
  await c.connect();
  const record = await signedRecord();
  const result = await c.checkpoint({ specimenId, recordHash: record.record_hash, record });
  assert.equal(result.status, 'confirmed'); assert.equal(result.valid, true);
  assert.ok(result.persistenceWarning);
  const fresh = controller(standardWallet()).controller;
  const restored = fresh.restoreCheckpoint({ ...lastSaved, status: 'confirmed', valid: true });
  assert.equal(restored.status, 'status_unknown'); assert.equal(restored.valid, false);
  assert.equal(restored.signature, result.signature);
  c.dispose(); fresh.dispose();
});
