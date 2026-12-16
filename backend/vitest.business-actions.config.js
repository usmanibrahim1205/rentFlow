import { defineConfig } from 'vitest/config';
// Batch AI-3: bounded LIVE Flo for Business action evaluation (explicit only; not part of `npm test`).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/businessActions.eval.js'],
    globalSetup: ['tests/globalSetup.js'],
    hookTimeout: 240_000,
    testTimeout: 900_000,
  },
});
