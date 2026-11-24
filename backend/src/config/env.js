import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const BACKEND_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MONGODB_URI_PATTERN = /^mongodb(\+srv)?:\/\/.+/;
const PLACEHOLDER_SECRET = /change-me/i;

const secret = (name) =>
  z
    .string({ error: `${name} is required` })
    .min(32, `${name} must be at least 32 characters (use a long random value)`);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    MONGODB_URI: z
      .string({ error: 'MONGODB_URI is required' })
      .trim()
      .regex(MONGODB_URI_PATTERN, 'MONGODB_URI must start with mongodb:// or mongodb+srv://'),
    CLIENT_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(
        z.array(z.url({ error: 'CLIENT_ORIGINS must be a comma-separated list of URLs' })).min(1),
      ),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300), // requests / 15 min / IP

    // Authentication
    JWT_SECRET: secret('JWT_SECRET'),
    CSRF_SECRET: secret('CSRF_SECRET'),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10), // failed attempts / 15 min / IP
    REGISTER_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5), // registrations / hour / IP

    // Product images (local storage adapter). Relative paths resolve from backend/.
    UPLOAD_DIR: z.string().trim().min(1).default('uploads'),

    // Reservations
    RESERVATION_HOLD_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
    RESERVATION_SWEEP_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  })
  .superRefine((env, ctx) => {
    if (env.JWT_SECRET === env.CSRF_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['CSRF_SECRET'],
        message: 'CSRF_SECRET must differ from JWT_SECRET',
      });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['JWT_SECRET', 'CSRF_SECRET']) {
        if (PLACEHOLDER_SECRET.test(env[key])) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} still contains the example placeholder value`,
          });
        }
      }
    }
  });

export class EnvValidationError extends Error {
  constructor(zodError) {
    super(`Invalid environment configuration:\n${z.prettifyError(zodError)}`);
    this.name = 'EnvValidationError';
    this.issues = zodError.issues;
  }
}

/**
 * Validates and normalises environment variables.
 * Accepts a plain object so tests can supply their own values.
 */
export function loadEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(result.error);
  }
  const env = result.data;
  return Object.freeze({
    ...env,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    sessionTtlMs: env.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    uploadDir: path.resolve(BACKEND_ROOT, env.UPLOAD_DIR),
  });
}
