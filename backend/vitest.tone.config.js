import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { environment: 'node', include: ['tests/floTone.eval.js'], globalSetup: ['tests/globalSetup.js'], hookTimeout: 180_000, testTimeout: 900_000 },
});
