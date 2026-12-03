import { createHash, randomUUID } from 'node:crypto';
import { ServiceError } from './errors.mjs';
import { readLimitedText } from './http.mjs';

export const QRNG_ENDPOINT = 'https://lfdr.de/qrng_api/qrng?length=32&format=HEX';
export const QRNG_DOCUMENTATION = 'https://www.lfdr.de/QRNG/';
export const QRNG_ENDPOINT_ID = 'lfd-quantis-32-hex-v1';

export function createLfdProvider({ fetchImpl = fetch, clock = () => new Date(), timeoutMs = 8000 } = {}) {
  let busy = false;
  let last = { available: false, checked_at: null, message: 'Source availability has not been checked in this server instance.' };
  return {
    status() { return { ...last, provider_name: 'LfD / ID Quantique Quantis PCIe', endpoint_id: QRNG_ENDPOINT_ID, documentation: QRNG_DOCUMENTATION }; },
    async collect() {
      if (busy) throw new ServiceError(429, 'SOURCE_BUSY', 'A source request is in progress. Please try again shortly.');
      busy = true;
      try {
        // Never accept an endpoint supplied by a browser or an imported archive.
        const response = await fetchImpl(QRNG_ENDPOINT, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }, cache: 'no-store' });
        if (!response.ok) throw new Error('provider response');
        const text = await readLimitedText(response, 4096);
        const data = JSON.parse(text);
        if (data.length !== 32 || typeof data.qrn !== 'string' || !/^[0-9a-fA-F]{64}$/.test(data.qrn)) throw new Error('provider format');
        const collectedAt = clock().toISOString();
        const sample = data.qrn.toLowerCase();
        last = { available: true, checked_at: collectedAt, message: 'The latest request returned a valid 32-byte sample.' };
        return {
          provider_name: 'LfD / ID Quantique Quantis PCIe', endpoint_id: QRNG_ENDPOINT_ID,
          collected_at: collectedAt, sample_bytes: sample,
          sample_digest: createHash('sha256').update(Buffer.from(sample, 'hex')).digest('hex'),
          collection_id: `lfd:${randomUUID()}`, provider_receipt: null
        };
      } catch {
        last = { available: false, checked_at: clock().toISOString(), message: 'The quantum source could not be reached or returned an invalid response.' };
        throw new ServiceError(503, 'SOURCE_UNAVAILABLE', 'The quantum source is unavailable. Existing archives can still be inspected. Please retry creation later.');
      } finally { busy = false; }
    }
  };
}
