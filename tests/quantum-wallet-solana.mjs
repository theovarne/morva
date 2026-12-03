// Isolated tests only: ephemeral keys stay in memory; no live wallet or RPC writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify as verifyEd25519 } from 'node:crypto';
import { Keypair, SystemProgram } from '@solana/web3.js';
import {
  NETWORK, DEVNET_GENESIS_HASH, MEMO_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
  memoPayload, encodeBase58, decodeBase58, verifyWalletSignature, buildCheckpointTransaction,
  validateCheckpointTransaction, confirmCheckpoint, createRpcClient, validateMintAccount
} from '../lib/solana.mjs';

const specimenId = 'milono:' + '12'.repeat(32);
const recordHash = 'ab'.repeat(32);
const blockhash = encodeBase58(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
const wallet = Keypair.generate();
const walletAddress = wallet.publicKey.toBase58();

function fixture({ signer = wallet, hash = recordHash, extraInstruction = false } = {}) {
  const transaction = buildCheckpointTransaction({ wallet: signer.publicKey.toBase58(), specimenId, recordHash: hash, blockhash, lastValidBlockHeight: 200 });
  if (extraInstruction) transaction.add(SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
  transaction.sign(signer);
  const message = transaction.compileMessage();
  const signature = encodeBase58(new Uint8Array(transaction.signature));
  const evidence = {
    slot: 155, blockTime: 1733400000, version: 'legacy', meta: { err: null },
    transaction: { signatures: [signature], message: { header: { ...message.header }, accountKeys: message.accountKeys.map(key => key.toBase58()), recentBlockhash: message.recentBlockhash, instructions: message.instructions.map(instruction => ({ ...instruction, accounts: [...instruction.accounts] })) } }
  };
  const status = { slot: 155, err: null, confirmationStatus: 'confirmed', confirmations: 2 };
  return { transaction, signature, evidence, status };
}

function input(f = fixture()) {
  return { transaction: f.evidence, status: f.status, network: NETWORK, genesisHash: DEVNET_GENESIS_HASH, signature: f.signature, wallet: walletAddress, specimenId, recordHash };
}

test('Memo uses the exact compact schema, record hash and full specimen identifier', () => {
  assert.equal(memoPayload(specimenId, recordHash), `{"record_hash":"${recordHash}","schema_version":"milono.checkpoint.v1","specimen_id":"${specimenId}"}`);
  assert.ok(new TextEncoder().encode(memoPayload(specimenId, recordHash)).length < 566);
  assert.throws(() => memoPayload('milono:bad', recordHash));
  assert.throws(() => memoPayload(specimenId, recordHash.toUpperCase()));
});

test('base58 strictly preserves leading zeroes and rejects aliases and wrong lengths', () => {
  const bytes = Uint8Array.from([0, 0, 1, 255]);
  assert.deepEqual(decodeBase58(encodeBase58(bytes), 4), bytes);
  assert.throws(() => decodeBase58('00', 2));
  assert.throws(() => decodeBase58(walletAddress, 64));
});

test('checkpoint is a real wallet-signed Memo; independent OpenSSL verifies its message', async () => {
  const f = fixture();
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(wallet.publicKey.toBytes())]), format: 'der', type: 'spki' });
  assert.equal(verifyEd25519(null, f.transaction.serializeMessage(), publicKey, f.transaction.signature), true);
  const result = await validateCheckpointTransaction(input(f));
  assert.equal(result.valid, true);
  assert.equal(result.status, 'confirmed');
  assert.equal(result.memo, memoPayload(specimenId, recordHash));
  assert.equal(result.wallet, walletAddress);
  assert.equal(result.slot, 155);
  assert.equal(result.finalized, false);
});

