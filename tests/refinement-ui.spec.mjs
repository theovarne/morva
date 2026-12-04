// Focused refinement risks. Public references only; no wallet connection or writes.
import { test, expect } from '@playwright/test';
import { deriveBody } from '../lib/protocol.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const artifacts = new URL('../../../outputs/refinement-20261204/', import.meta.url);
test.beforeAll(async () => { await mkdir(artifacts, { recursive: true }); });

async function ready(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('#live-signature')).toHaveText('Signature valid');
  await expect(page.locator('#fingerprint-grid .weight-cell')).toHaveCount(256);
}

async function bodyDrawn(page) {
  await page.locator('#body-canvas').scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator('#body-canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    for (let at = 3; at < pixels.length; at += 4) if (pixels[at]) return true;
    return false;
  })).toBe(true);
}

async function captureReference(page, width) {
  await bodyDrawn(page);
  await page.evaluate(() => scrollTo(0, 0));
  const name = width === 390 ? 'mobile' : width === 1440 ? 'desktop' : String(width);
  await page.screenshot({ path: fileURLToPath(new URL(`after-${name}.png`, artifacts)) });
  await page.screenshot({ path: fileURLToPath(new URL(`after-${name}-full.png`, artifacts)), fullPage: true });
}

async function expectByteContext(page, index) {
  const nodeId = Math.floor(index / 8), start = nodeId * 8;
  await expect(page.locator('#body-canvas')).toHaveAttribute('data-selected-node', String(nodeId));
  await expect(page.locator('#body-canvas')).toHaveAttribute('data-selected-byte', String(index));
  await expect(page.locator('#node-inspector')).toHaveAttribute('data-node-id', String(nodeId));
  await expect(page.locator('#node-inspector')).toHaveAttribute('data-byte-index', String(index));
  await expect(page.locator('#node-inspector')).toHaveAttribute('data-byte-start', String(start));
  await expect(page.locator('#node-inspector')).toHaveAttribute('data-byte-end', String(start + 7));
  await expect(page.locator('#fingerprint-grid .weight-cell').nth(index)).toHaveAttribute('aria-pressed', 'true');
}

async function bodyEvent(page, action) {
  const event = page.evaluate(() => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { window.removeEventListener('milono:genome-selection', listen); reject(new Error('Body selection event was not emitted.')); }, 5000);
    function listen(event) { clearTimeout(timer); resolve(event.detail); }
    window.addEventListener('milono:genome-selection', listen, { once: true });
  }));
  await action();
  return event;
}

async function selectedBodyPoint(page) {
  await bodyDrawn(page);
  // Read the actually drawn highlight, not a private renderer instance or a
  // duplicate of the visual projection. Only a locked node uses alpha > 235.
  // Offscreen rendering pauses, so wait for its selected frame after returning
  // to the body rather than accepting a retained, unselected bitmap.
  let point;
  await expect.poll(async () => {
    point = await page.locator('#body-canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let x = 0, y = 0, count = 0;
    for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 3] > 235) {
      const index = at / 4; x += index % canvas.width; y += Math.floor(index / canvas.width); count++;
    }
    if (!count) return null;
    const bounds = canvas.getBoundingClientRect();
    return { x: (x / count + .5) * bounds.width / canvas.width, y: (y / count + .5) * bounds.height / canvas.height };
    });
    return Boolean(point);
  }, { message: 'The selected public node is visibly highlighted.' }).toBe(true);
  return point;
}

test('fingerprint boundaries commit exact eight-byte node groups; hover and focus remain previews', async ({ page }) => {
  await ready(page);
  for (const index of [0, 7, 8, 255]) {
    await page.locator('#fingerprint-grid .weight-cell').nth(index).click();
    await expectByteContext(page, index);
  }
  await page.locator('#fingerprint-grid .weight-cell').nth(16).hover();
  await expectByteContext(page, 255);
  await page.locator('#fingerprint-grid .weight-cell').nth(16).focus();
  await expectByteContext(page, 255);
  await page.locator('#fingerprint-grid .weight-cell').nth(16).press('Enter');
  await expectByteContext(page, 16);
  await page.locator('#fingerprint-grid .weight-cell').nth(23).press('Space');
  await expectByteContext(page, 23);
});

