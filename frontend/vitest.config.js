import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Unit tests run the route tree directly (src/routeTree.gen.ts) in jsdom, so they do
 * not need the TanStack Start build plugin, only React.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{js,jsx}'],
    setupFiles: ['tests/setup.js'],
    // Several tests wait up to 5 s for the first load of a heavy page (charts); the
    // default 5 s test limit would end them first on a slower machine.
    testTimeout: 20_000,
  },
});
