import { getWallets } from '@wallet-standard/app';
import { Transaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { canonicalize, sha256Hex } from '../../lib/protocol.mjs';
import {
  NETWORK, BINDING_PURPOSE, SolanaError, assertWalletAddress, assertSignature,
  decodeBase58, encodeBase58, bytesToHex, equalBytes, verifyWalletSignature,
  createRpcClient, assertDevnetRpc, buildCheckpointTransaction, confirmCheckpoint, explorerUrl
} from '../../lib/solana.mjs';

const encoder = new TextEncoder();
const HASH = /^[0-9a-f]{64}$/;
const SPECIMEN = /^milono:[0-9a-f]{64}$/;
const CONNECT = 'standard:connect';
const DISCONNECT = 'standard:disconnect';
const EVENTS = 'standard:events';
const SIGN_MESSAGE = 'solana:signMessage';
const SIGN_TRANSACTION = 'solana:signTransaction';
const SEND_TRANSACTION = 'solana:signAndSendTransaction';
const safeName = name => String(name || 'Solana wallet').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80);

function publicAddress(key) {
  const address = typeof key === 'string' ? key : key?.toBase58?.() ?? key?.toString?.();
  return assertWalletAddress(address);
}

function rawBytes(value) {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new SolanaError('unsupported_response', 'The wallet returned unsupported signature bytes.');
}

function messageSignature(result) {
  const value = result?.signature ?? result;
  if (typeof value === 'string') return decodeBase58(value, 64);
  const bytes = rawBytes(value);
  if (bytes.length !== 64) throw new SolanaError('invalid_signature', 'The wallet returned an invalid signature length.');
  return bytes;
}

function featureSupportsLegacy(feature, method) {
  return typeof feature?.[method] === 'function' && Array.isArray(feature.supportedTransactionVersions) && feature.supportedTransactionVersions.includes('legacy');
}

function standardCapabilities(wallet) {
  const features = wallet?.features || {};
  const signTransaction = featureSupportsLegacy(features[SIGN_TRANSACTION], 'signTransaction');
  const signAndSendTransaction = featureSupportsLegacy(features[SEND_TRANSACTION], 'signAndSendTransaction');
  return {
    supported: wallet?.version === '1.0.0' && Array.isArray(wallet.chains) && wallet.chains.includes(NETWORK)
      && typeof features[CONNECT]?.connect === 'function' && typeof features[EVENTS]?.on === 'function'
      && typeof features[SIGN_MESSAGE]?.signMessage === 'function' && (signTransaction || signAndSendTransaction),
    signTransaction, signAndSendTransaction
  };
}

function standardAccountSupported(account, capabilities) {
  try {
    assertWalletAddress(account?.address);
    return Array.isArray(account.chains) && account.chains.includes(NETWORK)
      && Array.isArray(account.features) && account.features.includes(SIGN_MESSAGE)
      && ((capabilities.signTransaction && account.features.includes(SIGN_TRANSACTION)) || (capabilities.signAndSendTransaction && account.features.includes(SEND_TRANSACTION)))
      && equalBytes(rawBytes(account.publicKey), decodeBase58(account.address, 32));
  } catch { return false; }
}

function errorInfo(error) {
  if (error instanceof SolanaError) return { code: error.code, message: error.message };
  const code = error?.code;
  const message = String(error?.message || 'Wallet operation failed.');
  if (code === 4001 || code === 'ACTION_REJECTED' || /user.*(reject|denied|cancel)|request.*(reject|cancel)|approval.*(reject|cancel)/i.test(message)) return { code: 'rejected', message: 'Request canceled in the wallet.' };
  if (code === -32002 || /already.*pending|already.*progress/i.test(message)) return { code: 'wallet_busy', message: 'Another wallet request is still pending.' };
  return { code: 'wallet_error', message: message.replace(/[\u0000-\u001f]/g, ' ').slice(0, 240) };
}

function failureStatus(error) {
  return errorInfo(error).code === 'rejected' ? 'rejected' : errorInfo(error).code === 'expired' ? 'expired' : 'failed';
}