test('actual body click and keyboard synchronize fingerprint without advancing Enter or Space', async ({ page }) => {
  await ready(page);
  const archive = await page.evaluate(() => window.Milono.getArchive());
  const body = await deriveBody(archive.records[0].payload.data.source);
  // Pick a separated node using the published body data, avoiding ambiguous
  // overlapping hit targets without copying the renderer's canvas projection.
  const node = [...body.nodes].sort((left, right) => {
    const isolation = node => Math.min(...body.nodes.filter(other => other.id !== node.id).map(other => Math.hypot(node.x - other.x, node.y - other.y)));
    return isolation(right) - isolation(left);
  })[0];
  await page.locator('#fingerprint-grid .weight-cell').nth(node.id * 8 + 7).click();
  const point = await selectedBodyPoint(page);
  const event = await bodyEvent(page, () => page.locator('#body-canvas').click({ position: point }));
  expect(event).toEqual({ nodeId: node.id, byteIndex: node.id * 8, byteStart: node.id * 8, byteEnd: node.id * 8 + 7, source: 'body' });
  await expectByteContext(page, node.id * 8);
  const next = (node.id + 1) % 32;
  const keyboard = await bodyEvent(page, () => page.locator('#body-canvas').press('ArrowRight'));
  expect(keyboard.nodeId).toBe(next);
  await expectByteContext(page, next * 8);
  await page.locator('#body-canvas').press('Enter');
  await expectByteContext(page, next * 8);
  await page.locator('#body-canvas').press('Space');
  await expectByteContext(page, next * 8);
  // Selecting a different individual clears a body lock rather than retaining
  // an inspector whose coordinates belong to the previous specimen.
  await page.locator('[data-reference="1"]').click();
  await expect(page.locator('#live-identity')).not.toHaveAttribute('data-full-value', archive.specimen_id);
  await expect(page.locator('#node-inspector')).not.toBeVisible();
  await expect(page.locator('#body-canvas')).not.toHaveAttribute('data-selected-node', /.+/);
});

test('initial, Explore, Verify and A/B/C preserve trusted anchors, grouped paths and independent current state', async ({ page, request }) => {
  await ready(page);
  const manifest = await (await request.get('/references/index.json')).json();
  await expect(page.locator('#known-identity-result')).toHaveText('Matches trusted birth anchor');
  await page.locator('#explore-specimen').click();
  await expect(page.locator('#creation-feedback')).toHaveAttribute('data-phase', 'success');
  await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', manifest[0].id);
  await expect(page.locator('#known-identity-result')).toHaveText('Matches trusted birth anchor');
  for (const index of [1, 2, 0]) {
    await page.locator(`[data-reference="${index}"]`).click();
    await expect(page.locator('#origin-feedback')).toHaveAttribute('data-phase', 'success');
    await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', manifest[index].id);
    await page.locator('#verify-proof').click();
    await expect(page.locator('#verification-feedback')).toHaveAttribute('data-phase', 'success');
    await expect(page.locator('#proof-result')).toHaveText('Signature valid');
    await expect(page.locator('#known-identity-result')).toHaveText('Matches trusted birth anchor');
  }
  for (const [key, path] of [['source', 'generation'], ['key', 'signing'], ['head', 'history']]) {
    await page.locator(`[data-trace="${key}"]`).click();
    await expect(page.locator(`.trace-path[data-trace-path="${path}"]`)).toHaveClass(/is-active/);
    await expect(page.locator('.trace-path.is-active')).toHaveCount(1);
  }
  const original = await page.evaluate(() => window.Milono.getArchive());
  await page.locator('#ledger-strip .ledger-block').nth(1).click();
  await expect(page.locator('#ledger-viewing')).toContainText('Viewing record #1 of #2');
  await expect(page.locator('#transition-event')).toHaveText('Enter Tun');
  await expect(page.locator('#transition-state')).toHaveText('ACTIVE → TUN');
  await expect(page.locator('#transition-current')).toHaveAttribute('data-full-value', original.records[1].record_hash);
  await expect(page.locator('#live-state')).toHaveText('ACTIVE');
  await expect(page.locator('#states-current')).toContainText('Current state: ACTIVE');
  await page.locator('#ledger-latest').click();
  await expect(page.locator('#ledger-viewing')).toContainText('latest saved record');
  await expect(page.locator('#transition-current')).toHaveAttribute('data-full-value', original.records[2].record_hash);
  await expect(page.locator('#transition-event')).toHaveText('Wake Specimen');
  await expect(page.locator('#live-state')).toHaveText('ACTIVE');
  // Missing application registration is a separate observation, not a loss of
  // the manifest's trusted reference identity or a signature failure.
  await page.locator('#check-latest').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'empty');
  await expect(page.locator('#registry-result')).toHaveText('No registered archive found for this specimen.');
  await expect(page.locator('#known-identity-result')).toHaveText('Matches trusted birth anchor');
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(original);
  await page.locator('[data-reference="1"]').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'idle');
  await expect(page.locator('#registry-result')).not.toContainText('No registered archive found');
  await page.locator('[data-reference="0"]').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'idle');
});

