import { defineConfig, devices } from '@playwright/test';
import baseConfig from './playwright.config.js';

/**
 * Design-review screenshots (Phase 9). NOT part of the test suite:
 * `npm run design:screens` (label via SCREENS_LABEL, default "current").
 * Runs the same isolated e2e stack (in-memory MongoDB, mock AI, capture-only
 * notifications) and writes PNGs to design-review/screenshots/<label>/, which
 * is git-ignored and never published.
 */
export default defineConfig({
  ...baseConfig,
  testDir: './e2e-screens',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 240_000,
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