/**
 * One explicit Solana connection. Wallet Standard is preferred; the legacy
 * fallback signs a transaction locally and submits it only to verified devnet.
 * It never treats an EVM provider, an address, or a transaction URL as success.
 */
export class WalletController {
  constructor(options = {}) {
    this.environment = options.window ?? globalThis.window;
    this.registry = options.registry ?? (this.environment ? getWallets() : { get: () => [], on: () => () => {} });
    this.rpc = options.rpc ?? createRpcClient({ fetchImpl: options.fetchImpl, endpoint: options.rpcEndpoint ?? '/api/quantum?op=rpc' });
    this.bindingDomain = options.bindingDomain ?? this.environment?.location?.host ?? null;
    this.now = options.now ?? Date.now;
    this.confirmOptions = options.confirmOptions ?? {};
    this.walletRequestTimeoutMs = options.walletRequestTimeoutMs ?? 120000;
    this.persistCheckpoint = options.persistCheckpoint ?? (async () => {});
    this.listeners = new Set();
    this.identifiers = new WeakMap();
    this.nextIdentifier = 0;
    this.adapters = new Map();
    this.active = null;
    this.account = null;
    this.authorizedAccounts = [];
    this.epoch = 0;
    this.operation = null;
    this.unlistenWallet = [];
    this.state = { connected: false, address: null, network: NETWORK, walletName: null, availableWallets: [], status: 'disconnected', operation: null, error: null, checkpoint: null };
    this.unlistenRegistry = [this.registry.on('register', () => this.discover()), this.registry.on('unregister', (...wallets) => {
      if (wallets.includes(this.active?.wallet)) this.clearConnection();
      this.discover();
    })];
    this.discover();
  }

