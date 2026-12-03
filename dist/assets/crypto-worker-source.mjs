import * as protocol from '../../lib/protocol.mjs';

// Plaintext signing material never leaves this worker, including on import.
const signers = new Map();
const requireSigner = handle => {
  const signer = signers.get(handle);
  if (!signer) throw new Error('Unlock the matching signing key first.');
  return signer;
};
const methods = {
  async createSigner() {
    const signer = await protocol.generateKeyPair();
    const handle = crypto.randomUUID();
    signers.set(handle, signer);
    return { handle, publicKey: signer.publicKey };
  },
  async genesis({ handle, input }) {
    const signer = requireSigner(handle);
    if (input.publicKey !== signer.publicKey) throw new Error('Signing key does not match genesis.');
    return protocol.createGenesis(input, signer.secretKey);
  },
  async event({ handle, input }) {
    return protocol.createEvent(input, requireSigner(handle).secretKey);
  },
  async binding({ handle, payload }) {
    return protocol.signBinding(payload, requireSigner(handle).secretKey);
  },
  async protect({ handle, identity, password }) {
    const signer = requireSigner(handle);
    return protocol.protectKey({ ...identity, ...signer }, password);
  },
  async restore({ backup, password, expectedPublicKey, expectedSpecimenId, expectedGenesisHash }) {
    const signer = await protocol.restoreKey(backup, password);
    if (signer.publicKey !== expectedPublicKey || signer.specimenId !== expectedSpecimenId || signer.genesisHash !== expectedGenesisHash) {
      throw new Error('This key backup belongs to a different genesis archive.');
    }
    const handle = crypto.randomUUID();
    signers.set(handle, signer);
    return { handle, publicKey: signer.publicKey };
  },
  async lock({ handle }) {
    const signer = signers.get(handle);
    if (signer && signer.secretKey instanceof Uint8Array) signer.secretKey.fill(0);
    signers.delete(handle);
    return { locked: true };
  },
  async verify({ archive, options }) { return protocol.verifyArchive(archive, options); },
  async parse({ text }) { return protocol.parseArchive(text); },
  async body({ source }) { return protocol.deriveBody(source); },
  async fingerprint({ publicKey }) { return protocol.publicKeyFingerprint(publicKey); },
};
self.onmessage = async ({ data }) => {
  const { id, method, args } = data;
  try {
    if (!Object.hasOwn(methods, method)) throw new Error('Unsupported cryptographic operation.');
    const result = await methods[method](args || {});
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: { message: String(error.message || 'Operation failed'), code: error.code || null } });
  }
};