test('registration service failure and a completed empty lookup remain distinct observations', async ({ page }) => {
  await ready(page);
  const original = await page.evaluate(() => window.Milono.getArchive());
  const request = '**/api/quantum?op=archive&**';
  await page.route(request, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'REGISTRY_UNAVAILABLE', message: 'Controlled QA registry outage.' } }) }));
  await page.locator('#check-latest').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'error');
  await expect(page.locator('#registry-result')).toContainText('Registration check failed');
  await expect(page.locator('#registry-result')).not.toContainText('Not checked');
  await expect(page.locator('#registry-result')).not.toContainText('No registered archive found');
  await page.unroute(request);
  await page.locator('#check-latest').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'empty');
  await expect(page.locator('#registry-result')).toHaveText('No registered archive found for this specimen.');
  await expect(page.locator('#live-signature')).toHaveText('Signature valid');
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(original);
});

test('switching references and importing the same identity clear previous copy experiments and query feedback', async ({ page }) => {
  await ready(page);
  await page.locator('[data-tamper="signature"]').click();
  await expect(page.locator('#tamper-diff')).toBeVisible();
  await page.locator('#check-latest').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'empty');
  await page.locator('[data-reference="1"]').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'idle');
  await expect(page.locator('#tamper-diff')).not.toBeVisible();
  await expect(page.locator('#tamper-details')).not.toBeVisible();
  await expect(page.locator('#survival-integrity')).toHaveText('Not tested');
  await expect(page.locator('#chamber-feedback')).toHaveText('');
  await page.locator('[data-reference="0"]').click();
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'idle');
  await expect(page.locator('#tamper-diff')).not.toBeVisible();
  const original = await page.evaluate(() => window.Milono.getArchive());
  await page.locator('[data-tamper="field"]').click();
  await expect(page.locator('#tamper-diff')).toBeVisible();
  await page.locator('#archive-file').setInputFiles({ name: 'qunorin-public-archive.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)) });
  await expect(page.locator('#live-view')).toHaveText('Public import / read-only');
  await expect(page.locator('#registry-result')).toHaveAttribute('data-phase', 'idle');
  await expect(page.locator('#tamper-diff')).not.toBeVisible();
  await expect(page.locator('#survival-integrity')).toHaveText('Not tested');
  await expect(page.locator('#chamber-feedback')).toHaveText('');
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(original);
});