  getState() {
    return {
      ...this.state,
      availableWallets: this.state.availableWallets.map(wallet => ({ ...wallet, capabilities: { ...wallet.capabilities } })),
      accounts: this.authorizedAccounts.map(account => ({ address: account.address })),
      error: this.state.error ? { ...this.state.error } : null,
      checkpoint: this.state.checkpoint ? { ...this.state.checkpoint } : null
    };
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('Wallet subscriber must be a function.');
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  emit(patch = {}) {
    Object.assign(this.state, patch);
    for (const listener of this.listeners) {
      try { listener(this.getState()); } catch { /* A view cannot change signing behavior. */ }
    }
  }

  discover() {
    const adapters = new Map();
    const names = new Set();
    for (const wallet of this.registry.get()) {
      const capabilities = standardCapabilities(wallet);
      if (!capabilities.supported) continue;
      if (!this.identifiers.has(wallet)) this.identifiers.set(wallet, `standard:${++this.nextIdentifier}`);
      const id = this.identifiers.get(wallet);
      const name = safeName(wallet.name);
      names.add(name.toLowerCase());
      adapters.set(id, { id, name, kind: 'standard', wallet, capabilities });
    }
    const environment = this.environment;
    const candidates = [
      ['Phantom', environment?.phantom?.solana],
      ['OKX', environment?.okxwallet?.solana],
      ['MetaMask', environment?.metamask?.solana]
    ];
    const injected = environment?.solana;
    if (injected?.isPhantom) candidates.push(['Phantom', injected]);
    else if (injected?.isOkxWallet || injected?.isOKExWallet) candidates.push(['OKX', injected]);
    else if (injected?.isMetaMask) candidates.push(['MetaMask', injected]);
    const seenProviders = new Set();
    for (const [name, provider] of candidates) {
      if (!provider || seenProviders.has(provider) || names.has(name.toLowerCase())) continue;
      seenProviders.add(provider);
      // EIP-1193 request()/isMetaMask alone can never satisfy this check.
      if (typeof provider.connect !== 'function' || typeof provider.signMessage !== 'function' || typeof provider.signTransaction !== 'function') continue;
      const id = `injected:${name.toLowerCase()}`;
      adapters.set(id, { id, name, kind: 'injected', provider, capabilities: { supported: true, signTransaction: true, signAndSendTransaction: false } });
      names.add(name.toLowerCase());
    }
    this.adapters = adapters;
    this.emit({ availableWallets: [...adapters.values()].map(({ id, name, kind, capabilities }) => ({ id, name, standard: kind === 'standard', network: NETWORK, capabilities: { ...capabilities } })) });
    return this.getState().availableWallets;
  }

  beginOperation(name) {
    if (this.operation) throw new SolanaError('wallet_busy', 'Wait for the current wallet request to finish.');
    const token = { name, epoch: this.epoch };
    this.operation = token;
    this.emit({ operation: name, error: null });
    return token;
  }

  finishOperation(token, error) {
    if (this.operation !== token) return;
    this.operation = null;
    this.emit({ operation: null, ...(error ? { error: errorInfo(error) } : {}) });
  }

  captureContext() {
    if (!this.state.connected || !this.active || !this.account) throw new SolanaError('disconnected', 'Connect a Solana wallet first.');
    return { epoch: this.epoch, adapter: this.active, account: this.account, address: this.state.address, network: NETWORK };
  }

  assertContext(context) {
    if (this.epoch !== context.epoch || this.active !== context.adapter || this.state.address !== context.address || !this.state.connected) throw new SolanaError('wallet_changed', 'Wallet account changed. Review the new account before signing again.');
    if (context.adapter.kind === 'injected' && publicAddress(context.adapter.provider.publicKey) !== context.address) throw new SolanaError('wallet_changed', 'Wallet account changed while this request was open.');
  }

  async connect(walletChoice) {
    this.discover();
    const choice = typeof walletChoice === 'object' ? walletChoice?.id ?? walletChoice?.name : walletChoice;
    const adapter = choice ? [...this.adapters.values()].find(candidate => candidate.id === choice || candidate.name === choice) : this.adapters.values().next().value;
    if (!adapter) {
      const error = new SolanaError('wallet_unavailable', 'No compatible Solana devnet wallet was found. Enable Solana support in Phantom, OKX or MetaMask.');
      this.emit({ error: errorInfo(error) });
      throw error;
    }
    if (this.state.connected && this.active === adapter) return this.getState();
    const token = this.beginOperation('connecting');
    try {
      this.clearConnection(false);
      const connectionEpoch = this.epoch;
      this.emit({ status: 'connecting' });
      let accounts;
      if (adapter.kind === 'standard') {
        const result = await this.walletRequest(() => adapter.wallet.features[CONNECT].connect());
        accounts = result?.accounts ?? adapter.wallet.accounts;
        accounts = Array.isArray(accounts) ? accounts.filter(account => standardAccountSupported(account, adapter.capabilities)) : [];
        if (!accounts.length) throw new SolanaError('unsupported_account', 'The wallet did not authorize a Solana devnet account with message and transaction signing.');
      } else {
        const result = await this.walletRequest(() => adapter.provider.connect());
        const address = publicAddress(result?.publicKey ?? adapter.provider.publicKey);
        if (publicAddress(adapter.provider.publicKey) !== address) throw new SolanaError('wallet_changed', 'Wallet returned a different active account.');
        accounts = [{ address, publicKey: decodeBase58(address, 32), chains: [NETWORK], features: [SIGN_MESSAGE, SIGN_TRANSACTION] }];
      }
      if (this.epoch !== connectionEpoch) throw new SolanaError('wallet_changed', 'Connection was canceled before the wallet responded.');
      this.active = adapter;
      this.authorizedAccounts = accounts;
      this.setAccount(accounts[0]);
      this.listenToWallet(adapter);
      this.emit({ status: 'connected', walletName: adapter.name, error: null });
      return this.getState();
    } catch (error) {
      this.clearConnection(false);
      this.emit({ status: errorInfo(error).code === 'rejected' ? 'rejected' : 'disconnected', error: errorInfo(error) });
      throw error;
    } finally { this.finishOperation(token); }
  }

  setAccount(account) {
    this.account = account;
    this.epoch++;
    this.emit({ connected: true, address: account.address, network: NETWORK, walletName: this.active?.name ?? null, status: 'connected' });
  }

  selectAccount(address) {
    const account = this.authorizedAccounts.find(candidate => candidate.address === address);
    if (!account) throw new SolanaError('unauthorized_account', 'This account was not authorized by the connected wallet.');
    if (this.account?.address !== address) this.setAccount(account);
    return this.getState();
  }

  listenToWallet(adapter) {
    if (adapter.kind === 'standard') {
      const off = adapter.wallet.features[EVENTS].on('change', change => {
        if (this.active !== adapter) return;
        if (change.chains && !change.chains.includes(NETWORK)) { this.clearConnection(); this.emit({ error: { code: 'wrong_network', message: 'Wallet no longer supports Solana devnet.' } }); return; }
        const capabilities = standardCapabilities(adapter.wallet);
        if (!capabilities.supported) { this.clearConnection(); this.emit({ error: { code: 'unsupported_capability', message: 'The wallet signing capability is no longer available.' } }); return; }
        if (change.accounts) {
          const accounts = change.accounts.filter(account => standardAccountSupported(account, capabilities));
          if (!accounts.length) { this.clearConnection(); return; }
          this.authorizedAccounts = accounts;
          const account = accounts.find(candidate => candidate.address === this.account?.address) ?? accounts[0];
          if (this.account !== account) this.setAccount(account);
        }
        this.discover();
      });
      if (typeof off === 'function') this.unlistenWallet.push(off);
    } else if (typeof adapter.provider.on === 'function') {
      const accountChanged = publicKey => {
        if (this.active !== adapter) return;
        if (!publicKey) { this.clearConnection(); return; }
        try {
          const address = publicAddress(publicKey);
          this.authorizedAccounts = [{ address, publicKey: decodeBase58(address, 32), chains: [NETWORK], features: [SIGN_MESSAGE, SIGN_TRANSACTION] }];
          if (this.account?.address !== address) this.setAccount(this.authorizedAccounts[0]);
        } catch { this.clearConnection(); }
      };
      const disconnected = () => { if (this.active === adapter) this.clearConnection(); };
      adapter.provider.on('accountChanged', accountChanged);
      adapter.provider.on('disconnect', disconnected);
      this.unlistenWallet.push(() => {
        const remove = adapter.provider.off ?? adapter.provider.removeListener;
        if (typeof remove === 'function') { remove.call(adapter.provider, 'accountChanged', accountChanged); remove.call(adapter.provider, 'disconnect', disconnected); }
      });
    }
  }

  clearConnection(emit = true) {
    for (const off of this.unlistenWallet.splice(0)) { try { off(); } catch {} }
    this.active = null;
    this.account = null;
    this.authorizedAccounts = [];
    this.epoch++;
    const patch = { connected: false, address: null, walletName: null, status: 'disconnected' };
    if (emit) this.emit(patch); else Object.assign(this.state, patch);
  }

  async disconnect() {
    const adapter = this.active;
    // Local disconnection happens even if the extension is closed or unavailable.
    this.clearConnection();
    try {
      if (adapter?.kind === 'standard') await adapter.wallet.features[DISCONNECT]?.disconnect?.();
      else await adapter?.provider?.disconnect?.();
    } catch { this.emit({ error: { code: 'disconnect_unavailable', message: 'Disconnected here. The wallet could not confirm extension-side disconnection.' } }); }
    return this.getState();
  }

  async walletRequest(request) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(request),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new SolanaError('wallet_timeout', 'The wallet request timed out. Check the wallet before retrying.')), this.walletRequestTimeoutMs); })
      ]);
    } finally { clearTimeout(timer); }
  }

  validateBinding(payload, address) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new SolanaError('invalid_binding', 'Binding challenge is invalid.');
    const fields = ['domain', 'purpose', 'network', 'wallet', 'specimen_id', 'genesis_record_hash', 'public_key_fingerprint', 'nonce', 'issued_at', 'expires_at'];
    if (Object.keys(payload).length !== fields.length || fields.some(key => typeof payload[key] !== 'string')) throw new SolanaError('invalid_binding', 'Binding challenge fields are invalid.');
    if (!this.bindingDomain || payload.domain !== this.bindingDomain || payload.purpose !== BINDING_PURPOSE || payload.network !== NETWORK || payload.wallet !== address) throw new SolanaError('binding_context_mismatch', 'Binding challenge does not match this site, wallet and Solana devnet.');
    if (!SPECIMEN.test(payload.specimen_id) || !HASH.test(payload.genesis_record_hash) || !HASH.test(payload.public_key_fingerprint) || !/^[A-Za-z0-9_-]{16,128}$/.test(payload.nonce)) throw new SolanaError('invalid_binding', 'Binding challenge identifiers are invalid.');
    const issued = Date.parse(payload.issued_at);
    const expires = Date.parse(payload.expires_at);
    if (!Number.isFinite(issued) || !Number.isFinite(expires) || new Date(issued).toISOString() !== payload.issued_at || new Date(expires).toISOString() !== payload.expires_at || expires <= issued || expires - issued > 15 * 60 * 1000 || issued > this.now() + 30000) throw new SolanaError('invalid_binding', 'Binding challenge times are invalid.');
    if (expires <= this.now()) throw new SolanaError('challenge_expired', 'Binding challenge expired. Request a new challenge before signing.');
  }

  async signBinding(payload) {
    const context = this.captureContext();
    this.validateBinding(payload, context.address);
    const text = canonicalize(payload);
    const message = encoder.encode(text);
    const token = this.beginOperation('signing_message');
    try {
      let signature;
      if (context.adapter.kind === 'standard') {
        const outputs = await this.walletRequest(() => context.adapter.wallet.features[SIGN_MESSAGE].signMessage({ account: context.account, message: new Uint8Array(message) }));
        if (!Array.isArray(outputs) || outputs.length !== 1 || !equalBytes(rawBytes(outputs[0]?.signedMessage), message)) throw new SolanaError('message_mismatch', 'The wallet did not sign the exact ownership challenge.');
        signature = messageSignature(outputs[0]);
      } else {
        const output = await this.walletRequest(() => context.adapter.provider.signMessage(new Uint8Array(message), 'utf8'));
        if (output?.publicKey && publicAddress(output.publicKey) !== context.address) throw new SolanaError('wallet_changed', 'A different wallet account signed the binding request.');
        if (output?.signedMessage && !equalBytes(rawBytes(output.signedMessage), message)) throw new SolanaError('message_mismatch', 'The wallet did not sign the exact ownership challenge.');
        signature = messageSignature(output);
      }
      this.assertContext(context);
      this.validateBinding(payload, context.address);
      if (canonicalize(payload) !== text) throw new SolanaError('binding_changed', 'The binding challenge changed while the wallet request was open.');
      if (!verifyWalletSignature({ message, signature, address: context.address })) throw new SolanaError('invalid_signature', 'Wallet signature verification failed.');
      this.emit({ error: null });
      return bytesToHex(signature);
    } catch (error) { this.emit({ error: errorInfo(error) }); throw error; }
    finally { this.finishOperation(token); }
  }

  verifiedSignedTransaction(signed, expectedMessage, address) {
    const bytes = signed instanceof Uint8Array || signed instanceof ArrayBuffer ? rawBytes(signed) : new Uint8Array(signed.serialize({ requireAllSignatures: true, verifySignatures: false }));
    if (bytes.length > 1232) throw new SolanaError('transaction_mismatch', 'Wallet returned an oversized transaction.');
    let transaction;
    try { transaction = Transaction.from(Buffer.from(bytes)); } catch { throw new SolanaError('transaction_mismatch', 'Wallet returned an unsupported transaction format.'); }
    if (!equalBytes(new Uint8Array(transaction.serializeMessage()), expectedMessage) || transaction.signatures.length !== 1) throw new SolanaError('transaction_mismatch', 'The wallet changed the requested transaction. Nothing was submitted by this app.');
    const signature = transaction.signatures[0]?.signature;
    if (!signature || transaction.signatures[0].publicKey.toBase58() !== address || !verifyWalletSignature({ message: expectedMessage, signature: new Uint8Array(signature), address })) throw new SolanaError('invalid_signature', 'The wallet did not sign this exact checkpoint transaction.');
    return { bytes, signature: encodeBase58(new Uint8Array(signature)) };
  }

  publishCheckpoint(checkpoint) {
    this.emit({ checkpoint: { ...checkpoint } });
    return checkpoint;
  }

  async persistPreparedCheckpoint(checkpoint) {
    try {
      await this.persistCheckpoint(structuredClone(checkpoint));
    } catch {
      throw new SolanaError('checkpoint_storage_unavailable', 'The checkpoint attempt could not be saved. No transaction was submitted by this app.');
    }
    return this.publishCheckpoint(checkpoint);
  }

  async finishCheckpointAttempt(checkpoint) {
    try {
      await this.persistCheckpoint(structuredClone(checkpoint));
    } catch {
      // A storage error cannot undo successful chain execution or turn an
      // unknown submission into a definite failure. Retain the chain evidence.
      checkpoint = { ...checkpoint, persistenceWarning: 'The latest checkpoint result could not be saved on this device. Keep its signature and check again.' };
    }
    return this.publishCheckpoint(checkpoint);
  }

  restoreCheckpoint(attempt) {
    if (!attempt || attempt.network !== NETWORK || !SPECIMEN.test(attempt.specimenId) || !HASH.test(attempt.recordHash)) throw new SolanaError('invalid_checkpoint', 'Stored checkpoint context is invalid.');
    assertWalletAddress(attempt.wallet);
    if (attempt.signature !== undefined) assertSignature(attempt.signature);
    if (attempt.lastValidBlockHeight !== undefined && (!Number.isSafeInteger(attempt.lastValidBlockHeight) || attempt.lastValidBlockHeight < 0)) throw new SolanaError('invalid_checkpoint', 'Stored checkpoint lifetime is invalid.');
    const restored = {
      network: NETWORK, specimenId: attempt.specimenId, recordHash: attempt.recordHash, wallet: attempt.wallet,
      ...(attempt.signature ? { signature: attempt.signature, explorer: explorerUrl(attempt.signature) } : {}),
      ...(typeof attempt.blockhash === 'string' ? { blockhash: attempt.blockhash } : {}),
      ...(attempt.lastValidBlockHeight !== undefined ? { lastValidBlockHeight: attempt.lastValidBlockHeight } : {}),
      ...(Number.isSafeInteger(attempt.contextSlot) ? { contextSlot: attempt.contextSlot } : {}),
      status: 'status_unknown', valid: false, submitted: null,
      reason: attempt.signature ? 'Restored checkpoint attempt. Check its original signature before preparing another transaction.' : 'Restored wallet approval attempt without a signature. Check wallet activity before preparing another transaction.'
    };
    // A saved success label is never accepted as current on-chain evidence.
    return this.publishCheckpoint(restored);
  }

  async checkpoint({ specimenId, recordHash, record } = {}) {
    if (['approval_pending', 'pending', 'status_unknown'].includes(this.state.checkpoint?.status)) throw new SolanaError('checkpoint_pending', 'Reconcile the pending checkpoint before preparing another transaction.');
    const context = this.captureContext();
    if (!record || record.record_hash !== recordHash || record.payload?.specimen_id !== specimenId || !record.envelope) throw new SolanaError('invalid_record', 'Select a complete signed archive record before creating a checkpoint.');
    if (await sha256Hex(canonicalize({ payload: record.payload, envelope: record.envelope })) !== recordHash) throw new SolanaError('invalid_record', 'The signed record hash does not match its contents.');
    this.assertContext(context);
    const token = this.beginOperation('preparing_checkpoint');
    let signature;
    let submitted = false;
    let lifetime;
    const captured = { specimenId, recordHash, wallet: context.address, network: NETWORK };
    try {
      await assertDevnetRpc(this.rpc);
      this.assertContext(context);
      const latest = await this.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
      if (!Number.isSafeInteger(latest?.context?.slot) || !Number.isSafeInteger(latest?.value?.lastValidBlockHeight)) throw new SolanaError('rpc_unavailable', 'The RPC returned an invalid recent blockhash.');
      lifetime = { blockhash: latest.value.blockhash, lastValidBlockHeight: latest.value.lastValidBlockHeight, contextSlot: latest.context.slot };
      const transaction = buildCheckpointTransaction({ wallet: context.address, specimenId, recordHash, ...lifetime });
      const wire = new Uint8Array(transaction.serialize({ requireAllSignatures: false, verifySignatures: false }));
      // Legacy providers receive a mutable Transaction object. Capture the
      // message before handing it over so in-place mutations cannot redefine
      // what this application considers the expected transaction.
      const expectedMessage = new Uint8Array(transaction.serializeMessage());
      this.assertContext(context);
      this.emit({ operation: 'awaiting_transaction_signature' });
      const standardSigner = context.adapter.kind === 'standard' && context.account.features.includes(SIGN_TRANSACTION) && context.adapter.capabilities.signTransaction;
      const standardSender = context.adapter.kind === 'standard' && context.account.features.includes(SEND_TRANSACTION) && context.adapter.capabilities.signAndSendTransaction;
      if (standardSigner || context.adapter.kind === 'injected') {
        let signed;
        if (standardSigner) {
          const outputs = await this.walletRequest(() => context.adapter.wallet.features[SIGN_TRANSACTION].signTransaction({ account: context.account, chain: NETWORK, transaction: wire }));
          if (!Array.isArray(outputs) || outputs.length !== 1) throw new SolanaError('transaction_mismatch', 'The wallet did not return the requested signed transaction.');
          signed = outputs[0]?.signedTransaction;
        } else signed = await this.walletRequest(() => context.adapter.provider.signTransaction(transaction));
        this.assertContext(context);
        const verified = this.verifiedSignedTransaction(signed, expectedMessage, context.address);
        signature = verified.signature;
        const height = await this.rpc('getBlockHeight', [{ commitment: 'confirmed' }]);
        this.assertContext(context);
        if (!Number.isSafeInteger(height)) throw new SolanaError('rpc_unavailable', 'The RPC returned an invalid block height.');
        if (height > lifetime.lastValidBlockHeight) return await this.finishCheckpointAttempt({ ...captured, ...lifetime, signature, status: 'expired', valid: false, submitted: false, reason: 'The recent blockhash expired before submission. No transaction was sent by this app.' });
        this.emit({ operation: 'submitting_checkpoint' });
        await this.persistPreparedCheckpoint({ ...captured, ...lifetime, signature, status: 'pending', valid: false, submitted: false, reason: 'Prepared signed transaction. Submission has not yet been verified.' });
        this.assertContext(context);
        let returned;
        try {
          returned = await this.rpc('sendTransaction', [Buffer.from(verified.bytes).toString('base64'), { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2, minContextSlot: lifetime.contextSlot }]);
        } catch (error) {
          if (error?.rpcData?.err != null || error?.rpcCode === -32003) {
            const expired = /BlockhashNotFound|blockhash.*(expired|not found)/i.test(JSON.stringify(error.rpcData?.err ?? error.message));
            return await this.finishCheckpointAttempt({ ...captured, ...lifetime, signature, status: expired ? 'expired' : 'failed', valid: false, submitted: false, reason: expired ? 'Recent blockhash expired before RPC acceptance.' : 'Solana preflight rejected this transaction.', executionError: error.rpcData?.err ?? null });
          }
          return await this.finishCheckpointAttempt({ ...captured, ...lifetime, signature, explorer: explorerUrl(signature), status: 'status_unknown', valid: false, submitted: null, reason: 'Submission response was lost. Keep this signature and check its status; do not create a replacement transaction.' });
        }
        submitted = true;
        if (returned !== signature) return await this.finishCheckpointAttempt({ ...captured, ...lifetime, signature, explorer: explorerUrl(signature), status: 'status_unknown', valid: false, submitted: true, reason: 'RPC returned an unexpected signature. Verify the original signed transaction before retrying.' });
      } else if (standardSender) {
        // This standard feature explicitly accepts the chain. Legacy injected
        // signAndSend methods are deliberately never used: they can select mainnet.
        await this.persistPreparedCheckpoint({ ...captured, ...lifetime, status: 'approval_pending', valid: false, submitted: null, reason: 'Wallet approval may sign and submit. Check wallet activity if this page closes before a signature is returned.' });
        this.assertContext(context);
        let outputs;
        try {
          outputs = await this.walletRequest(() => context.adapter.wallet.features[SEND_TRANSACTION].signAndSendTransaction({ account: context.account, chain: NETWORK, transaction: wire, options: { preflightCommitment: 'confirmed', skipPreflight: false, maxRetries: 2 } }));
        } catch (error) {
          if (errorInfo(error).code === 'rejected') throw error;
          throw new SolanaError('submission_unknown', 'Wallet submission returned no usable signature. Check wallet activity before retrying.');
        }
        if (!Array.isArray(outputs) || outputs.length !== 1) throw new SolanaError('submission_unknown', 'Wallet submission returned no usable signature. Check the wallet activity before retrying.');
        try {
          signature = encodeBase58(messageSignature(outputs[0]));
          assertSignature(signature);
        } catch {
          throw new SolanaError('submission_unknown', 'Wallet submission returned no usable signature. Check the wallet activity before retrying.');
        }
        submitted = true;
      } else throw new SolanaError('unsupported_capability', 'The selected account cannot sign a Solana devnet transaction.');
      this.publishCheckpoint({ ...captured, ...lifetime, signature, explorer: explorerUrl(signature), status: 'pending', valid: false, submitted, reason: 'Submitted. Waiting for exact on-chain Memo verification.' });
      this.emit({ operation: 'confirming_checkpoint' });
      const result = await confirmCheckpoint({ ...this.confirmOptions, rpc: this.rpc, ...captured, signature, lastValidBlockHeight: lifetime.lastValidBlockHeight, onStatus: state => this.publishCheckpoint({ ...state, ...lifetime, submitted }) });
      return await this.finishCheckpointAttempt({ ...result, ...lifetime, submitted });
    } catch (error) {
      const unknown = submitted || errorInfo(error).code === 'submission_unknown';
      const result = { ...captured, ...(lifetime || {}), ...(signature ? { signature, explorer: explorerUrl(signature) } : {}), submitted: unknown ? null : false, status: unknown ? 'status_unknown' : failureStatus(error), valid: false, reason: unknown ? 'The wallet submission outcome is unknown. Inspect wallet activity and reconcile this attempt before retrying.' : errorInfo(error).message };
      this.emit({ error: errorInfo(error) });
      return await this.finishCheckpointAttempt(result);
    } finally { this.finishOperation(token); }
  }

  async checkCheckpoint(checkpoint = this.state.checkpoint) {
    if (!checkpoint?.signature) throw new SolanaError('signature_unavailable', 'No transaction signature is available for reconciliation. Check the wallet activity.');
    const token = this.beginOperation('confirming_checkpoint');
    try {
      const result = await confirmCheckpoint({ ...this.confirmOptions, rpc: this.rpc, signature: checkpoint.signature, wallet: checkpoint.wallet, specimenId: checkpoint.specimenId, recordHash: checkpoint.recordHash, network: checkpoint.network, lastValidBlockHeight: checkpoint.lastValidBlockHeight, onStatus: state => this.publishCheckpoint({ ...checkpoint, ...state }) });
      return await this.finishCheckpointAttempt({ ...checkpoint, ...result });
    } finally { this.finishOperation(token); }
  }

  dispose() {
    this.clearConnection(false);
    for (const off of this.unlistenRegistry.splice(0)) { try { off(); } catch {} }
    this.listeners.clear();
  }
}

export default WalletController;
