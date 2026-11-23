import { defineConfig, devices } from '@playwright/test';

const FRONTEND_URL = 'http://localhost:5173';

/**
 * End-to-end tests. Browsers are not bundled with the npm package; install
 * one once with `npx playwright install chromium` before running `npm run test:e2e`.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: FRONTEND_URL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Starts the Vite dev server (or reuses a running one). The backend is not
  // started here because it needs MongoDB; start it separately when a test needs it.
  webServer: {
    command: 'npm run dev -w frontend',
    url: FRONTEND_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
