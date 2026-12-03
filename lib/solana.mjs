// Shared, browser-safe Solana checkpoint rules. No signer or secret-key custody.
import { Message, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { Buffer } from 'buffer';

export const NETWORK = 'solana:devnet';
export const DEVNET_RPC_URL = 'https://api.devnet.solana.com';
export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const CHECKPOINT_SCHEMA = 'milono.checkpoint.v1';
export const BINDING_PURPOSE = 'milono/ownership/v1';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const HASH = /^[0-9a-f]{64}$/;
const SPECIMEN = /^milono:[0-9a-f]{64}$/;
const RPC_METHODS = new Set(['getGenesisHash', 'getLatestBlockhash', 'getBlockHeight', 'getSignatureStatuses', 'getTransaction', 'sendTransaction', 'getAccountInfo']);

export class SolanaError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SolanaError';
    this.code = code;
    Object.assign(this, details);
  }
}

export function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(value, length) {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(value) || (length !== undefined && value.length !== length * 2)) {
    throw new SolanaError('invalid_encoding', 'Expected canonical lowercase hexadecimal bytes.');
  }
  return Uint8Array.from(value.match(/../g), byte => Number.parseInt(byte, 16));
}

export function encodeBase58(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 2048) throw new SolanaError('invalid_encoding', 'Invalid base58 input.');
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let output = '';
  while (value > 0n) {
    output = ALPHABET[Number(value % 58n)] + output;
    value /= 58n;
  }
  for (const byte of bytes) { if (byte !== 0) break; output = '1' + output; }
  return output;
}

export function decodeBase58(value, length) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2800 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) {
    throw new SolanaError('invalid_encoding', 'Invalid base58 value.');
  }
  let number = 0n;
  for (const letter of value) number = number * 58n + BigInt(ALPHABET.indexOf(letter));
  const bytes = [];
  while (number > 0n) { bytes.push(Number(number % 256n)); number /= 256n; }
  for (const letter of value) { if (letter !== '1') break; bytes.push(0); }
  const result = Uint8Array.from(bytes.reverse());
  if ((length !== undefined && result.length !== length) || encodeBase58(result) !== value) {
    throw new SolanaError('invalid_encoding', 'Base58 length or canonical encoding is invalid.');
  }
  return result;
}

export function assertWalletAddress(address) {
  decodeBase58(address, 32);
  return address;
}

export function assertSignature(signature) {
  decodeBase58(signature, 64);
  return signature;
}

export function equalBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

export function verifyWalletSignature({ message, signature, address }) {
  try {
    const bytes = typeof message === 'string' ? encoder.encode(message) : message;
    const rawSignature = typeof signature === 'string' ? hexToBytes(signature, 64) : signature;
    if (!(bytes instanceof Uint8Array) || !(rawSignature instanceof Uint8Array) || rawSignature.length !== 64) return false;
    return ed25519.verify(rawSignature, bytes, decodeBase58(address, 32), { zip215: false });
  } catch { return false; }
}

export function memoPayload(specimenId, recordHash) {
  if (!SPECIMEN.test(specimenId) || !HASH.test(recordHash)) {
    throw new SolanaError('invalid_record', 'Checkpoint requires a specimen identifier and a signed record SHA-256 hash.');
  }
  // RFC 8785 ordering for this fixed ASCII-only object. Do not add signatures or secrets.
  return JSON.stringify({ record_hash: recordHash, schema_version: CHECKPOINT_SCHEMA, specimen_id: specimenId });
}

export function explorerUrl(signature, network = NETWORK) {
  if (network !== NETWORK) throw new SolanaError('wrong_network', 'Only Solana devnet is supported.');
  assertSignature(signature);
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function buildCheckpointTransaction({ wallet, specimenId, recordHash, blockhash, lastValidBlockHeight }) {
  assertWalletAddress(wallet);
  decodeBase58(blockhash, 32);
  if (!Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight < 0) throw new SolanaError('invalid_lifetime', 'Invalid transaction lifetime.');
  const payer = new PublicKey(wallet);
  const transaction = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  transaction.add(new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from(encoder.encode(memoPayload(specimenId, recordHash)))
  }));
  return transaction;
}