test('wrong network, signer, Memo, cryptographic signature and added transfer are rejected', async t => {
  const cases = [
    ['network', f => ({ ...input(f), network: 'solana:mainnet' })],
    ['RPC genesis', f => ({ ...input(f), genesisHash: 'mainnet' })],
    ['signer', f => ({ ...input(f), wallet: Keypair.generate().publicKey.toBase58() })],
    ['Memo hash', () => input(fixture({ hash: 'cd'.repeat(32) }))],
    ['fake signature', f => { const fake = encodeBase58(new Uint8Array(64).fill(1)); f.evidence.transaction.signatures[0] = fake; return { ...input(f), signature: fake }; }],
    ['added transfer', () => input(fixture({ extraInstruction: true }))],
    ['substituted program', f => { f.evidence.transaction.message.accountKeys[1] = SystemProgram.programId.toBase58(); return input(f); }],
    ['Memo signer absent', f => { f.evidence.transaction.message.instructions[0].accounts = []; return input(f); }],
    ['changed blockhash', f => { f.evidence.transaction.message.recentBlockhash = Keypair.generate().publicKey.toBase58(); return input(f); }],
    ['mismatched slot', f => ({ ...input(f), status: { ...f.status, slot: 156 } })],
    ['versioned shape', f => { f.evidence.version = 0; return input(f); }]
  ];
  for (const [name, make] of cases) await t.test(name, async () => {
    const result = await validateCheckpointTransaction(make(fixture()));
    assert.equal(result.valid, false);
    assert.equal(result.status, 'rejected');
  });
});

test('processed, missing evidence and required finality never look confirmed', async () => {
  const f = fixture();
  for (const changes of [{ status: { ...f.status, confirmationStatus: 'processed' } }, { status: null }, { transaction: null }, { commitment: 'finalized' }]) {
    const result = await validateCheckpointTransaction({ ...input(f), ...changes });
    assert.equal(result.valid, false);
    assert.equal(result.status, 'pending');
  }
  assert.equal((await validateCheckpointTransaction({ ...input(f), status: { ...f.status, confirmationStatus: 'finalized' }, commitment: 'finalized' })).valid, true);
  assert.equal((await validateCheckpointTransaction({ ...input(f), status: { ...f.status, err: { InstructionError: [0, 'InvalidArgument'] } } })).status, 'rejected');
  const corrupted = fixture(); corrupted.evidence.meta.err = 'failed';
  assert.equal((await validateCheckpointTransaction(input(corrupted))).status, 'rejected');
});

function pollingRpc(f, { status = f.status, transaction = f.evidence, height = 150, fail = false, genesis = DEVNET_GENESIS_HASH } = {}) {
  const calls = [];
  return { calls, rpc: async (method, params) => {
    calls.push({ method, params });
    if (method === 'getGenesisHash') return genesis;
    if (fail) throw new Error('RPC unavailable');
    if (method === 'getSignatureStatuses') return { value: [status] };
    if (method === 'getTransaction') return transaction;
    if (method === 'getBlockHeight') return height;
    throw new Error('Unexpected mock RPC method: ' + method);
  } };
}

test('confirmation verifies execution and payload, never only an accepted signature', async () => {
  const f = fixture(); const mock = pollingRpc(f);
  const result = await confirmCheckpoint({ rpc: mock.rpc, signature: f.signature, wallet: walletAddress, specimenId, recordHash, lastValidBlockHeight: 200 });
  assert.equal(result.status, 'confirmed');
  assert.equal(result.valid, true);
  assert.equal(mock.calls.some(call => call.method === 'getTransaction'), true);
  assert.equal(mock.calls.find(call => call.method === 'getSignatureStatuses').params[1].searchTransactionHistory, true);
});

