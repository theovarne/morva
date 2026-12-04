// Browser integration, not live extension acceptance or a Solana transaction test.
// Only source acquisition is replayed. The wallet challenge signature, SLH-DSA
// Worker operations, HTTP validation and SQLite registration are real.
import { test, expect } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createSQLiteStore } from '../lib/server/store.mjs';
import { verifyArchive } from '../lib/protocol.mjs';

const PASSWORD = 'QA-only key backup passphrase 2026';
let qaStore, sourceBatch;
test.beforeAll(async () => {
  if (!process.env.MILONO_QA_SQLITE_PATH) throw new Error('Missing isolated QA SQLite path.');
  qaStore = await createSQLiteStore(process.env.MILONO_QA_SQLITE_PATH);
  await mkdir(new URL('../../../outputs/refinement-20261204/', import.meta.url), { recursive: true });
  const reference = JSON.parse(await readFile(new URL('../dist/references/reference-a.json', import.meta.url), 'utf8'));
  expect((await verifyArchive(reference)).valid).toBe(true);
  sourceBatch = reference.records[0].payload.data.source;
  expect(createHash('sha256').update(Buffer.from(sourceBatch.sample_bytes, 'hex')).digest('hex')).toBe(sourceBatch.sample_digest);
});
test.afterAll(async () => { await qaStore?.close?.(); });

async function replayPublicSource(page) {
  // Preserve the real historical collection time. QA replay is not a new QRNG job.
  const source = { ...structuredClone(sourceBatch), collection_id: `qa:replayed-public-collection:${randomUUID()}` };
  await qaStore.put('collection', source.collection_id, { source, used_by: null }, { nx: true });
  await page.route(url => url.pathname === '/api/quantum' && url.searchParams.get('op') === 'source', async route => {
    expect(route.request().method()).toBe('GET');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(source) });
  });
  return source;
}

async function installTestSolanaWallet(page, { rejectConnection = false, rejectFirstMessage = false } = {}) {
  await page.addInitScript(({ rejectConnection, rejectFirstMessage }) => {
    // Test-context injection only. The private key is a non-exportable CryptoKey
    // in closure memory; no secret bytes or keypair file enter fixtures/traces.
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    const base58 = bytes => {
      let number = 0n; for (const byte of bytes) number = number * 256n + BigInt(byte);
      let output = ''; while (number) { output = alphabet[Number(number % 58n)] + output; number /= 58n; }
      for (const byte of bytes) { if (byte) break; output = '1' + output; } return output;
    };
    const listeners = new Map();
    let publicKey, messageCount = 0;
    const keys = crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']).then(async pair => {
      const address = base58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
      publicKey = Object.freeze({ toBase58: () => address, toString: () => address });
      return pair;
    });
    const provider = {
      isPhantom: true,
      get publicKey() { return publicKey ?? null; },
      async connect() {
        if (rejectConnection) throw Object.assign(new Error('QA test wallet: user rejected connection.'), { code: 4001 });
        await keys; return { publicKey };
      },
      async disconnect() { for (const listener of listeners.get('disconnect') ?? []) listener(); },
      on(event, listener) { const set = listeners.get(event) ?? new Set(); listeners.set(event, set); set.add(listener); },
      off(event, listener) { listeners.get(event)?.delete(listener); },
      async signMessage(message) {
        messageCount++;
        if (rejectFirstMessage && messageCount === 1) throw Object.assign(new Error('QA test wallet: user rejected ownership message.'), { code: 4001 });
        const pair = await keys;
        return { publicKey, signature: new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message)) };
      },
      async signTransaction() { throw new Error('QA safety: blockchain transaction signing is disabled.'); },
    };
    Object.defineProperty(window, 'phantom', { value: Object.freeze({ solana: provider }), configurable: true });
  }, { rejectConnection, rejectFirstMessage });
}

