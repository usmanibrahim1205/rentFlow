import { defineConfig, devices } from '@playwright/test';
import { DEMO_URL } from './e2e-demo/constants.js';

/**
 * Phase 10D — demonstration walkthrough on the synthetic demo dataset
 * (docs/DEMO-SETUP.md). Requires `npm run build` first.
 *
 *   npx playwright test -c playwright.demo.config.js
 */
export default defineConfig({
  testDir: './e2e-demo',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: { baseURL: DEMO_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node e2e-demo/serve-demo.js',
    url: `${DEMO_URL}/api/v1/health/ready`,
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