test('confirmation preserves distinct execution error, expiry, unavailable and unknown outcomes', async () => {
  const f = fixture();
  for (const [options, expected] of [
    [{ status: { ...f.status, err: 'InstructionError' } }, 'failed'],
    [{ status: null, transaction: null, height: 201 }, 'expired'],
    [{ status: null, transaction: null, height: 150 }, 'status_unknown'],
    [{ status: null, transaction: null, height: 1000 }, 'status_unknown'],
    [{ status: { ...f.status, confirmationStatus: 'processed' }, height: 201 }, 'status_unknown'],
    [{ fail: true }, 'status_unknown'],
    [{ genesis: 'not-devnet' }, 'rejected']
  ]) {
    let clock = 0;
    const mock = pollingRpc(f, options);
    const result = await confirmCheckpoint({ rpc: mock.rpc, signature: f.signature, wallet: walletAddress, specimenId, recordHash, lastValidBlockHeight: 200, timeoutMs: 2, pollIntervalMs: 1, now: () => clock, sleep: async ms => { clock += ms; } });
    assert.equal(result.status, expected);
    assert.equal(result.valid, false);
    assert.equal(result.signature, f.signature);
    assert.equal(mock.calls.some(call => call.method === 'sendTransaction'), false);
  }
});

test('RPC client uses the fixed backend proxy shape and refuses arbitrary direct endpoints', async () => {
  let request;
  const rpc = createRpcClient({ fetchImpl: async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ result: DEVNET_GENESIS_HASH }) }; } });
  assert.equal(await rpc('getGenesisHash'), DEVNET_GENESIS_HASH);
  assert.equal(request.url, '/api/quantum?op=rpc');
  assert.deepEqual(JSON.parse(request.options.body), { method: 'getGenesisHash', params: [] });
  assert.throws(() => createRpcClient({ direct: true, endpoint: 'https://attacker.invalid/' }));
  await assert.rejects(() => rpc('requestAirdrop', []), /Unsupported/);
  await assert.rejects(() => createRpcClient({ fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }) })('getGenesisHash'), /missing/);
});

function mintRpc({ data, owner = TOKEN_PROGRAM_ID, executable = false, genesis = DEVNET_GENESIS_HASH } = {}) {
  return async method => method === 'getGenesisHash' ? genesis : { context: { slot: 123 }, value: { owner, executable, data: [Buffer.from(data).toString('base64'), 'base64'] } };
}

test('configured CA must be an initialized mint owned by the expected token program on devnet', async () => {
  const data = new Uint8Array(82); data[44] = 9; data[45] = 1;
  new DataView(data.buffer).setBigUint64(36, 100000000000000001n, true);
  const result = await validateMintAccount({ rpc: mintRpc({ data }), address: walletAddress });
  assert.equal(result.valid, true);
  assert.equal(result.supply, '100000000000000001');
  assert.equal(result.decimals, 9);
  const tokenAccount = new Uint8Array(165); tokenAccount[45] = 1;
  for (const rpc of [mintRpc({ data, genesis: 'mainnet' }), mintRpc({ data, owner: MEMO_PROGRAM_ID }), mintRpc({ data: tokenAccount }), mintRpc({ data: new Uint8Array(82) }), mintRpc({ data, executable: true })]) {
    assert.equal((await validateMintAccount({ rpc, address: walletAddress })).valid, false);
  }
  const extensionMint = new Uint8Array(170); extensionMint.set(data); extensionMint[165] = 1; extensionMint[166] = 6; extensionMint[168] = 0;
  assert.equal((await validateMintAccount({ rpc: mintRpc({ data: extensionMint, owner: TOKEN_2022_PROGRAM_ID }), address: walletAddress })).valid, true);
  extensionMint[165] = 2;
  assert.equal((await validateMintAccount({ rpc: mintRpc({ data: extensionMint, owner: TOKEN_2022_PROGRAM_ID }), address: walletAddress })).valid, false);
});

test('raw wallet message signatures are checked against the expected address and exact bytes', () => {
  const f = fixture();
  const bytes = new Uint8Array(f.transaction.serializeMessage());
  assert.equal(verifyWalletSignature({ message: bytes, signature: new Uint8Array(f.transaction.signature), address: walletAddress }), true);
  assert.equal(verifyWalletSignature({ message: new Uint8Array([1, 2, 3]), signature: new Uint8Array(f.transaction.signature), address: walletAddress }), false);
});
