// Display-only rename coverage. No wallet or production writes are used here.
import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { SITE_CONFIG } from '../dist/assets/site-config.js';

const output = new URL('../../../outputs/qunorin-20261205/', import.meta.url);
const oldDisplay = /(?:\b(?:MILONO|MILNO|MORVA)\s|\bProjectMORVA\b|(?:milono|milno|morva)@)/i;
const displaySelectors = '.brand, .eyebrow, .intro, footer, .terminal-form label';
async function ready(page) {
  await expect(page.locator('#live-signature')).toHaveText('Signature valid');
  await expect(page.locator('#fingerprint-grid .weight-cell')).toHaveCount(256);
}

test('QUNORIN is static before scripts and stays consistent through load, selection and refresh', async ({ page, request }) => {
  const html = await (await request.get('/')).text();
  expect(html).toContain('<title>QUNORIN — Quantum Life Archive</title>');
  expect(html).toContain('data-brand="slug">qunorin</span>');
  expect(html).toContain('Quantum-born. Identity endures.');
  expect(html).not.toMatch(/ProjectMORVA|https:\/\/(?:x\.com|github\.com)\//);
  let release, first = true;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route('**/assets/app.js*', async route => {
    if (first) { first = false; await delayed; }
    await route.continue();
  });
  await page.addInitScript(({ displaySelectors }) => {
    window.__oldBrandFlashes = [];
    const old = /(?:\b(?:MILONO|MILNO|MORVA)\s|\bProjectMORVA\b|(?:milono|milno|morva)@)/i;
    new MutationObserver(() => {
      for (const node of document.querySelectorAll(displaySelectors)) {
        if (old.test(node.textContent)) window.__oldBrandFlashes.push(node.textContent);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, { displaySelectors });
  try {
    await page.goto('/', { waitUntil: 'commit' });
    await expect(page).toHaveTitle('QUNORIN — Quantum Life Archive');
    await expect(page.locator('.brand')).toHaveText('qunorin');
    await expect(page.locator('.eyebrow')).toContainText('QUNORIN');
    await expect(page.locator('#social-links a')).toHaveCount(0);
  } finally { release(); }
  await ready(page);
  const references = await (await request.get('/references/index.json')).json();
  for (const index of [1, 2, 0]) {
    await page.locator(`[data-reference="${index}"]`).click();
    await expect(page.locator('#origin-feedback')).toHaveAttribute('data-phase', 'success');
    await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', references[index].id);
    expect((await page.locator(displaySelectors).allTextContents()).join('\n')).not.toMatch(oldDisplay);
  }
  await page.locator('#terminal-input').fill('status');
  await page.locator('#terminal-input').press('Enter');
  await expect(page.locator('#terminal-output')).toContainText('qunorin@archive:~$ status');
  expect(await page.evaluate(() => window.__oldBrandFlashes)).toEqual([]);
  await page.reload(); await ready(page);
  await expect(page).toHaveTitle('QUNORIN — Quantum Life Archive');
  expect(await page.evaluate(() => window.__oldBrandFlashes)).toEqual([]);
  expect((await page.locator(displaySelectors).allTextContents()).join('\n')).not.toMatch(oldDisplay);
  expect(await page.evaluate(() => window.Qunorin === window.Milono)).toBe(true);
  await expect(page.locator('#social-links')).toBeHidden();
  expect(await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => new URL(node.href).hostname).filter(host => ['x.com','www.x.com','twitter.com','github.com','www.github.com'].includes(host)))).toEqual([]);
  await expect(page.locator('meta[name="twitter:site"], meta[name="twitter:creator"]')).toHaveCount(0);
  await expect(page.locator('.ca')).toHaveCount(1);
  await expect(page.locator('#contract-address')).toBeEmpty();
  await expect(page.locator('#live-identity')).toHaveAttribute('data-full-value', /^milono:[a-f0-9]{64}$/);
});

test('manifest, icons and sharing metadata use the new brand without redrawing the organism', async ({ page, request }) => {
  await page.goto('/'); await ready(page);
  const manifestURL = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(manifestURL).toContain(`v=${SITE_CONFIG.assetVersion}`);
  const manifest = await (await request.get(manifestURL)).json();
  expect(manifest.name).toBe('QUNORIN'); expect(manifest.short_name).toBe('QUNORIN');
  expect(manifest.icons.map(icon => icon.sizes)).toEqual(['192x192', '512x512']);
  for (const selector of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
    await expect(page.locator(selector)).toHaveAttribute('content', SITE_CONFIG.description);
  }
  for (const selector of ['meta[property="og:title"]', 'meta[name="twitter:title"]']) {
    await expect(page.locator(selector)).toHaveAttribute('content', 'QUNORIN — Quantum Life Archive');
  }
  const og = await page.locator('meta[property="og:image"]').getAttribute('content');
  expect(new URL(og).pathname).toBe('/brand/og-image.png');
  expect(new URL(og).searchParams.get('v')).toBe('20261205-qunorin');
  expect(og).not.toMatch(/qunorin\.(?:xyz|com|io)/i);
  for (const [file, width, height] of [['favicon-16.png',16,16], ['favicon-32.png',32,32], ['favicon-48.png',48,48], ['apple-touch-icon.png',180,180], ['icon-192.png',192,192], ['icon-512.png',512,512], ['og-image.png',1200,630], ['qunorin-logo.png',1024,1024]]) {
    const dimensions = await page.evaluate(async file => {
      const img = new Image(); img.src = `/brand/${file}?v=20261205-qunorin`; await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }, file);
    expect(dimensions, file).toEqual([width, height]);
  }
  const svg = await (await request.get('/brand/favicon.svg')).text();
  expect(svg).toContain('QUNORIN'); expect(svg).not.toMatch(/MORVA|MILONO/);
  const current = await readFile(new URL('../dist/brand/qunorin-mark.png', import.meta.url));
  const original = await readFile(new URL('../dist/brand/morva-mark.png', import.meta.url));
  expect(createHash('sha256').update(current).digest('hex')).toBe(createHash('sha256').update(original).digest('hex'));
  const ico = await (await request.get('/favicon.ico')).body();
  expect(ico.readUInt16LE(2)).toBe(1); expect(ico.readUInt16LE(4)).toBe(3);
});

test('four widths retain the existing console, unobstructed wordmark/CA and real body linkage', async ({ page }) => {
  await mkdir(output, { recursive: true });
  const errors = [], metrics = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [390, 430, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 900 });
    await page.goto('/'); await ready(page);
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.evaluate(() => {
      const rect = selector => { const b = document.querySelector(selector).getBoundingClientRect(); return { x:b.x, y:b.y, width:b.width, height:b.height, right:b.right, bottom:b.bottom }; };
      return { viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth, brand: rect('.brand'), ca: rect('.ca'), sections: [...document.querySelectorAll('section')].map(node => ({ id:node.id, height:Math.round(node.getBoundingClientRect().height) })) };
    });
    expect(layout.documentWidth).toBeLessThanOrEqual(width + 1);
    expect(layout.brand.x).toBeGreaterThanOrEqual(0); expect(layout.brand.right).toBeLessThan(layout.ca.x);
    expect(layout.ca.right).toBeLessThanOrEqual(width);
    await expect(page.locator('#social-links')).toBeHidden();
    await expect(page.locator('section')).toHaveCount(20);
    for (const name of ['Live specimen','The body','Genesis trace','Genome fingerprint','Integrity chamber','Transition ledger','Signature verifier','Specimen comparison','My Archive','Protocol','Lab terminal']) await expect(page.getByRole('heading',{name,exact:true})).toHaveCount(1);
    for (const selector of ['#body-canvas','#fingerprint-grid','#ledger-strip','#archive-file','#key-file','#terminal-input']) await expect(page.locator(selector)).toHaveCount(1);
    await page.locator('#fingerprint-grid .weight-cell').nth(37).click();
    await expect(page.locator('#weight-origin')).toHaveText('Node 4 · bytes 32–39');
    await page.locator('#body-canvas').scrollIntoViewIfNeeded();
    await expect.poll(() => page.locator('#body-canvas').evaluate(canvas => canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((value,index) => index%4===3 && value>0))).toBe(true);
    await page.locator('#body-canvas').screenshot({ path: new URL(`after-${width}-body.png`, output).pathname });
    await page.evaluate(() => scrollTo(0,0));
    for (const fullPage of [false,true]) await page.screenshot({ path:new URL(`after-${width}${fullPage?'-full':''}.png`, output).pathname, fullPage });
    metrics.push({width,...layout});
  }
  expect(errors).toEqual([]);
  await writeFile(new URL('after-visual.json', output), JSON.stringify({capturedAt:new Date().toISOString(),scope:'Isolated local QA browser; public reference only; no wallet or writes.',metrics,errors},null,2)+'\n');
});
