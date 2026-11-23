import { z } from 'zod';

const MONGODB_URI_PATTERN = /^mongodb(\+srv)?:\/\/.+/;

const envSchema = z.object({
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
  });
}