export function createRpcClient({ fetchImpl = globalThis.fetch, endpoint = '/api/quantum?op=rpc', direct = false, timeoutMs = 12000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new SolanaError('rpc_unavailable', 'Solana RPC transport is unavailable.');
  if (direct && endpoint !== DEVNET_RPC_URL) throw new SolanaError('wrong_network', 'Direct RPC is restricted to the official devnet endpoint.');
  let nextId = 0;
  return async function rpc(method, params = []) {
    if (!RPC_METHODS.has(method) || !Array.isArray(params)) throw new SolanaError('unsupported_rpc', 'Unsupported Solana RPC request.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const id = ++nextId;
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: direct ? 'omit' : 'same-origin',
        body: JSON.stringify(direct ? { jsonrpc: '2.0', id, method, params } : { method, params }), signal: controller.signal
      });
      let data;
      try { data = await response.json(); } catch { throw new SolanaError('rpc_unavailable', 'Solana RPC returned an unreadable response.'); }
      if (!response.ok || data?.error) {
        const remote = data?.error;
        throw new SolanaError('rpc_error', typeof remote?.message === 'string' ? remote.message.slice(0, 240) : 'Solana RPC request failed.', { rpcCode: remote?.code, rpcData: remote?.data, httpStatus: response.status });
      }
      if (!Object.prototype.hasOwnProperty.call(data || {}, 'result')) throw new SolanaError('rpc_unavailable', 'Solana RPC result is missing.');
      if (direct && (data.jsonrpc !== '2.0' || data.id !== id)) throw new SolanaError('rpc_unavailable', 'Solana RPC response does not match the request.');
      return data.result;
    } catch (error) {
      if (error?.name === 'AbortError') throw new SolanaError('rpc_timeout', 'Solana RPC timed out. The transaction outcome may still be unknown.');
      if (error instanceof SolanaError) throw error;
      throw new SolanaError('rpc_unavailable', 'Solana RPC could not be reached.');
    } finally { clearTimeout(timer); }
  };
}

export async function assertDevnetRpc(rpc, network = NETWORK) {
  if (network !== NETWORK) throw new SolanaError('wrong_network', 'Only Solana devnet is supported.');
  const genesisHash = await rpc('getGenesisHash', []);
  if (genesisHash !== DEVNET_GENESIS_HASH) throw new SolanaError('wrong_network', 'The RPC is not Solana devnet. No transaction was requested.');
  return genesisHash;
}

function checkpointResult(input, status, reason, extra = {}) {
  return { valid: status === 'confirmed', status, reason, network: input.network, signature: input.signature, ...extra };
}

