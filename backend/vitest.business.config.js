import { defineConfig } from 'vitest/config';
// Batch AI-2: bounded LIVE Flo for Business evaluation (explicit only; not part of `npm test`).
export default defineConfig({
  test: { environment: 'node', include: ['tests/businessAi.eval.js'], globalSetup: ['tests/globalSetup.js'], hookTimeout: 180_000, testTimeout: 900_000 },
});
