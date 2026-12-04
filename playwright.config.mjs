import { defineConfig } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// This suite writes real signed archives to a disposable local SQLite API.
// Never point it at production or at a developer's personal registry.
const baseURL = 'http://127.0.0.1:4187';
if (process.env.MILONO_TEST_URL && process.env.MILONO_TEST_URL.replace(/\/$/, '') !== baseURL) {
  throw new Error('Quantum UI write tests require the isolated http://127.0.0.1:4187 QA server.');
}
process.env.MILONO_QA_SQLITE_PATH ||= join(tmpdir(), `milono-quantum-ui-${randomUUID()}.sqlite`);

export default defineConfig({
  testDir: './tests', testMatch: ['quantum-ui.spec.mjs','refinement-ui.spec.mjs','qunorin-brand.spec.mjs'], workers: 1,
  fullyParallel: false, timeout: 180000, expect: { timeout: 30000 },
  use: {
    baseURL, headless: true, viewport: { width: 1440, height: 1000 },
    launchOptions: { executablePath: process.env.MILONO_CHROME || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined) },
    actionTimeout: 15000, trace: 'retain-on-failure', screenshot: 'only-on-failure',
  },
  metadata: { qaSqlitePath: process.env.MILONO_QA_SQLITE_PATH, network: 'solana:devnet', wallet: 'test double; ephemeral in-memory Ed25519' },
  outputDir: 'qa/test-results', reporter: 'list',
  webServer: {
    command: 'node scripts/serve.mjs',
    env: {
      MILONO_PORT: '4187', MILONO_PUBLIC_ORIGIN: baseURL, MILONO_ALLOWED_ORIGINS: baseURL,
      MILONO_BINDING_DOMAIN: '127.0.0.1:4187', MILONO_SQLITE_PATH: process.env.MILONO_QA_SQLITE_PATH,
      UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', KV_REST_API_URL: '', KV_REST_API_TOKEN: '', VERCEL: '', NODE_ENV: 'test',
    },
    url: `${baseURL}/api/quantum?op=health`, reuseExistingServer: false, timeout: 30000,
  },
});
