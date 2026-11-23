import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    globalSetup: ['tests/globalSetup.js'],
    // The database test downloads a MongoDB binary the first time it runs.
    hookTimeout: 180_000,
    testTimeout: 20_000,
  },
});
