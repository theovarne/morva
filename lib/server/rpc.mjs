import { ServiceError, requireThat } from './errors.mjs';
import { readLimitedText } from './http.mjs';

export const DEVNET_RPC = 'https://api.devnet.solana.com';
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;
const METHODS = new Set(['getLatestBlockhash', 'getGenesisHash', 'sendTransaction', 'getSignatureStatuses', 'getTransaction', 'getBlockHeight', 'getAccountInfo']);

export function validateRpcInput(method, params = []) {
  requireThat(METHODS.has(method), 400, 'RPC_METHOD_NOT_ALLOWED', 'This Solana RPC method is not available.');
  requireThat(Array.isArray(params) && params.length <= 2, 400, 'INVALID_RPC_PARAMS', 'Invalid Solana request.');
  const configKeys = {
    getLatestBlockhash: ['commitment'], getGenesisHash: [], getBlockHeight: ['commitment'],
    getSignatureStatuses: ['searchTransactionHistory'],
    getTransaction: ['encoding', 'commitment', 'maxSupportedTransactionVersion'],
    sendTransaction: ['encoding', 'skipPreflight', 'preflightCommitment', 'maxRetries', 'minContextSlot'],
    getAccountInfo: ['encoding', 'commitment']
  };
  const config = ['getLatestBlockhash', 'getBlockHeight'].includes(method) ? params[0] : params[1];
  if (config !== undefined) {
    requireThat(config && typeof config === 'object' && !Array.isArray(config) && Object.keys(config).every(k => configKeys[method].includes(k)), 400, 'INVALID_RPC_PARAMS', 'Unsupported Solana request options.');
    for (const key of ['commitment', 'preflightCommitment']) if (key in config) requireThat(['confirmed', 'finalized'].includes(config[key]), 400, 'INVALID_RPC_PARAMS', 'Only confirmed or finalized requests are supported.');
  }
  if (method === 'getGenesisHash') requireThat(params.length === 0, 400, 'INVALID_RPC_PARAMS', 'Invalid genesis request.');
  if (['getLatestBlockhash', 'getBlockHeight'].includes(method)) requireThat(params.length <= 1, 400, 'INVALID_RPC_PARAMS', 'Invalid block request.');
  if (method === 'getSignatureStatuses') {
    requireThat(Array.isArray(params[0]) && params[0].length >= 1 && params[0].length <= 8 && params[0].every(s => typeof s === 'string' && BASE58.test(s) && s.length >= 64), 400, 'INVALID_RPC_PARAMS', 'At most eight valid transaction signatures can be checked.');
    if (config && 'searchTransactionHistory' in config) requireThat(typeof config.searchTransactionHistory === 'boolean', 400, 'INVALID_RPC_PARAMS', 'Invalid history option.');
  }
  if (method === 'getTransaction') {
    requireThat(typeof params[0] === 'string' && BASE58.test(params[0]) && params[0].length >= 64, 400, 'INVALID_RPC_PARAMS', 'Invalid transaction signature.');
    requireThat(!config || (config.encoding === undefined || config.encoding === 'json') && (config.maxSupportedTransactionVersion === undefined || config.maxSupportedTransactionVersion === 0), 400, 'INVALID_RPC_PARAMS', 'Only JSON version-zero transaction reads are supported.');
  }
  if (method === 'getAccountInfo') {
    requireThat(typeof params[0] === 'string' && BASE58.test(params[0]) && params[0].length <= 44 && config?.encoding === 'base64' && config.commitment === 'confirmed', 400, 'INVALID_RPC_PARAMS', 'Mint inspection requires a base64 confirmed account read.');
  }
  if (method === 'sendTransaction') {
    requireThat(typeof params[0] === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(params[0]) && params[0].length <= 1644 && Buffer.from(params[0], 'base64').length <= 1232 && Buffer.from(params[0], 'base64').toString('base64') === params[0], 400, 'INVALID_RPC_PARAMS', 'Transaction exceeds the supported packet size.');
    requireThat(config?.encoding === 'base64' && config.skipPreflight !== true && (!('maxRetries' in config) || Number.isSafeInteger(config.maxRetries) && config.maxRetries >= 0 && config.maxRetries <= 3), 400, 'INVALID_RPC_PARAMS', 'Transactions require base64 encoding and preflight checks.');
    if (config && 'minContextSlot' in config) requireThat(Number.isSafeInteger(config.minContextSlot) && config.minContextSlot >= 0, 400, 'INVALID_RPC_PARAMS', 'The transaction context slot must be a non-negative safe integer.');
  }
  return params;
}

export function createRpc({ url = DEVNET_RPC, fetchImpl = fetch, expectedGenesisHash } = {}) {
  const target = new URL(url);
  requireThat(target.protocol === 'https:' && !target.username && !target.password && !target.hash, 503, 'RPC_UNAVAILABLE', 'Solana devnet is temporarily unavailable.');
  let verifiedAt = 0;
  async function raw(method, params) {
    try {
      const response = await fetchImpl(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000), redirect: 'error' });
      if (!response.ok) throw new Error('rpc status');
      const text = await readLimitedText(response, 2 * 1024 * 1024);
      const data = JSON.parse(text); if (data.error || !Object.hasOwn(data, 'result')) throw new Error('rpc rejected'); return data.result;
    } catch { throw new ServiceError(503, 'RPC_UNAVAILABLE', 'Solana devnet could not complete this request. No checkpoint has been confirmed.'); }
  }
  return async (method, params = []) => {
    validateRpcInput(method, params);
    // A configured server-side RPC cannot silently redirect a wallet to mainnet.
    if (expectedGenesisHash && (method === 'sendTransaction' || Date.now() - verifiedAt > 60000)) {
      const hash = await raw('getGenesisHash', []);
      requireThat(hash === expectedGenesisHash, 503, 'RPC_WRONG_NETWORK', 'The configured Solana service is not devnet.'); verifiedAt = Date.now();
    }
    return raw(method, params);
  };
}
