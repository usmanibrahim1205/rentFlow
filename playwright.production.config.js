import { defineConfig, devices } from '@playwright/test';
import { PROD_URL } from './e2e-production/constants.js';

/**
 * Phase 10D — the production build in a real browser, served exactly as deployed
 * (one origin, Express serving the SPA + API, NODE_ENV=production, Secure
 * __Host- cookies, Helmet CSP). Requires `npm run build` first.
 *
 *   npx playwright test -c playwright.production.config.js
 */
export default defineConfig({
  testDir: './e2e-production',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: PROD_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node e2e-production/serve.js',
    url: `${PROD_URL}/api/v1/health/ready`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
