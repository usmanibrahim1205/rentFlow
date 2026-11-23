import { loadEnv } from '../src/config/env.js';

export const TEST_CLIENT_ORIGIN = 'http://localhost:5173';

export function testEnv(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/rentflow-test',
    CLIENT_ORIGINS: TEST_CLIENT_ORIGIN,
    ...overrides,
  });
}
