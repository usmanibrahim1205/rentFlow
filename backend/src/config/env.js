import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const BACKEND_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MONGODB_URI_PATTERN = /^mongodb(\+srv)?:\/\/.+/;
const PLACEHOLDER_SECRET = /change-me/i;
// Values that only ever appear in examples, tests and the e2e harness.
const WEAK_SECRET = /change-me|placeholder|example|e2e-only|test-jwt|test-csrf|not-real|simulated/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Phase 10D (CFG-10A-02): production must never run on implicit development
 * defaults. These variables must be present (non-empty) in the environment
 * when NODE_ENV=production, even where a development default exists, so each
 * one is a deliberate deployment decision.
 */
export const REQUIRED_IN_PRODUCTION = Object.freeze([
  'CLIENT_ORIGINS',
  'APP_BASE_URL',
  'TRUST_PROXY',
  'DELIVERY_OWNER',
  'EMAIL_PROVIDER',
  'WHATSAPP_PROVIDER',
  'AI_PROVIDER',
]);

const PROXY_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * Parses TRUST_PROXY (CFG-10A-01) into a value for Express `trust proxy`.
 *
 *   false / 0                 direct exposure: X-Forwarded-* headers are ignored (default)
 *   1..5                      trust exactly that many reverse-proxy hops in front of the app
 *   loopback,10.0.0.0/8,...   trust only these proxy addresses / subnets
 *
 * `true` (trust every hop) is refused: any client could then choose its own IP
 * with a spoofed X-Forwarded-For header and defeat the per-IP rate limits.
 */
export function parseTrustProxy(raw) {
  const value = String(raw ?? '').trim();
  if (value === '' || value === 'false' || value === '0') return { ok: true, value: false };
  if (value === 'true') {
    return {
      ok: false,
      message:
        'TRUST_PROXY=true trusts spoofable X-Forwarded-For headers; use the hop count or the proxy addresses',
    };
  }
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return hops >= 1 && hops <= 5
      ? { ok: true, value: hops }
      : { ok: false, message: 'TRUST_PROXY hop count must be between 1 and 5' };
  }
  const entries = value.split(',').map((entry) => entry.trim());
  for (const entry of entries) {
    if (PROXY_KEYWORDS.has(entry)) continue;
    const [address, bits, extra] = entry.split('/');
    const family = isIP(address ?? '');
    const max = family === 6 ? 128 : 32;
    const bitsOk = bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= max);
    if (!family || !bitsOk || extra !== undefined) {
      return {
        ok: false,
        message: `TRUST_PROXY entry "${entry}" is not an IP address, CIDR subnet, loopback, linklocal or uniquelocal`,
      };
    }
  }
  return { ok: true, value: entries.join(',') };
}

