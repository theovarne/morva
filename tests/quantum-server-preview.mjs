import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('local preview routes raw API requests, serves modules and keeps dependency folders private', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'milono-preview-'));
  const probe = createServer(); await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['scripts/serve.mjs'], { cwd: new URL('..', import.meta.url), env: { ...process.env, VERCEL: '', NODE_ENV: 'development', MILONO_PORT: String(port), MILONO_PUBLIC_ORIGIN: origin, MILONO_SQLITE_PATH: join(directory, 'registry.sqlite'), UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', KV_REST_API_URL: '', KV_REST_API_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once('exit', resolve); }); await rm(directory, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Preview did not start')), 5000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Preview exited: ${code}`)); });
    child.stdout.on('data', chunk => { if (String(chunk).includes('QUNORIN research console')) { clearTimeout(timer); resolve(); } });
  });
  const root = await fetch(origin); assert.equal(root.status, 200); assert.match(root.headers.get('content-type'), /text\/html/); assert.equal(root.headers.get('x-content-type-options'), 'nosniff'); assert.match(root.headers.get('content-security-policy'), /worker-src 'self' blob:/);
  const module = await fetch(`${origin}/assets/wallet-source.mjs`); assert.equal(module.status, 200); assert.match(module.headers.get('content-type'), /text\/javascript/);
  assert.equal((await fetch(`${origin}/node_modules/package.json`)).status, 403);
  assert.equal((await fetch(`${origin}/.local/quantum.sqlite`)).status, 403);
  assert.equal((await fetch(`${origin}/verify`)).status, 200);
  assert.equal((await fetch(`${origin}/specimen/milono:${'00'.repeat(32)}`)).status, 200);
  const health = await fetch(`${origin}/api/quantum?op=health`, { headers: { Origin: origin } }); assert.equal(health.status, 200); const data = await health.json(); assert.equal(data.network, 'solana:devnet'); assert.equal(data.registry.available, true);
  assert.equal((await fetch(`${origin}/api/quantum?op=health`, { headers: { Origin: 'https://attacker.invalid' } })).status, 403);
  const duplicate = await fetch(`${origin}/api/quantum?op=challenge`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{"wallet":"a","wallet":"b"}' }); assert.equal(duplicate.status, 400);
  assert.equal((await fetch(`${origin}/api/quantum?op=head&id=milono:${'00'.repeat(32)}`)).status, 404);
});
