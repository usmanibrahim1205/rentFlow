import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    globalSetup: ['tests/globalSetup.js'],
    // The database test downloads a MongoDB binary the first time it runs.
    hookTimeout: 180_000,
    testTimeout: 20_000,
    // All test files share one MongoDB server (globalSetup.js). With the default 7 parallel
    // files on an 8-CPU machine the server was starved and heavy files (backup/restore) ran
    // close to their timeouts. 4 leaves headroom for mongod (Batch AI-1 closure).
    maxWorkers: 4,
  },
});
