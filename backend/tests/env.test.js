import { describe, expect, it } from 'vitest';
import { EnvValidationError, loadEnv } from '../src/config/env.js';

describe('loadEnv', () => {
  it('applies defaults and normalises values', () => {
    const env = loadEnv({
      MONGODB_URI: 'mongodb://127.0.0.1:27017/rentflow',
      PORT: '5050',
      CLIENT_ORIGINS: 'http://localhost:5173, http://127.0.0.1:5173',
    });

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(5050);
    expect(env.CLIENT_ORIGINS).toEqual(['http://localhost:5173', 'http://127.0.0.1:5173']);
    expect(env.SHUTDOWN_TIMEOUT_MS).toBe(10_000);
    expect(env.isProduction).toBe(false);
    expect(Object.isFrozen(env)).toBe(true);
  });

  it('accepts mongodb+srv connection strings', () => {
    const env = loadEnv({ MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/rentflow' });
    expect(env.MONGODB_URI).toMatch(/^mongodb\+srv:\/\//);
  });

  it('rejects a missing MONGODB_URI', () => {
    expect(() => loadEnv({})).toThrow(EnvValidationError);
    expect(() => loadEnv({})).toThrow(/MONGODB_URI/);
  });

  it('rejects invalid values', () => {
    const base = { MONGODB_URI: 'mongodb://localhost/rentflow' };
    expect(() => loadEnv({ ...base, MONGODB_URI: 'postgres://localhost/db' })).toThrow(
      EnvValidationError,
    );
    expect(() => loadEnv({ ...base, PORT: 'abc' })).toThrow(EnvValidationError);
    expect(() => loadEnv({ ...base, NODE_ENV: 'staging' })).toThrow(EnvValidationError);
    expect(() => loadEnv({ ...base, CLIENT_ORIGINS: 'not a url' })).toThrow(EnvValidationError);
  });
});
