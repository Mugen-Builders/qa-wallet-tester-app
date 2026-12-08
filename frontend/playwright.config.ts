// End-to-end tests against the real local stack: start `../scripts/dev-stack.sh` first (it writes
// .env.local). The wallet is a test-only EIP-1193 provider backed by anvil's dev accounts.
import { defineConfig } from '@playwright/test';

// E2E_BASE_URL: test a page that is already being served (a released build behind a static
// server, README.md "Serving a released build") instead of starting `npm run dev`.
const served = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  fullyParallel: false,
  timeout: 150_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: { baseURL: served ?? 'http://localhost:5173', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: served ? undefined : { command: 'npm run dev', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
});
