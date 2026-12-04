import test from 'node:test';
import assert from 'node:assert/strict';
import { brandMetadata } from '../scripts/build-brand.mjs';
import { SITE_CONFIG } from '../dist/assets/site-config.js';

test('official display URL is explicit and cannot be replaced by a deployment host in a production build', () => {
  const metadata = brandMetadata({ VERCEL_ENV:'production', VERCEL_URL:'build.vercel.app' });
  assert.equal(metadata.url,SITE_CONFIG.publicUrl);
  assert.equal(metadata.preview,false);
  assert.equal(metadata.title,'QUNORIN — Quantum Life Archive');
  assert.equal(SITE_CONFIG.x,'');
  assert.equal(SITE_CONFIG.github,'');
  assert.equal(SITE_CONFIG.ca,'');
});

test('preview metadata uses only its supplied actual HTTPS origin and requires that origin', () => {
  const metadata = brandMetadata({ VERCEL_ENV:'preview', VERCEL_URL:'build.vercel.app' });
  assert.equal(metadata.preview,true);
  assert.equal(metadata.url,'https://build.vercel.app/');
  assert.throws(()=>brandMetadata({ VERCEL_ENV:'preview' }),/actual VERCEL_URL/);
  for(const host of ['build.vercel.app/path','name:password@build.vercel.app','build.vercel.app/?origin=other']) {
    assert.throws(()=>brandMetadata({ VERCEL_ENV:'preview', VERCEL_URL:host }),/HTTPS origin/);
  }
});