function captureErrors(page) {
  const errors = []; page.on('pageerror', error => errors.push(error.message)); return errors;
}
async function ready(page) {
  await page.goto('/');
  await expect(page.locator('#live-signature')).toHaveText('Signature valid');
  await expect(page.locator('#fingerprint-grid .weight-cell')).toHaveCount(256);
  await expect(page.locator('#status-registry')).toHaveText('Available');
  await expect(page.locator('#operation-status')).not.toContainText('Opening');
}
async function captureReference(page, view) {
  // Offscreen canvases deliberately pause. Draw the actual reference body once
  // while visible, then retain that real bitmap in the full-page comparison.
  await page.locator('#body-canvas').scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator('#body-canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    for (let index = 3; index < pixels.length; index += 4) if (pixels[index] !== 0) return true;
    return false;
  })).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  const name = view === 'mobile' ? 'mobile-375' : view;
  await page.screenshot({ path: fileURLToPath(new URL(`../../../outputs/refinement-20261204/after-${name}.png`, import.meta.url)) });
  await page.screenshot({ path: fileURLToPath(new URL(`../../../outputs/refinement-20261204/after-${name}-full.png`, import.meta.url)), fullPage: true });
}
async function connect(page) {
  await page.locator('#connect-wallet').click();
  await expect(page.locator('#wallet-dialog')).toBeVisible();
  await page.locator('#wallet-choices').getByRole('button', { name: 'Phantom', exact: true }).click();
  await expect(page.locator('#wallet-dialog')).not.toBeVisible();
  await expect(page.locator('#wallet-status')).toContainText('Phantom');
  await expect(page.locator('#connect-wallet')).toHaveText('Disconnect wallet');
}
async function create(page) {
  await page.locator('#create-specimen').click();
  await expect(page.locator('#action-dialog')).toBeVisible();
  await page.locator('#key-password').fill(PASSWORD);
  await page.locator('#save-consent').check();
  await page.locator('#dialog-submit').click();
  await expect(page.locator('#action-dialog')).not.toBeVisible({ timeout: 120000 });
  await expect(page.locator('#registry-result')).toHaveText('Latest registered with QUNORIN');
  await expect(page.locator('#live-state')).toHaveText('ACTIVE');
  await expect(page.locator('#live-epoch')).toHaveText('0');
}
async function terminal(page, command) {
  await page.locator('#terminal-input').fill(command); await page.locator('#terminal-input').press('Enter');
}
async function downloadJSON(page, button, testInfo, fileName) {
  const pending = page.waitForEvent('download'); await page.locator(button).click();
  const download = await pending, outputPath = testInfo.outputPath(fileName);
  await download.saveAs(outputPath);
  const text = await readFile(outputPath, 'utf8');
  return { text, value: JSON.parse(text), path: outputPath };
}

test('reference archive, public-only API, genome/canvas/terminal and rejected tamper copy', async ({ page }) => {
  const errors = captureErrors(page); await ready(page);
  await captureReference(page, 'desktop');
  await expect(page).toHaveTitle(/QUNORIN/);
  await expect(page.locator('.brand')).toHaveText(/qunorin/i);
  await expect(page.locator('#contract-address')).toBeEmpty();
  await expect(page.locator('#live-view')).toHaveText('Reference / read-only');
  await expect(page.locator('#seal-button')).toBeDisabled();
  const publicState = await page.evaluate(() => ({ keys: Object.keys(window.Milono).sort(), state: window.Milono.getState(), archive: window.Milono.getArchive() }));
  expect(publicState.keys).toEqual(['getArchive', 'getState', 'verify']);
  expect(publicState.state.reference).toBe(true);
  expect(publicState.archive.records.map(record => record.payload.record_type)).toEqual(['GENESIS', 'TUN', 'WAKE']);
  expect(JSON.stringify(publicState)).not.toMatch(/secret_key|private_key|password|passphrase/i);
  await expect(page.locator('#ledger-strip .ledger-block')).toHaveCount(3);
  expect(await page.locator('#ledger-strip .ledger-block').evaluateAll(cards => cards.every(card => card.getBoundingClientRect().width >= 100))).toBe(true);
  await page.getByRole('button', { name: 'Inspect signed link 0 to 1', exact: true }).click();
  await expect(page.locator('#transition-current')).toHaveAttribute('data-full-value', publicState.archive.records[1].record_hash);
  await expect(page.locator('#transition-previous')).toHaveAttribute('data-full-value', publicState.archive.records[0].record_hash);
  await page.locator('#body-canvas').scrollIntoViewIfNeeded();
  const before = await page.locator('#body-canvas').evaluate(canvas => canvas.toDataURL());
  await expect.poll(() => page.locator('#body-canvas').evaluate(canvas => canvas.toDataURL())).not.toBe(before);
  await page.locator('#fingerprint-grid .weight-cell').nth(37).click();
  await expect(page.locator('.weight-index')).toHaveText('GENOME[37]');
  await expect(page.locator('#weight-origin')).toHaveText('Node 4 · bytes 32–39');
  await page.locator('[data-trace="sample"]').click();
  await expect(page.locator(`#trace-inspector-data dd[data-full-value="${sourceBatch.sample_bytes}"]`)).toHaveCount(1);
  await terminal(page, 'inspect identity');
  await expect(page.locator('#terminal-output')).toContainText(publicState.archive.specimen_id);
  const terminalSecret = 'QA-only-DoNotEcho-2026';
  await terminal(page, `create ${terminalSecret}`);
  await expect(page.locator('#terminal-output')).toContainText('[unrecognized command]');
  expect((await page.locator('body').innerText()).toLowerCase()).not.toContain(terminalSecret.toLowerCase());
  await expect(page.locator('#terminal-input')).toHaveValue('');
  await page.locator('[data-tamper="signature"]').click();
  await expect(page.locator('#survival-integrity')).toHaveText('Rejected');
  await expect(page.locator('#survival-margin')).toHaveText('Unchanged');
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(publicState.archive);
  await page.locator('[data-reference="1"]').click();
  await expect(page.locator('#live-identity')).not.toHaveAttribute('data-full-value', publicState.archive.specimen_id);
  await expect(page.locator('#live-signature')).toHaveText('Signature valid');
  expect(errors).toEqual([]);
});