test('four real copy experiments show exact differences; reset, local feedback and exported bytes preserve the original', async ({ page }, testInfo) => {
  await ready(page);
  const original = await page.evaluate(() => window.Milono.getArchive());
  await page.locator('.states .snode').nth(1).press('Enter');
  await expect(page.locator('#states-feedback')).toHaveAttribute('data-phase', 'error');
  await expect(page.locator('#states-feedback')).toContainText(/read.only/i);
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(original);
  for (const kind of ['field', 'signature', 'gap', 'key']) {
    await page.locator(`[data-tamper="${kind}"]`).click();
    await expect(page.locator('#chamber-feedback')).toHaveAttribute('data-phase', 'success');
    await expect(page.locator('#survival-integrity')).toHaveText('Rejected');
    await expect(page.locator('#survival-margin')).toHaveText('Unchanged');
    await expect(page.locator('#tamper-diff')).toBeVisible();
    const diff = page.locator('#tamper-diff dd');
    await expect(diff).toHaveCount(2);
    const before = await diff.nth(0).getAttribute('data-full-value');
    const after = await diff.nth(1).getAttribute('data-full-value');
    expect(before).not.toBe(after); expect(before).not.toContain('[object Object]');
    if (kind === 'field') { expect(before).toBe(original.records[0].payload.created_at); expect(after).toBe('2000-01-01T00:00:00.000Z'); }
    if (kind === 'signature') { expect(before).toBe(original.records[0].envelope.signature); expect(after.slice(1)).toBe(before.slice(1)); }
    if (kind === 'key') { expect(before).toBe(original.records[0].payload.data.public_key); expect(after.slice(1)).toBe(before.slice(1)); }
    if (kind === 'gap') { expect(JSON.parse(before)).toEqual({ record_type: 'TUN', sequence: 1, record_hash: original.records[1].record_hash }); expect(after).toBe('Removed from the test copy'); }
    await expect(page.locator('#tamper-details')).toBeVisible();
    expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(original);
    await page.locator('#reset-copy').click();
    await expect(page.locator('#chamber-feedback')).toHaveAttribute('data-phase', 'success');
    await expect(page.locator('#survival-integrity')).toHaveText('Accepted');
    await expect(page.locator('#tamper-diff')).not.toBeVisible();
    await expect(page.locator('#tamper-details')).not.toBeVisible();
    await expect(page.locator('#chamber-message')).toContainText('Original copy restored');
  }
  await page.locator('#export-archive').scrollIntoViewIfNeeded();
  const beforeExport = await page.evaluate(() => scrollY);
  const downloadEvent = page.waitForEvent('download');
  await page.locator('#export-archive').click();
  const download = await downloadEvent, file = testInfo.outputPath('reference-public-archive.json');
  await download.saveAs(file);
  const exported = await readFile(file, 'utf8'), size = Buffer.byteLength(exported, 'utf8');
  expect(JSON.parse(exported)).toEqual(original);
  const displayed = id => page.locator(id).innerText().then(text => Number(text.match(/[\d,]+/)[0].replaceAll(',', '')));
  expect(await displayed('#archive-export-size')).toBe(size);
  expect(await displayed('#metrics-export-size')).toBe(size);
  await expect(page.locator('#archive-feedback')).toHaveAttribute('data-phase', 'success');
  await expect(page.locator('#archive-feedback')).toContainText('download prepared');
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(500);
  expect(Math.abs(await page.evaluate(() => scrollY) - beforeExport)).toBeLessThan(200);
  const beforeImport = await page.evaluate(() => scrollY);
  await page.locator('#archive-file').setInputFiles(file);
  await expect(page.locator('#archive-feedback')).toHaveAttribute('data-phase', 'success');
  await expect(page.locator('#archive-feedback')).toContainText('opened read-only');
  await expect(page.locator('#live-view')).toHaveText('Public import / read-only');
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(500);
  expect(Math.abs(await page.evaluate(() => scrollY) - beforeImport)).toBeLessThan(250);
  expect(await page.evaluate(() => window.Milono.getArchive())).toEqual(original);
});

test.describe('responsive touch linkage', () => {
  test.use({ hasTouch: true });
  for (const width of [390, 430, 768, 1440]) {
    test(`${width}px keeps selected range visible and permits actual body tap`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 900 });
      await ready(page);
      await captureReference(page, width);
      await page.locator('#fingerprint-grid .weight-cell').nth(255).tap();
      await expectByteContext(page, 255);
      const point = await selectedBodyPoint(page);
      const selected = await bodyEvent(page, () => page.locator('#body-canvas').tap({ position: point }));
      expect(selected.nodeId).toBe(31); expect(selected.byteIndex).toBe(248);
      await expectByteContext(page, 248);
      const bounds = await page.locator('#node-inspector').boundingBox();
      const stage = await page.locator('.body-stage').boundingBox();
      const layout = await page.evaluate(() => ({
        viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
        overflow: [...document.querySelectorAll('body *')].flatMap(node => {
          const box=node.getBoundingClientRect();
          return box.width && (box.left < -1 || box.right > innerWidth+1) ? [{ tag:node.tagName,id:node.id,right:box.right,left:box.left }] : [];
        }).slice(0,20),
      }));
      await writeFile(new URL(`layout-${width}.json`, artifacts), JSON.stringify({width,layout,inspector:bounds,stage,selected},null,2));
      await page.screenshot({ path:fileURLToPath(new URL(`after-selection-${width}.png`,artifacts)) });
      expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
      expect(layout.documentWidth,JSON.stringify(layout)).toBeLessThanOrEqual(layout.viewport);
      await expect(page.locator('#social-links')).toBeHidden();
      await expect(page.locator('#social-links a')).toHaveCount(0);
    });
  }
});
