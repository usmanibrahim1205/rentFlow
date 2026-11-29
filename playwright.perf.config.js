import { defineConfig, devices } from '@playwright/test';
import { E2E_API_URL, E2E_WEB_PORT, E2E_WEB_URL } from './e2e/support/constants.js';

/**
 * Phase 9F lab performance measurements (NOT part of the test suite):
 * `PERF_LABEL=baseline npm run perf:measure`.
 *
 * Same isolated API as the e2e suite (in-memory MongoDB, mock AI, capture-only
 * notifications), but the frontend is a PRODUCTION build (`vite build`) served
 * by `vite preview`, never the dev server. Results go to
 * design-review/performance/<label>.json (git-ignored).
 */
export default defineConfig({
  testDir: './e2e-perf',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 1_800_000,
  use: { baseURL: E2E_WEB_URL },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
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
      // PERF_DIST=<folder in frontend/> serves an existing build (the A/B baseline) instead.
      command: process.env.PERF_DIST
        ? `npx vite preview --config frontend/vite.config.js frontend --outDir ${process.env.PERF_DIST} --port ${E2E_WEB_PORT} --strictPort`
        : `npm run build -w frontend -- --outDir dist-perf --emptyOutDir && npx vite preview --config frontend/vite.config.js frontend --outDir dist-perf --port ${E2E_WEB_PORT} --strictPort`,
      url: E2E_WEB_URL,
      env: { VITE_API_BASE_URL: E2E_API_URL },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});