// The server and browser independently call this on raw getTransaction/json evidence.
// Only the single, legacy Memo transaction this application prepares is accepted.
export async function validateCheckpointTransaction(input = {}) {
  const { transaction: evidence, status, network, genesisHash, signature, wallet, specimenId, recordHash, commitment = 'confirmed' } = input;
  const reject = reason => checkpointResult(input, 'rejected', reason);
  const pending = reason => checkpointResult(input, 'pending', reason);
  try {
    if (network !== NETWORK || genesisHash !== DEVNET_GENESIS_HASH) return reject('Wrong Solana network.');
    if (!['confirmed', 'finalized'].includes(commitment)) return reject('Unsupported confirmation policy.');
    const expectedMemo = memoPayload(specimenId, recordHash);
    assertSignature(signature);
    assertWalletAddress(wallet);
    if (status && Object.prototype.hasOwnProperty.call(status, 'err') && status.err !== null) return reject('The Solana transaction failed execution.');
    if (!status || !Object.prototype.hasOwnProperty.call(status, 'err')) return pending('Signature status is not available.');
    if (!['confirmed', 'finalized'].includes(status.confirmationStatus) || (commitment === 'finalized' && status.confirmationStatus !== 'finalized')) return pending('The required confirmation has not been reached.');
    if (!evidence || !evidence.transaction || !evidence.meta) return pending('Confirmed transaction details are not available.');
    if (!Object.prototype.hasOwnProperty.call(evidence.meta, 'err')) return pending('Transaction execution metadata is incomplete.');
    if (evidence.meta.err !== null) return reject('The Solana transaction failed execution.');
    if (!Number.isSafeInteger(evidence.slot) || evidence.slot < 0 || !Number.isSafeInteger(status.slot) || status.slot !== evidence.slot) return reject('Transaction and signature status slots do not match.');
    if (evidence.version !== undefined && evidence.version !== 'legacy') return reject('Unsupported checkpoint transaction version.');
    const raw = evidence.transaction;
    if (!Array.isArray(raw.signatures) || raw.signatures.length !== 1 || raw.signatures[0] !== signature) return reject('The transaction signature does not match the requested checkpoint.');
    const message = raw.message;
    const header = message?.header;
    if (!header || header.numRequiredSignatures !== 1 || header.numReadonlySignedAccounts !== 0 || header.numReadonlyUnsignedAccounts !== 1) return reject('Unexpected checkpoint signer layout.');
    if (!Array.isArray(message.accountKeys) || message.accountKeys.length !== 2 || message.accountKeys[0] !== wallet || message.accountKeys[1] !== MEMO_PROGRAM_ID) return reject('The expected wallet is not the sole checkpoint signer and fee payer.');
    if (!Array.isArray(message.instructions) || message.instructions.length !== 1) return reject('Checkpoint must contain exactly one Memo instruction.');
    if (message.addressTableLookups?.length) return reject('Checkpoint address lookup tables are unsupported.');
    const instruction = message.instructions[0];
    if (instruction.programIdIndex !== 1 || !Array.isArray(instruction.accounts) || instruction.accounts.length !== 1 || instruction.accounts[0] !== 0) return reject('Unexpected Memo program or signer account.');
    const memo = decoder.decode(decodeBase58(instruction.data));
    if (memo !== expectedMemo) return reject('The Memo payload does not match the selected signed record.');
    decodeBase58(message.recentBlockhash, 32);
    const compiled = new Message({ header, accountKeys: message.accountKeys.map(key => new PublicKey(key)), recentBlockhash: message.recentBlockhash, instructions: message.instructions });
    if (!verifyWalletSignature({ message: new Uint8Array(compiled.serialize()), signature: decodeBase58(signature, 64), address: wallet })) return reject('The expected wallet did not sign this exact transaction message.');
    return checkpointResult(input, 'confirmed', 'Exact signed record Memo confirmed on Solana devnet.', {
      wallet, signer: wallet, specimenId, recordHash, memo, payload: memo,
      slot: evidence.slot, blockTime: evidence.blockTime ?? null,
      confirmationStatus: status.confirmationStatus, finalized: status.confirmationStatus === 'finalized'
    });
  } catch (error) {
    return reject(error instanceof SolanaError ? error.message : 'Malformed or unsupported Solana transaction evidence.');
  }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Polling never rebuilds or resubmits a transaction. Unknown results retain its signature.
export async function confirmCheckpoint({ rpc, signature, wallet, specimenId, recordHash, network = NETWORK, lastValidBlockHeight, timeoutMs = 45000, pollIntervalMs = 1200, now = Date.now, sleep = delay, signal, onStatus } = {}) {
  assertSignature(signature);
  const base = { signature, wallet, specimenId, recordHash, network, lastValidBlockHeight, explorer: explorerUrl(signature, network) };
  let genesisHash;
  let lastError;
  let lastStatus;
  const started = now();
  try { genesisHash = await assertDevnetRpc(rpc, network); } catch (error) {
    return { ...base, status: error.code === 'wrong_network' ? 'rejected' : 'status_unknown', valid: false, reason: error.message };
  }
  do {
    if (signal?.aborted) return { ...base, status: 'status_unknown', valid: false, reason: 'Stopped checking. The submitted transaction may still confirm.' };
    try {
      const response = await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]);
      if (!Array.isArray(response?.value) || response.value.length !== 1) throw new SolanaError('rpc_unavailable', 'Signature status response is incomplete.');
      lastStatus = response.value[0];
      if (lastStatus?.err !== null && lastStatus?.err !== undefined) return { ...base, status: 'failed', valid: false, reason: 'The Solana transaction failed execution.', executionError: lastStatus.err };
      if (['confirmed', 'finalized'].includes(lastStatus?.confirmationStatus)) {
        const transaction = await rpc('getTransaction', [signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
        const verification = await validateCheckpointTransaction({ transaction, status: lastStatus, network, genesisHash, signature, wallet, specimenId, recordHash });
        if (verification.status !== 'pending') return { ...base, ...verification };
      }
      if (Number.isSafeInteger(lastValidBlockHeight)) {
        const height = await rpc('getBlockHeight', [{ commitment: 'finalized' }]);
        if (!Number.isSafeInteger(height) || height < 0) throw new SolanaError('rpc_unavailable', 'Block height response is invalid.');
        if (height > lastValidBlockHeight && lastStatus === null) {
          const transaction = await rpc('getTransaction', [signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
          // A very old/pruned lookup cannot establish non-execution. This fresh
          // lifetime check is only used inside the recent blockhash window.
          if (transaction === null && height - lastValidBlockHeight <= 300) return { ...base, status: 'expired', valid: false, reason: 'Recent blockhash expired; no execution was found in recent transaction history.', observedBlockHeight: height };
        }
      }
      onStatus?.({ ...base, status: 'pending', valid: false, reason: 'Awaiting confirmed execution and exact Memo verification.' });
    } catch (error) { lastError = error; }
    if (now() - started >= timeoutMs) break;
    await sleep(Math.min(pollIntervalMs, Math.max(0, timeoutMs - (now() - started))));
  } while (now() - started < timeoutMs);
  return { ...base, status: 'status_unknown', valid: false, reason: lastError ? 'Confirmation could not be verified. Keep this transaction signature and check again.' : 'Confirmation timed out. The transaction may still confirm.', confirmationStatus: lastStatus?.confirmationStatus ?? null };
}

export async function validateMintAccount({ rpc, address, network = NETWORK } = {}) {
  try {
    assertWalletAddress(address);
    await assertDevnetRpc(rpc, network);
    const response = await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]);
    const account = response?.value;
    if (!account || account.executable !== false || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(account.owner)) throw new SolanaError('invalid_mint', 'The configured address is not an SPL mint on Solana devnet.');
    if (!Array.isArray(account.data) || account.data[1] !== 'base64' || typeof account.data[0] !== 'string' || account.data[0].length > 100000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(account.data[0])) throw new SolanaError('invalid_mint', 'Mint account encoding is invalid.');
    const data = new Uint8Array(Buffer.from(account.data[0], 'base64'));
    if (data.length < 82 || (account.owner === TOKEN_PROGRAM_ID && data.length !== 82)) throw new SolanaError('invalid_mint', 'Mint account layout is invalid.');
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (![0, 1].includes(view.getUint32(0, true)) || ![0, 1].includes(view.getUint32(46, true)) || data[45] !== 1) throw new SolanaError('invalid_mint', 'Mint account is not initialized.');
    if (account.owner === TOKEN_2022_PROGRAM_ID && data.length !== 82) {
      if (data.length < 166 || data[165] !== 1 || data.slice(82, 165).some(byte => byte !== 0)) throw new SolanaError('invalid_mint', 'Token-2022 account is not a mint.');
      let cursor = 166;
      const types = new Set();
      while (cursor < data.length) {
        if (data.slice(cursor).every(byte => byte === 0)) break;
        if (cursor + 4 > data.length) throw new SolanaError('invalid_mint', 'Token-2022 mint extension is truncated.');
        const type = view.getUint16(cursor, true);
        const length = view.getUint16(cursor + 2, true);
        if (!type || types.has(type) || cursor + 4 + length > data.length) throw new SolanaError('invalid_mint', 'Token-2022 mint extension is malformed.');
        types.add(type);
        cursor += 4 + length;
      }
    }
    return { valid: true, network, address, owner: account.owner, tokenProgram: account.owner === TOKEN_PROGRAM_ID ? 'spl-token' : 'spl-token-2022', decimals: data[44], supply: view.getBigUint64(36, true).toString(), initialized: true, slot: response.context?.slot ?? null };
  } catch (error) {
    return { valid: false, network, address, code: error.code || 'invalid_mint', reason: error.message || 'Configured mint could not be verified.' };
  }
}
