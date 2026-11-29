import { defineConfig, devices } from '@playwright/test';
import { E2E_API_URL, E2E_WEB_PORT, E2E_WEB_URL } from './e2e/support/constants.js';

/**
 * End-to-end tests run against an isolated stack started here:
 *   - the real Express API on port 5100, backed by a throwaway in-memory MongoDB
 *   - the Vite dev server on port 5174, pointed at that API
 * Install the browser once with `npx playwright install chromium`.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: E2E_WEB_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /quality.spec.js/,
    },
    {
      // Phase 9F: the accessibility scan and the six-width route matrix are CPU-heavy;
      // running them after the functional specs keeps those from timing out under load.
      name: 'quality',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /quality.spec.js/,
      dependencies: ['chromium'],
    },
  ],
  webServer: [
    {
      name: 'api',
      command: 'node e2e/support/test-backend.js',
      url: `${E2E_API_URL}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: 'web',
      command: `npm run dev -w frontend -- --port ${E2E_WEB_PORT}`,
      url: E2E_WEB_URL,
      env: { VITE_API_BASE_URL: E2E_API_URL },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