const isLoopbackUrl = (value) => {
  try {
    return LOOPBACK_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
};

/** A secret that is long but obviously not random (aaaa…, abcabc…, an example value). */
function weakSecretReason(value) {
  if (WEAK_SECRET.test(value)) return 'looks like an example or test value';
  if (new Set(value).size < 12) return 'has too few distinct characters to be random';
  return null;
}

const secret = (name) =>
  z
    .string({ error: `${name} is required` })
    .min(32, `${name} must be at least 32 characters (use a long random value)`);

// Optional values: an empty string in .env means 'not set'.
const optional = (schema) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    schema.optional(),
  );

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
    // Interface to listen on. Empty = all interfaces (the Node default). Behind a reverse
    // proxy on the same machine use 127.0.0.1 so the API is reachable only through it.
    HOST: optional(z.string().trim().min(1)),
    // Reverse-proxy trust (CFG-10A-01). See parseTrustProxy.
    TRUST_PROXY: z.string().trim().default('false'),
    // Same-origin serving (Phase 10D): the built SPA (frontend/dist). Relative paths
    // resolve from backend/. Unset = the API serves no frontend (development).
    FRONTEND_DIST_DIR: optional(z.string().trim().min(1)),
    // Local production-mode verification only: allows http://localhost URLs and forces
    // a loopback listener, so such a process can never serve real external users.
    PRODUCTION_LOCAL_VERIFICATION: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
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

    // Automation and notifications (Phase 6). See docs/AUTOMATION.md.
    APP_BASE_URL: z.url({ error: 'APP_BASE_URL must be a URL' }).default('http://localhost:5173'),
    AUTOMATION_WORKER_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    AUTOMATION_WORKER_SECONDS: z.coerce.number().int().min(1).max(3600).default(5),
    // Who delivers external (email / WhatsApp) jobs: the Express worker or n8n.
    DELIVERY_OWNER: z.enum(['express', 'n8n']).default('express'),
    EMAIL_PROVIDER: z.enum(['capture', 'resend', 'disabled']).default('capture'),
    EMAIL_FROM: z.string().trim().max(200).default('RentFlow <notifications@example.test>'),
    RESEND_API_KEY: optional(z.string().trim()),
    WHATSAPP_PROVIDER: z.enum(['disabled', 'capture', 'waha']).default('disabled'),
    WAHA_BASE_URL: optional(z.url()),
    WAHA_SESSION: z.string().trim().max(100).default('default'),
    WAHA_API_KEY: optional(z.string().trim()),
    // Service credential for n8n → RentFlow integration calls (Bearer + HMAC signature).
    N8N_SERVICE_TOKEN: optional(z.string().trim()),

    // Customer-facing AI (Phase 7). See docs/AI-CUSTOMER.md.
    // disabled: no AI calls (the rest of RentFlow is unaffected);
    // gemini: Google Gemini API (needs GEMINI_API_KEY + GEMINI_MODEL);
    // mock: deterministic local test assistant (never in production, never real AI).
    AI_PROVIDER: z.enum(['disabled', 'gemini', 'mock']).default('disabled'),
    GEMINI_API_KEY: optional(z.string().trim().min(20, 'GEMINI_API_KEY looks too short')),
    // No default on purpose: choose a current stable model from Google's model list.
    GEMINI_MODEL: optional(
      z
        .string()
        .trim()
        .regex(
          /^[a-z0-9][a-z0-9.-]{2,80}$/,
          'GEMINI_MODEL must be a model id such as gemini-x-flash-lite',
        ),
    ),
    GEMINI_API_BASE_URL: z.url().default('https://generativelanguage.googleapis.com'),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(25_000),
    AI_PROVIDER_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(2),
    AI_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(12).default(6),
    AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(128).max(8192).default(1536),
    AI_MAX_MESSAGE_CHARS: z.coerce.number().int().min(100).max(8000).default(2000),
    AI_CONTEXT_MESSAGES: z.coerce.number().int().min(2).max(40).default(6),
    // Whole-request bounds (Phase 8): wall-clock deadline and provider HTTP calls incl. retries.
    AI_REQUEST_DEADLINE_MS: z.coerce.number().int().min(5000).max(300_000).default(60_000),
    AI_MAX_PROVIDER_CALLS: z.coerce.number().int().min(1).max(20).default(8),
    // Optional separate model for image (inspection) analysis; defaults to GEMINI_MODEL.
    GEMINI_INSPECTION_MODEL: optional(
      z
        .string()
        .trim()
        .regex(/^[a-z0-9][a-z0-9.-]{2,80}$/, 'GEMINI_INSPECTION_MODEL must be a model id'),
    ),
    AI_MAX_IMAGES: z.coerce.number().int().min(1).max(8).default(4),
    AI_MAX_IMAGE_BYTES: z.coerce.number().int().min(50_000).max(5_242_880).default(1_572_864),
    AI_MAX_IMAGE_PAYLOAD_BYTES: z.coerce
      .number()
      .int()
      .min(100_000)
      .max(15_728_640)
      .default(4_194_304),
    // Vendor AI allowances (per vendor): image analysis and text analysis are separate.
    AI_VENDOR_IMAGE_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(3),
    AI_VENDOR_IMAGE_PER_DAY: z.coerce.number().int().min(1).max(5000).default(20),
    AI_VENDOR_TEXT_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(6),
    AI_VENDOR_TEXT_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(60),
    AI_USER_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(6),
    AI_USER_REQUESTS_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(60),
  })
  .superRefine((env, ctx) => {
    if (env.JWT_SECRET === env.CSRF_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['CSRF_SECRET'],
        message: 'CSRF_SECRET must differ from JWT_SECRET',
      });
    }
    if (env.EMAIL_PROVIDER === 'resend' && !env.RESEND_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['RESEND_API_KEY'],
        message: 'Required when EMAIL_PROVIDER=resend',
      });
    }
    if (env.WHATSAPP_PROVIDER === 'waha' && !env.WAHA_BASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['WAHA_BASE_URL'],
        message: 'Required when WHATSAPP_PROVIDER=waha',
      });
    }
    if (env.N8N_SERVICE_TOKEN !== undefined && env.N8N_SERVICE_TOKEN.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['N8N_SERVICE_TOKEN'],
        message: 'Must be at least 32 characters',
      });
    }
    if (env.DELIVERY_OWNER === 'n8n' && !env.N8N_SERVICE_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['N8N_SERVICE_TOKEN'],
        message: 'Required when DELIVERY_OWNER=n8n',
      });
    }
    if (env.AI_PROVIDER === 'gemini') {
      if (!env.GEMINI_API_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_API_KEY'],
          message: 'Required when AI_PROVIDER=gemini',
        });
      }
      if (!env.GEMINI_MODEL) {
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_MODEL'],
          message: 'Required when AI_PROVIDER=gemini (see docs/AI-CUSTOMER.md for model selection)',
        });
      }
    }
    const trust = parseTrustProxy(env.TRUST_PROXY);
    if (!trust.ok) ctx.addIssue({ code: 'custom', path: ['TRUST_PROXY'], message: trust.message });
    if (env.PRODUCTION_LOCAL_VERIFICATION && env.NODE_ENV !== 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['PRODUCTION_LOCAL_VERIFICATION'],
        message: 'Only meaningful with NODE_ENV=production',
      });
    }
    if (env.NODE_ENV === 'production') {
      for (const [key, message] of productionIssues(env)) {
        ctx.addIssue({ code: 'custom', path: [key], message });
      }
      if (env.AI_PROVIDER === 'mock') {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_PROVIDER'],
          message: 'The mock AI provider is for development and tests only',
        });
      }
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