test('real Worker and SQLite: create, register, seal, export, read-only import, key restore, verify and wake', async ({ page, request }, testInfo) => {
  test.setTimeout(360000);
  const errors = captureErrors(page), source = await replayPublicSource(page);
  await installTestSolanaWallet(page); await ready(page); await connect(page); await create(page);
  const genesis = await page.evaluate(() => window.Milono.getArchive());
  expect(genesis.records[0].payload.data.source).toEqual(source);
  expect(genesis.ownership_proofs).toHaveLength(1);
  expect(genesis.ownership_proofs[0].wallet_signature).toMatch(/^[0-9a-f]{128}$/);
  const registeredBirth = await request.get('/api/quantum', { params: { op: 'archive', id: genesis.specimen_id } });
  expect(registeredBirth.ok()).toBe(true); expect(await registeredBirth.json()).toEqual(genesis);
  expect((await qaStore.get('specimen', genesis.specimen_id)).archive).toEqual(genesis);
  // One read-only lookup fails; the next actual signed save must replace that
  // stale observation with its fresh, independently confirmed registry head.
  const headLookup = url => url.pathname === '/api/quantum' && url.searchParams.get('op') === 'head' && url.searchParams.get('id') === genesis.specimen_id;
  const headError = 'QA: registered head temporarily unavailable.';
  let failedHeadLookups = 0;
  await page.route(headLookup, async route => {
    expect(route.request().method()).toBe('GET'); failedHeadLookups++;
    await route.fulfill({ status:503, contentType:'application/json', body:JSON.stringify({error:{code:'REGISTRY_UNAVAILABLE',message:headError}}) });
  });
  try {
    await page.locator('#check-latest').click();
    await expect(page.locator('#verification-feedback')).toHaveAttribute('data-phase','error');
    await expect(page.locator('#verification-feedback')).toContainText(headError);
    await expect(page.locator('#registry-result')).toHaveAttribute('data-phase','error');
    await expect(page.locator('#registry-result')).toContainText(headError);
    expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(genesis);
    await expect(page.locator('#live-state')).toHaveText('ACTIVE');
  } finally { await page.unroute(headLookup); }
  expect(failedHeadLookups).toBe(1);
  await page.locator('#seal-button').click();
  await expect(page.locator('#live-state')).toHaveText('TUN', { timeout: 90000 });
  await expect(page.locator('#live-epoch')).toHaveText('1');
  await expect(page.locator('#registry-result')).toHaveText('Latest registered with QUNORIN');
  await expect(page.locator('#registry-result')).not.toHaveAttribute('data-phase','error');
  const sealed = await downloadJSON(page, '#export-archive', testInfo, 'sealed-public-archive.json');
  expect(sealed.value.records.map(record => record.payload.record_type)).toEqual(['GENESIS', 'TUN']);
  expect(sealed.value.records[1].payload.previous_record_hash).toBe(sealed.value.records[0].record_hash);
  expect(JSON.stringify(sealed.value)).not.toMatch(/secret_key|private_key|password|passphrase/i);
  await page.locator('details.key-controls summary').click();
  const backup = await downloadJSON(page, '#export-key', testInfo, 'encrypted-key-backup.json');
  expect(backup.value.schema_version).toBe('milono.key-backup.v1');
  expect(backup.text).not.toContain(PASSWORD); expect(backup.text).not.toMatch(/secret_key|private_key/i);
  await page.locator('#lock-key').click(); await expect(page.locator('#key-status')).toContainText('locked');
  await page.reload();
  await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', genesis.specimen_id);
  await expect(page.locator('#live-state')).toHaveText('TUN');
  await expect(page.locator('#key-status')).toContainText('locked');
  await expect(page.locator('#wake-button')).toBeDisabled();
  await page.locator('#archive-file').setInputFiles(sealed.path);
  await expect(page.locator('#operation-status')).toContainText('read-only');
  await expect(page.locator('#live-view')).toHaveText('Public import / read-only');
  await expect(page.locator('#wake-button')).toBeDisabled();
  // Use the actual restoration UI, never a private controller or Worker handle.
  await page.locator('#key-file').setInputFiles(backup.path);
  await expect(page.locator('#action-dialog')).toBeVisible();
  await page.locator('#key-password').fill('incorrect QA passphrase'); await page.locator('#dialog-submit').click();
  await expect(page.locator('#key-feedback')).toHaveAttribute('data-phase', 'error', { timeout: 90000 });
  await expect(page.locator('#dialog-feedback')).toContainText('Backup password is incorrect or the authenticated backup is damaged');
  await expect(page.locator('#key-password')).toBeEnabled();
  await expect(page.locator('#action-dialog')).toBeVisible();
  await expect(page.locator('#wake-button')).toBeDisabled();
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(sealed.value);
  await page.locator('#key-password').fill(PASSWORD); await page.locator('#dialog-submit').click();
  await expect(page.locator('#action-dialog')).not.toBeVisible({ timeout: 90000 });
  await expect(page.locator('#key-status')).toHaveText('Matching signing key unlocked on this device');
  await expect(page.locator('#registry-result')).toHaveText('Latest registered with QUNORIN');
  await page.locator('#verify-proof').click(); await expect(page.locator('#proof-result')).toHaveText('Signature valid');
  await terminal(page, 'wake');
  await expect(page.locator('#live-state')).toHaveText('ACTIVE', { timeout: 90000 });
  await expect(page.locator('#live-epoch')).toHaveText('2');
  const awake = await page.evaluate(() => window.Milono.getArchive());
  expect(awake.specimen_id).toBe(genesis.specimen_id);
  expect(awake.records.map(record => record.payload.record_type)).toEqual(['GENESIS', 'TUN', 'WAKE']);
  expect(awake.records[0]).toEqual(genesis.records[0]);
  const serverHead = await request.get('/api/quantum', { params: { op: 'head', id: awake.specimen_id } });
  expect(serverHead.ok()).toBe(true); expect((await serverHead.json()).record_hash).toBe(awake.records[2].record_hash);
  expect((await qaStore.get('specimen', awake.specimen_id)).head.sequence).toBe(2);
  await page.screenshot({ path: testInfo.outputPath('desktop-registered-archive.png'), fullPage: true });
  await page.reload(); await expect(page.locator('#live-signature')).toHaveText('Signature valid');
  await expect(page.locator('#archive-list button')).toHaveCount(1);
  await expect(page.locator('#archive-list button[aria-current="true"]')).toHaveCount(1);
  await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', genesis.specimen_id);
  await expect(page.locator('#live-state')).toHaveText('ACTIVE');
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(awake);
  await expect(page.locator('#wake-button')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('missing wallet does not claim ownership or register a specimen', async ({ page }) => {
  const errors = captureErrors(page); await ready(page);
  const referenceId = await page.locator('#live-identity').getAttribute('data-full-value');
  await page.locator('#create-specimen').click();
  await expect(page.locator('#wallet-dialog')).toBeVisible();
  await expect(page.locator('#wallet-feedback')).toContainText('No compatible Solana wallet');
  await expect(page.locator('#wallet-choices button')).toHaveCount(0);
  await expect(page.locator('#action-dialog')).not.toBeVisible();
  await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', referenceId); expect(errors).toEqual([]);
});

test('wallet connection rejection is visible and leaves the reference archive intact', async ({ page }) => {
  const errors = captureErrors(page); await installTestSolanaWallet(page, { rejectConnection: true }); await ready(page);
  const reference = await page.evaluate(() => window.Milono.getArchive());
  await page.locator('#connect-wallet').click();
  await page.locator('#wallet-choices').getByRole('button', { name: 'Phantom' }).click();
  await expect(page.locator('#operation-status')).toContainText(/reject/i);
  await expect(page.locator('#wallet-status')).toContainText('DISCONNECTED');
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(reference); expect(errors).toEqual([]);
});

test('rejected ownership preserves an encrypted draft and retries the same birth without recreating it', async ({ page, request }) => {
  const errors = captureErrors(page);
  await replayPublicSource(page);
  await installTestSolanaWallet(page, { rejectFirstMessage: true });
  await ready(page); await connect(page);
  await page.locator('#create-specimen').click();
  await page.locator('#key-password').fill(PASSWORD); await page.locator('#save-consent').check();
  await page.locator('#dialog-submit').click();
  await expect(page.locator('#dialog-feedback')).toContainText(/reject/i, { timeout: 120000 });
  await expect(page.locator('#live-state')).toHaveText('Not registered');
  const draft = await page.evaluate(() => window.Milono.getArchive());
  expect(draft.records).toHaveLength(1); expect(draft.ownership_proofs).toHaveLength(0);
  const absent = await request.get('/api/quantum', { params: { op: 'archive', id: draft.specimen_id } });
  expect(absent.status()).toBe(404);
  await page.locator('.dialog-close').click();
  await page.locator('#retry-submission').click();
  await expect(page.locator('#registry-result')).toHaveText('Latest registered with QUNORIN', { timeout: 120000 });
  await expect(page.locator('#live-state')).toHaveText('ACTIVE');
  const retried = await page.evaluate(() => window.Milono.getArchive());
  expect(retried.specimen_id).toBe(draft.specimen_id);
  expect(retried.records).toEqual(draft.records);
  expect(retried.ownership_proofs).toHaveLength(1);
  expect((await qaStore.get('specimen', draft.specimen_id)).head.sequence).toBe(0);
  expect(errors).toEqual([]);
});

test('375px mobile reference remains usable without overflow and honors reduced motion', async ({ page }, testInfo) => {
  const errors = captureErrors(page);
  await page.setViewportSize({ width: 375, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' }); await ready(page);
  await captureReference(page, 'mobile');
  const layout = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('body *')].map(node => { const rect = node.getBoundingClientRect(), style = getComputedStyle(node); return { node: node.tagName, id: node.id, className: typeof node.className === 'string' ? node.className : '', width: rect.width, right: rect.right, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, overflowX: style.overflowX }; }).filter(node => node.right > innerWidth + 1 || node.overflowX === 'visible' && node.scrollWidth > node.clientWidth + 1).slice(0, 20);
    const text = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) { const range = document.createRange(); range.selectNodeContents(walker.currentNode); for (const rect of range.getClientRects()) if (rect.right > innerWidth + 1) text.push({ parent: walker.currentNode.parentElement?.outerHTML.slice(0, 180), right: rect.right }); }
    return { width: document.documentElement.scrollWidth, viewport: innerWidth, boxes, text: text.slice(0, 12) };
  });
  expect(layout.width, JSON.stringify(layout)).toBeLessThanOrEqual(layout.viewport);
  await expect(page.locator('.brand')).toBeVisible(); await expect(page.locator('#social-links')).toBeHidden(); await expect(page.locator('#social-links a')).toHaveCount(0);
  await expect(page.locator('#contract-address')).toBeEmpty();
  await page.locator('#body-canvas').scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const reducedFrame = await page.locator('#body-canvas').evaluate(canvas => canvas.toDataURL());
  await page.waitForTimeout(120);
  expect(await page.locator('#body-canvas').evaluate(canvas => canvas.toDataURL())).toBe(reducedFrame);
  await page.locator('#fingerprint-grid .weight-cell').nth(255).click();
  await expect(page.locator('.weight-index')).toHaveText('GENOME[255]');
  await terminal(page, 'status'); await expect(page.locator('#terminal-output')).toContainText('READ ONLY');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('mobile-375.png'), fullPage: true }); expect(errors).toEqual([]);
});
