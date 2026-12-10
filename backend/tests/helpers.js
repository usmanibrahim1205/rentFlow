import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { inject } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';

export const TEST_CLIENT_ORIGIN = 'http://localhost:5173';

// Test-only secrets; never used outside the test suite.
export const TEST_SECRETS = Object.freeze({
  JWT_SECRET: 'test-jwt-secret-0123456789abcdef0123456789abcdef',
  CSRF_SECRET: 'test-csrf-secret-0123456789abcdef0123456789abcdef',
});

export function testEnv(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/rentflow-test',
    CLIENT_ORIGINS: TEST_CLIENT_ORIGIN,
    ...TEST_SECRETS,
    // Most suites register many users from one "IP"; the rate-limit test lowers these.
    REGISTER_RATE_LIMIT_MAX: '1000',
    LOGIN_RATE_LIMIT_MAX: '1000',
    ACCOUNT_RECOVERY_RATE_LIMIT_MAX: '1000',
    ...overrides,
  });
}

/** URI of a database named `name` on the shared test replica set (keeps `?replicaSet=`). */
export function testDatabaseUri(name = `rf_test_${randomUUID().slice(0, 8)}`) {
  const url = new URL(inject('mongoUri'));
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * Connects Mongoose to a fresh, uniquely named database on the shared
 * in-memory MongoDB replica set started by tests/globalSetup.js.
 */
export async function connectTestDatabase() {
  await connectDatabase(testDatabaseUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

export async function dropTestDatabase() {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
  }
  await disconnectDatabase();
}

/**
 * Milestone C: WhatsApp goes only to a number confirmed with a WhatsApp code. Tests that are
 * not about verification confirm their customer's number directly, as a delivered code would.
 */
export async function confirmTestPhone(phone) {
  const { User } = await import('../src/modules/users/user.model.js');
  await User.updateMany({ phone }, { $set: { phoneVerifiedAt: new Date() } });
}