/** Production-only rules (CFG-10A-02); returns [key, message] pairs. */
function productionIssues(env) {
  const issues = [];
  const local = env.PRODUCTION_LOCAL_VERIFICATION;
  const checkUrl = (key, value) => {
    if (!URL.canParse(value)) return; // already reported by the schema
    const url = new URL(value);
    if (local) {
      if (!isLoopbackUrl(value)) {
        issues.push([
          key,
          'PRODUCTION_LOCAL_VERIFICATION allows only localhost/127.0.0.1/[::1] URLs',
        ]);
      }
    } else if (url.protocol !== 'https:') {
      issues.push([key, `${value} must use https:// in production`]);
    } else if (isLoopbackUrl(value) || /\.(test|example|invalid|localhost)$/.test(url.hostname)) {
      issues.push([key, `${value} is a local or reserved example host`]);
    }
  };
  for (const origin of env.CLIENT_ORIGINS) {
    checkUrl('CLIENT_ORIGINS', origin);
    if (URL.canParse(origin) && new URL(origin).origin !== origin) {
      issues.push(['CLIENT_ORIGINS', `${origin} must be an origin only (scheme://host[:port])`]);
    }
  }
  checkUrl('APP_BASE_URL', env.APP_BASE_URL);
  if (URL.canParse(env.APP_BASE_URL)) {
    const appOrigin = new URL(env.APP_BASE_URL).origin;
    if (!env.CLIENT_ORIGINS.includes(appOrigin)) {
      issues.push([
        'APP_BASE_URL',
        'must be on one of the CLIENT_ORIGINS (it is used in message links)',
      ]);
    }
  }
  if (!env.GEMINI_API_BASE_URL.startsWith('https://')) {
    issues.push(['GEMINI_API_BASE_URL', 'must use https:// in production']);
  }
  const secrets = [
    ['JWT_SECRET', env.JWT_SECRET],
    ['CSRF_SECRET', env.CSRF_SECRET],
    ...(env.N8N_SERVICE_TOKEN ? [['N8N_SERVICE_TOKEN', env.N8N_SERVICE_TOKEN]] : []),
  ];
  for (const [key, value] of secrets) {
    const reason = !PLACEHOLDER_SECRET.test(value) && weakSecretReason(value);
    if (reason) issues.push([key, `${key} ${reason}; generate a random value`]);
  }
  if (env.N8N_SERVICE_TOKEN && [env.JWT_SECRET, env.CSRF_SECRET].includes(env.N8N_SERVICE_TOKEN)) {
    issues.push(['N8N_SERVICE_TOKEN', 'must differ from JWT_SECRET and CSRF_SECRET']);
  }
  if (
    env.EMAIL_PROVIDER === 'resend' &&
    /@(?:[\w-]+\.)*(example|test|invalid)\b/i.test(env.EMAIL_FROM)
  ) {
    issues.push(['EMAIL_FROM', 'must be a sender on your verified Resend domain']);
  }
  return issues;
}

/**
 * The deployed entry point (server.js) must not silently fall back to
 * development: NODE_ENV has to be set explicitly, and in production every
 * REQUIRED_IN_PRODUCTION variable must be present. Development startup stays
 * one command because `npm run dev` passes `--default-env=development`.
 */
export function checkExplicitConfiguration(source = process.env, { defaultEnv } = {}) {
  const nodeEnv = source.NODE_ENV?.trim();
  if (!nodeEnv) {
    if (defaultEnv) return { ok: true, source: { ...source, NODE_ENV: defaultEnv } };
    return {
      ok: false,
      message:
        'NODE_ENV is not set. Set NODE_ENV=production for a deployment, or start development with `npm run dev`.',
    };
  }
  if (nodeEnv === 'production') {
    const missing = REQUIRED_IN_PRODUCTION.filter((key) => !source[key]?.trim());
    if (missing.length) {
      return {
        ok: false,
        message: `Production requires these variables to be set explicitly: ${missing.join(', ')}. See docs/DEPLOYMENT-GUIDE.md.`,
      };
    }
  }
  return { ok: true, source };
}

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
    frontendDistDir: env.FRONTEND_DIST_DIR
      ? path.resolve(BACKEND_ROOT, env.FRONTEND_DIST_DIR)
      : null,
    trustProxy: parseTrustProxy(env.TRUST_PROXY).value,
    // A local production-mode check never listens on a public interface.
    listenHost: env.PRODUCTION_LOCAL_VERIFICATION ? '127.0.0.1' : env.HOST,
  });
}
