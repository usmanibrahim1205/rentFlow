import { describe, expect, it } from 'vitest';
import { EnvValidationError, loadEnv } from '../src/config/env.js';
import { TEST_SECRETS } from './helpers.js';

describe('loadEnv', () => {
  it('applies defaults and normalises values', () => {
    const env = loadEnv({
      MONGODB_URI: 'mongodb://127.0.0.1:27017/rentflow',
      PORT: '5050',
      CLIENT_ORIGINS: 'http://localhost:5173, http://127.0.0.1:5173',
      ...TEST_SECRETS,
    });

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(5050);
    expect(env.CLIENT_ORIGINS).toEqual(['http://localhost:5173', 'http://127.0.0.1:5173']);
    expect(env.SHUTDOWN_TIMEOUT_MS).toBe(10_000);
    expect(env.SESSION_TTL_DAYS).toBe(7);
    expect(env.sessionTtlMs).toBe(7 * 24 * 60 * 60 * 1000);
    expect(env.LOGIN_RATE_LIMIT_MAX).toBe(10);
    expect(env.REGISTER_RATE_LIMIT_MAX).toBe(5);
    expect(env.isProduction).toBe(false);
    expect(Object.isFrozen(env)).toBe(true);
  });

  it('accepts mongodb+srv connection strings', () => {
    const env = loadEnv({
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/rentflow',
      ...TEST_SECRETS,
    });
    expect(env.MONGODB_URI).toMatch(/^mongodb\+srv:\/\//);
  });

  it('rejects a missing MONGODB_URI', () => {
    expect(() => loadEnv({ ...TEST_SECRETS })).toThrow(EnvValidationError);
    expect(() => loadEnv({ ...TEST_SECRETS })).toThrow(/MONGODB_URI/);
  });

  it('rejects invalid values', () => {
    const base = { MONGODB_URI: 'mongodb://localhost/rentflow', ...TEST_SECRETS };
    expect(() => loadEnv({ ...base, MONGODB_URI: 'postgres://localhost/db' })).toThrow(
      EnvValidationError,
    );
    expect(() => loadEnv({ ...base, PORT: 'abc' })).toThrow(EnvValidationError);
    expect(() => loadEnv({ ...base, NODE_ENV: 'staging' })).toThrow(EnvValidationError);
    expect(() => loadEnv({ ...base, CLIENT_ORIGINS: 'not a url' })).toThrow(EnvValidationError);
    expect(() => loadEnv({ ...base, SESSION_TTL_DAYS: '90' })).toThrow(EnvValidationError);
  });

  describe('authentication secrets', () => {
    const base = { MONGODB_URI: 'mongodb://localhost/rentflow' };

    it('are required', () => {
      expect(() => loadEnv(base)).toThrow(/JWT_SECRET is required/);
      expect(() => loadEnv(base)).toThrow(/CSRF_SECRET is required/);
    });

    it('must be at least 32 characters', () => {
      expect(() => loadEnv({ ...base, ...TEST_SECRETS, JWT_SECRET: 'short' })).toThrow(
        /at least 32 characters/,
      );
    });

    it('must differ from each other', () => {
      const same = 'x'.repeat(40);
      expect(() => loadEnv({ ...base, JWT_SECRET: same, CSRF_SECRET: same })).toThrow(
        /must differ/,
      );
    });

    it('cannot be the example placeholder in production', () => {
      const placeholders = {
        JWT_SECRET: 'change-me-generate-a-random-jwt-secret-of-48-bytes',
        CSRF_SECRET: 'change-me-generate-a-different-random-csrf-secret',
      };
      expect(() => loadEnv({ ...base, ...placeholders })).not.toThrow();
      expect(() => loadEnv({ ...base, ...placeholders, NODE_ENV: 'production' })).toThrow(
        /placeholder/,
      );
    });
  });
});
