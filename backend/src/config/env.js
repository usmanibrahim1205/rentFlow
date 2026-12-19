import { BlockList, isIP } from 'node:net';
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

/**
 * Parses N8N_ALLOWED_IPS ("10.0.0.5, 10.0.1.0/24, ::1") into a node:net BlockList
 * used as an allowlist. IPv4-mapped IPv6 addresses are matched as IPv4.
 */
export function parseAllowedIps(raw) {
  const list = new BlockList();
  const entries = String(raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return { ok: false, message: 'N8N_ALLOWED_IPS lists no address' };
  for (const entry of entries) {
    const [address, bits, extra] = entry.split('/');
    const family = isIP(address ?? '');
    const max = family === 6 ? 128 : 32;
    if (!family || extra !== undefined || (bits !== undefined && !/^\d+$/.test(bits))) {
      return { ok: false, message: `N8N_ALLOWED_IPS entry "${entry}" is not an IP or CIDR` };
    }
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (bits === undefined) list.addAddress(address, type);
    else if (Number(bits) <= max) list.addSubnet(address, Number(bits), type);
    else return { ok: false, message: `N8N_ALLOWED_IPS entry "${entry}" has an invalid prefix` };
  }
  return { ok: true, value: list, entries };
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

/** The authorised live WhatsApp test numbers (E.164). */
export const liveWhatsappRecipients = (env) =>
  String(env.N8N_LIVE_WHATSAPP_TEST_RECIPIENTS ?? '')
    .split(',')
    .map((a) => a.trim().replace(/[\s-]/g, ''))
    .filter(Boolean);

/** Batch E: the WAHA sessions Flo accepts inbound messages from. */
export const floWhatsappSessions = (env) =>
  String(env.FLO_WHATSAPP_SESSIONS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** The authorised live test recipients (normalised, lower-case). */
export const liveEmailRecipients = (env) =>
  String(env.N8N_LIVE_EMAIL_TEST_RECIPIENTS ?? '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);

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
    // Account security (automation Milestones A/C). See docs/ACCOUNT-SECURITY.md.
    // Key material for challenge hashes and sealed delivery payloads (HKDF). Optional:
    // without it, purpose-specific keys are derived from JWT_SECRET.
    ACCOUNT_SECURITY_KEY: optional(
      z.string().trim().min(32, 'ACCOUNT_SECURITY_KEY must be at least 32 characters'),
    ),
    EMAIL_VERIFICATION_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(24),
    PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(10).max(120).default(30),
    PHONE_CODE_TTL_MINUTES: z.coerce.number().int().min(5).max(30).default(10),
    // Requests / 15 min / IP to the unauthenticated recovery and verification endpoints.
    ACCOUNT_RECOVERY_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
    // Google sign-in (Batch A, docs/GOOGLE-SIGN-IN.md). Both id and secret empty = the
    // feature is off and every Google endpoint answers 404 GOOGLE_AUTH_DISABLED.
    GOOGLE_CLIENT_ID: optional(
      z
        .string()
        .trim()
        .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'GOOGLE_CLIENT_ID looks wrong'),
    ),
    GOOGLE_CLIENT_SECRET: optional(
      z.string().trim().min(10, 'GOOGLE_CLIENT_SECRET looks too short'),
    ),
    // The exact "Authorized redirect URI" registered in Google Cloud. Empty = derived:
    // production  <APP_BASE_URL origin>/api/v1/auth/google/callback (same-origin serving)
    // otherwise   http://localhost:<PORT>/api/v1/auth/google/callback
    GOOGLE_REDIRECT_URI: optional(z.url({ error: 'GOOGLE_REDIRECT_URI must be a URL' })),
    // Google sign-in attempts allowed per IP per 15 minutes (start + callback).
    GOOGLE_AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),

    // Product images (local storage adapter). Relative paths resolve from backend/.
    UPLOAD_DIR: z.string().trim().min(1).default('uploads'),

    // Batch B: the shop identity printed on invoices and receipts (copied into each
    // document when it is issued). Nothing is invented: unset lines are left out.
    BUSINESS_NAME: z.string().trim().min(1).max(120).default('RentFlow'),
    BUSINESS_ADDRESS: z.string().trim().max(300).default(''),
    BUSINESS_PHONE: z.string().trim().max(40).default(''),
    BUSINESS_EMAIL: z.string().trim().max(200).default(''),

    // Batch C: customer ↔ shop messaging (docs/BATCH-C-REPORT.md §5).
    // Messages each account may send per minute, and new conversations per hour.
    MESSAGE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(20),
    MESSAGE_NEW_CONVERSATIONS_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(10),
    // Live-update streams (Server-Sent Events): heartbeat / session re-check interval and
    // the most open streams this process accepts (each user keeps at most 5).
    MESSAGING_HEARTBEAT_SECONDS: z.coerce.number().int().min(1).max(120).default(25),
    MESSAGING_MAX_STREAMS: z.coerce.number().int().min(1).max(100_000).default(500),

    // Reservations
    RESERVATION_HOLD_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
    RESERVATION_SWEEP_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),

    // Payment-based booking confirmation (Foundations phase). `manual` keeps the vendor
    // approval workflow; `prepaid` confirms bookings from verified advance payments.
    BOOKING_CONFIRMATION_MODE: z.enum(['manual', 'prepaid']).default('manual'),
    PAYMENT_AUTO_CONFIRM_PAUSED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    // Advance = this share of the refundable security deposit (policy minimum 50%).
    PAYMENT_ADVANCE_PERCENT: z.coerce.number().int().min(50).max(100).default(50),
    // Inventory hold while the customer pays (prepaid mode only).
    PAYMENT_HOLD_MINUTES: z.coerce.number().int().min(5).max(240).default(40),
    // One-time extension while a receipt submitted before expiry awaits verification.
    PAYMENT_GRACE_MINUTES: z.coerce.number().int().min(0).max(15).default(15),
    // How long a released unique payable amount stays quarantined before reuse, so a
    // late payment can never be mistaken for a newer booking with the same amount.
    PAYMENT_AMOUNT_COOLDOWN_MINUTES: z.coerce.number().int().min(0).max(10_080).default(1440),
    // NayaPay account customers pay into (shown at checkout in a later phase).
    NAYAPAY_PAYEE_TITLE: optional(z.string().trim().min(2).max(120)),
    NAYAPAY_PAYEE_ACCOUNT: optional(z.string().trim().min(4).max(60)),
    NAYAPAY_PAYEE_IBAN: optional(
      z
        .string()
        .trim()
        .regex(/^PK\d{2}[A-Z]{4}\d{16}$/, 'NAYAPAY_PAYEE_IBAN must be a Pakistani IBAN'),
    ),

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
    // Optional second credential limited to the `receipts` scope (provider webhook
    // workflows), so a leak of that workflow's credential cannot claim or send messages.
    N8N_RECEIPTS_TOKEN: optional(z.string().trim()),
    // n8n source addresses allowed to call /integrations/n8n (IPs / CIDR subnets,
    // comma-separated; evaluated on req.ip, so TRUST_PROXY must be right). Unset = any.
    N8N_ALLOWED_IPS: optional(z.string().trim()),
    // Requests per minute per integration credential.
    N8N_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(600),
    // Refused (401/403) integration requests allowed per IP per 15 minutes.
    N8N_AUTH_FAILURE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
    // Event-intake webhook (RentFlow → n8n, best effort, {eventId, type} only).
    N8N_EVENT_WEBHOOK_URL: optional(z.url({ error: 'N8N_EVENT_WEBHOOK_URL must be a URL' })),
    // Signing secret for the push (Phase 2B): RentFlow signs each push as a 60-second,
    // single-use HS256 JWT; n8n verifies it with a JWT Auth credential holding this same
    // value. The secret itself is never sent (the name is kept for compatibility).
    N8N_EVENT_WEBHOOK_TOKEN: optional(z.string().trim()),
    N8N_EVENT_WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(250).max(10_000).default(3000),
    // Live provider delivery is opt-in per channel. Public mode removes the additional trial
    // recipient filter. Each delivery still has to pass its own eligibility checks.
    N8N_LIVE_RECIPIENT_MODE: z.enum(['test', 'public']).default('test'),
    N8N_LIVE_EMAIL_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    N8N_LIVE_EMAIL_TEST_RECIPIENTS: optional(z.string().trim()),
    // WhatsApp has an independent live switch and trial list.
    N8N_LIVE_WHATSAPP_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    N8N_LIVE_WHATSAPP_TEST_RECIPIENTS: optional(z.string().trim()),
    // Milestone A: RentFlow → n8n "security message waiting" wake-up (W13). Carries no
    // data; signed like the event push (N8N_EVENT_WEBHOOK_TOKEN). Unset = n8n's sweep only.
    N8N_SECURITY_WEBHOOK_URL: optional(z.url({ error: 'N8N_SECURITY_WEBHOOK_URL must be a URL' })),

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
    // Encrypts the Gemini key saved from System Settings → AI configuration (AES-256-GCM).
    // Optional: without it a purpose-specific key is derived from JWT_SECRET (HKDF), so
    // rotating JWT_SECRET then requires re-entering the saved key. See docs/AI-CUSTOMER.md.
    AI_CONFIG_ENCRYPTION_KEY: optional(
      z.string().trim().min(32, 'AI_CONFIG_ENCRYPTION_KEY must be at least 32 characters'),
    ),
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
    // Payment receipt reading (prepaid checkout), per customer.
    AI_RECEIPT_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(3),
    AI_RECEIPT_PER_DAY: z.coerce.number().int().min(1).max(500).default(15),
    AI_VENDOR_TEXT_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(6),
    AI_VENDOR_TEXT_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(60),
    AI_USER_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(6),
    AI_USER_REQUESTS_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(60),

    // Batch E — Flo WhatsApp Assistant (docs/BATCH-E-REPORT.md). Off by default: the
    // inbound endpoints answer 404 and nothing is processed until it is switched on.
    FLO_WHATSAPP_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // WAHA sessions whose inbound messages are accepted (comma-separated).
    FLO_WHATSAPP_SESSIONS: optional(z.string().trim()),
    // Key configured in the WAHA webhook (HMAC-SHA512 of the raw body). RentFlow verifies
    // it itself on the raw body that n8n forwards; required unless explicitly waived.
    WAHA_WEBHOOK_HMAC_KEY: optional(
      z.string().trim().min(32, 'WAHA_WEBHOOK_HMAC_KEY must be at least 32 characters'),
    ),
    FLO_WHATSAPP_REQUIRE_HMAC: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    // Optional n8n credential limited to the `conversation` scope (inbound intake and
    // processing only; it cannot claim notifications or record receipts).
    N8N_CONVERSATION_TOKEN: optional(z.string().trim()),
    // Optional n8n credential limited to the `payments` scope: it may only hand over
    // NayaPay notification emails (Gmail → n8n → RentFlow). It cannot confirm anything.
    N8N_PAYMENTS_TOKEN: optional(z.string().trim()),
    // Domains NayaPay notification emails are sent from (comma-separated). Only mail whose
    // From domain is listed AND passes aligned DKIM/DMARC as recorded by Gmail is trusted.
    // No default: set it from a real NayaPay email's headers.
    NAYAPAY_EMAIL_DOMAINS: optional(
      z
        .string()
        .trim()
        .regex(/^[a-z0-9.-]+(,[a-z0-9.-]+)*$/i, 'Comma-separated domains')
        .transform((v) => v.toLowerCase().split(',')),
    ),
    // The Gmail address that receives the notifications (checked against Delivered-To).
    NAYAPAY_GMAIL_ADDRESS: optional(z.string().trim().toLowerCase().email()),
    FLO_WHATSAPP_MAX_MESSAGE_CHARS: z.coerce.number().int().min(100).max(4000).default(1000),
    FLO_WHATSAPP_MAX_MESSAGE_AGE_MINUTES: z.coerce.number().int().min(1).max(1440).default(360),
    // A reply not sent within this time is cancelled instead of arriving out of context.
    // Batch F: replies are no longer held by quiet hours, so a reply that waited this long
    // was held by a pause or a provider outage and would answer a stale question.
    FLO_WHATSAPP_REPLY_MAX_AGE_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
    // Batch F — the conversational delivery policy (whatsapp/conversationPolicy.js). These are
    // circuit breakers against loops and runaway sending, not conversation limits. AI usage is
    // limited separately, by the inbound FLO_WHATSAPP_*_PER_* quotas above.
    FLO_WHATSAPP_REPLY_MAX_PER_HOUR: z.coerce.number().int().min(10).max(5000).default(300),
    FLO_WHATSAPP_REPLY_MAX_PER_DAY: z.coerce.number().int().min(50).max(50_000).default(2000),
    FLO_WHATSAPP_REPLY_MAX_PER_CONTACT_HOUR: z.coerce.number().int().min(5).max(600).default(60),
    // How long a reply's checkpoint may wait for the shared transport gap before the reply is
    // handed back (and picked up again by F3 recovery). Kept below n8n's 15 s call timeout (S1),
    // so a waiting checkpoint never outlives the n8n request that made it.
    FLO_WHATSAPP_REPLY_SLOT_WAIT_MS: z.coerce.number().int().min(0).max(10_000).default(10_000),
    // Batch F closure: the most messages one n8n claim may hand out (W2's e-mail backlog sweep
    // asks for up to 50). Bounded; each claim is further limited by the channel's remaining
    // hourly/daily budget, so a larger batch can never exceed the provider caps.
    N8N_CLAIM_MAX_BATCH: z.coerce.number().int().min(1).max(50).default(20),
    // Shared transport floor between ANY two WhatsApp provider requests (replies and
    // notifications alike), so the two policies together can never burst. The 30-second
    // proactive interval still applies to notifications on top of it.
    WHATSAPP_TRANSPORT_MIN_GAP_MS: z.coerce.number().int().min(500).max(30_000).default(2000),
    FLO_WHATSAPP_PUBLIC_PER_10_MIN: z.coerce.number().int().min(1).max(100).default(6),
    FLO_WHATSAPP_PUBLIC_PER_DAY: z.coerce.number().int().min(1).max(1000).default(20),
    FLO_WHATSAPP_LINKED_PER_10_MIN: z.coerce.number().int().min(1).max(100).default(12),
    FLO_WHATSAPP_LINKED_PER_DAY: z.coerce.number().int().min(1).max(1000).default(60),
    FLO_WHATSAPP_GLOBAL_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(60),
    FLO_WHATSAPP_GLOBAL_PER_DAY: z.coerce.number().int().min(1).max(100_000).default(300),
    FLO_WHATSAPP_QUEUE_LIMIT: z.coerce.number().int().min(10).max(10_000).default(500),
    FLO_WHATSAPP_LINK_DAYS: z.coerce.number().int().min(1).max(365).default(180),
    FLO_WHATSAPP_PROPOSAL_TTL_MINUTES: z.coerce.number().int().min(15).max(240).default(60),

    // Chatwoot support desk (docs/CHATWOOT-INTEGRATION.md). Off by default: nothing is
    // mirrored, no webhook is accepted and Flo never hands over. A Chatwoot outage never
    // blocks RentFlow: mirroring is queued (outbox) and retried.
    CHATWOOT_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // The REST API, reached from the API container (internal, e.g. http://chatwoot-web:3000).
    CHATWOOT_API_URL: optional(z.url()),
    // The dashboard address agents open (links in alerts and the vendor portal).
    CHATWOOT_PUBLIC_URL: optional(z.url()),
    CHATWOOT_ACCOUNT_ID: z.coerce.number().int().min(1).default(1),
    // Access token of the integration user (creates contacts, conversations, notes, labels).
    CHATWOOT_API_TOKEN: optional(z.string().trim().min(16)),
    // Access token of the "Flo" agent bot: Flo's messages are posted as the bot.
    CHATWOOT_BOT_TOKEN: optional(z.string().trim().min(16)),
    CHATWOOT_BRIDGE_USER_ID: z.coerce.number().int().min(1).optional(),
    // Who a handoff is assigned to (a Chatwoot user id; empty = unassigned).
    CHATWOOT_HANDOFF_ASSIGNEE_ID: z.coerce.number().int().min(1).optional(),
    CHATWOOT_INBOX_WHATSAPP: z.coerce.number().int().min(1).optional(),
    CHATWOOT_INBOX_WEB: z.coerce.number().int().min(1).optional(),
    CHATWOOT_INBOX_SUPPORT: z.coerce.number().int().min(1).optional(),
    // Per-inbox webhook secrets (Chatwoot signs every webhook with HMAC-SHA256).
    CHATWOOT_WEBHOOK_SECRET_WHATSAPP: optional(z.string().trim().min(16)),
    CHATWOOT_WEBHOOK_SECRET_WEB: optional(z.string().trim().min(16)),
    CHATWOOT_WEBHOOK_SECRET_SUPPORT: optional(z.string().trim().min(16)),
    CHATWOOT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(8000),
    // Customer ↔ shop messages are answered in Chatwoot (the vendor portal links there
    // instead of its own inbox). Off until the Chatwoot path is verified end to end; the
    // messages are mirrored to Chatwoot either way.
    CHATWOOT_VENDOR_MESSAGES: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Human handoff: Flo stays silent for this long after a handoff, and — once a person has
    // replied — until this long after their latest reply (or until the conversation is
    // resolved or handed back in Chatwoot).
    FLO_HANDOFF_PAUSE_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
    FLO_HANDOFF_HUMAN_WINDOW_MINUTES: z.coerce.number().int().min(5).max(10_080).default(720),
    // Legacy single-recipient configuration for handoff alerts.
    SUPPORT_ALERT_WHATSAPP: optional(
      z
        .string()
        .trim()
        .regex(/^\+[1-9]\d{7,14}$/, 'Use E.164, e.g. +923001234567'),
    ),
    // Staff WhatsApp numbers for handoff alerts (comma-separated E.164, server-side only).
    SUPPORT_ALERT_WHATSAPP_NUMBERS: optional(
      z
        .string()
        .trim()
        .transform((value) => [...new Set(value.split(',').map((v) => v.trim()))])
        .pipe(z.array(z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use E.164, e.g. +923001234567'))),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.BOOKING_CONFIRMATION_MODE === 'prepaid') {
      for (const key of ['NAYAPAY_PAYEE_TITLE', 'NAYAPAY_PAYEE_ACCOUNT']) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Required when BOOKING_CONFIRMATION_MODE=prepaid',
          });
        }
      }
    }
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
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: [env.GOOGLE_CLIENT_ID ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID'],
        message: 'Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither',
      });
    }
    if (env.N8N_SERVICE_TOKEN !== undefined && env.N8N_SERVICE_TOKEN.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['N8N_SERVICE_TOKEN'],
        message: 'Must be at least 32 characters',
      });
    }
    if (env.FLO_WHATSAPP_ENABLED) {
      if (!env.N8N_SERVICE_TOKEN) {
        ctx.addIssue({
          code: 'custom',
          path: ['N8N_SERVICE_TOKEN'],
          message: 'Required when FLO_WHATSAPP_ENABLED=true (messages arrive through n8n)',
        });
      }
      if (floWhatsappSessions(env).length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['FLO_WHATSAPP_SESSIONS'],
          message: 'Required when FLO_WHATSAPP_ENABLED=true (comma-separated WAHA session names)',
        });
      }
      if (floWhatsappSessions(env).some((s) => !/^[A-Za-z0-9_-]{1,64}$/.test(s))) {
        ctx.addIssue({
          code: 'custom',
          path: ['FLO_WHATSAPP_SESSIONS'],
          message: 'Session names may contain letters, digits, _ and - only',
        });
      }
      if (env.FLO_WHATSAPP_REQUIRE_HMAC && !env.WAHA_WEBHOOK_HMAC_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['WAHA_WEBHOOK_HMAC_KEY'],
          message:
            'Required when FLO_WHATSAPP_ENABLED=true (or set FLO_WHATSAPP_REQUIRE_HMAC=false, documented risk)',
        });
      }
    }
    for (const key of [
      'N8N_RECEIPTS_TOKEN',
      'N8N_EVENT_WEBHOOK_TOKEN',
      'N8N_CONVERSATION_TOKEN',
      'N8N_PAYMENTS_TOKEN',
    ]) {
      if (env[key] !== undefined && env[key].length < 32) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Must be at least 32 characters' });
      }
      if (env[key] !== undefined && !env.N8N_SERVICE_TOKEN) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Requires N8N_SERVICE_TOKEN' });
      }
    }
    const n8nTokens = [
      env.N8N_SERVICE_TOKEN,
      env.N8N_RECEIPTS_TOKEN,
      env.N8N_EVENT_WEBHOOK_TOKEN,
      env.N8N_CONVERSATION_TOKEN,
      env.N8N_PAYMENTS_TOKEN,
      env.WAHA_WEBHOOK_HMAC_KEY,
    ];
    const presentTokens = n8nTokens.filter(Boolean);
    if (new Set(presentTokens).size !== presentTokens.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['N8N_RECEIPTS_TOKEN'],
        message: 'Each n8n credential must be a different value',
      });
    }
    if (env.N8N_EVENT_WEBHOOK_URL && !env.N8N_EVENT_WEBHOOK_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['N8N_EVENT_WEBHOOK_TOKEN'],
        message: 'Required when N8N_EVENT_WEBHOOK_URL is set',
      });
    }
    if (env.N8N_ALLOWED_IPS !== undefined) {
      const parsed = parseAllowedIps(env.N8N_ALLOWED_IPS);
      if (!parsed.ok) {
        ctx.addIssue({ code: 'custom', path: ['N8N_ALLOWED_IPS'], message: parsed.message });
      }
    }
    if (env.N8N_LIVE_RECIPIENT_MODE === 'public') {
      for (const key of ['N8N_LIVE_EMAIL_TEST_RECIPIENTS', 'N8N_LIVE_WHATSAPP_TEST_RECIPIENTS']) {
        if (env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Clear the test recipient list when N8N_LIVE_RECIPIENT_MODE=public',
          });
        }
      }
    }
    if (env.N8N_LIVE_EMAIL_ENABLED && env.N8N_LIVE_RECIPIENT_MODE === 'test') {
      const list = liveEmailRecipients(env);
      if (list.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['N8N_LIVE_EMAIL_TEST_RECIPIENTS'],
          message:
            'Required when N8N_LIVE_EMAIL_ENABLED=true (live e-mail goes to test recipients only)',
        });
      }
      if (list.some((a) => !z.email().safeParse(a).success)) {
        ctx.addIssue({
          code: 'custom',
          path: ['N8N_LIVE_EMAIL_TEST_RECIPIENTS'],
          message: 'Must be a comma-separated list of e-mail addresses',
        });
      }
    }
    if (env.N8N_LIVE_WHATSAPP_ENABLED && env.N8N_LIVE_RECIPIENT_MODE === 'test') {
      const list = liveWhatsappRecipients(env);
      if (list.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['N8N_LIVE_WHATSAPP_TEST_RECIPIENTS'],
          message:
            'Required when N8N_LIVE_WHATSAPP_ENABLED=true (live WhatsApp goes to test numbers only)',
        });
      }
      if (list.some((n) => !/^(\+[1-9]\d{7,14}|lid:\d{6,25})$/.test(n))) {
        ctx.addIssue({
          code: 'custom',
          path: ['N8N_LIVE_WHATSAPP_TEST_RECIPIENTS'],
          message:
            'Must be a comma-separated list of E.164 numbers (+923001234567) or WhatsApp privacy ids (lid:123456789012345)',
        });
      }
    }
    if (env.N8N_SECURITY_WEBHOOK_URL && !env.N8N_EVENT_WEBHOOK_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['N8N_EVENT_WEBHOOK_TOKEN'],
        message: 'Required when N8N_SECURITY_WEBHOOK_URL is set (it signs the wake-up)',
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
    ...(env.N8N_RECEIPTS_TOKEN ? [['N8N_RECEIPTS_TOKEN', env.N8N_RECEIPTS_TOKEN]] : []),
    ...(env.N8N_EVENT_WEBHOOK_TOKEN
      ? [['N8N_EVENT_WEBHOOK_TOKEN', env.N8N_EVENT_WEBHOOK_TOKEN]]
      : []),
    ...(env.AI_CONFIG_ENCRYPTION_KEY
      ? [['AI_CONFIG_ENCRYPTION_KEY', env.AI_CONFIG_ENCRYPTION_KEY]]
      : []),
    ...(env.ACCOUNT_SECURITY_KEY ? [['ACCOUNT_SECURITY_KEY', env.ACCOUNT_SECURITY_KEY]] : []),
    ...(env.N8N_CONVERSATION_TOKEN ? [['N8N_CONVERSATION_TOKEN', env.N8N_CONVERSATION_TOKEN]] : []),
    ...(env.WAHA_WEBHOOK_HMAC_KEY ? [['WAHA_WEBHOOK_HMAC_KEY', env.WAHA_WEBHOOK_HMAC_KEY]] : []),
    ...(env.N8N_PAYMENTS_TOKEN ? [['N8N_PAYMENTS_TOKEN', env.N8N_PAYMENTS_TOKEN]] : []),
  ];
  for (const [key, value] of secrets) {
    const reason = !PLACEHOLDER_SECRET.test(value) && weakSecretReason(value);
    if (reason) issues.push([key, `${key} ${reason}; generate a random value`]);
  }
  if (
    env.AI_CONFIG_ENCRYPTION_KEY &&
    [env.JWT_SECRET, env.CSRF_SECRET].includes(env.AI_CONFIG_ENCRYPTION_KEY)
  ) {
    issues.push(['AI_CONFIG_ENCRYPTION_KEY', 'must differ from JWT_SECRET and CSRF_SECRET']);
  }
  for (const key of [
    'N8N_SERVICE_TOKEN',
    'N8N_RECEIPTS_TOKEN',
    'N8N_EVENT_WEBHOOK_TOKEN',
    'N8N_CONVERSATION_TOKEN',
    'N8N_PAYMENTS_TOKEN',
    'WAHA_WEBHOOK_HMAC_KEY',
  ]) {
    if (env[key] && [env.JWT_SECRET, env.CSRF_SECRET].includes(env[key])) {
      issues.push([key, 'must differ from JWT_SECRET and CSRF_SECRET']);
    }
  }
  // Batch E: the WAHA webhook HMAC may only be waived outside production.
  if (env.FLO_WHATSAPP_ENABLED && !env.FLO_WHATSAPP_REQUIRE_HMAC) {
    issues.push([
      'FLO_WHATSAPP_REQUIRE_HMAC',
      'must be true in production (inbound WhatsApp messages need the WAHA HMAC)',
    ]);
  }
  // The event webhook carries only {eventId, type}, but its token must never cross
  // the network in clear text.
  if (env.N8N_EVENT_WEBHOOK_URL && URL.canParse(env.N8N_EVENT_WEBHOOK_URL)) {
    const hook = new URL(env.N8N_EVENT_WEBHOOK_URL);
    if (local ? !isLoopbackUrl(hook.href) : hook.protocol !== 'https:') {
      issues.push(['N8N_EVENT_WEBHOOK_URL', 'must use https:// in production']);
    }
  }
  // Google returns the authorization code to this URL: never over plain http in production.
  if (env.GOOGLE_REDIRECT_URI && URL.canParse(env.GOOGLE_REDIRECT_URI)) {
    const redirect = new URL(env.GOOGLE_REDIRECT_URI);
    if (local ? !isLoopbackUrl(redirect.href) : redirect.protocol !== 'https:') {
      issues.push(['GOOGLE_REDIRECT_URI', 'must use https:// in production']);
    }
    if (redirect.pathname !== '/api/v1/auth/google/callback' || redirect.search) {
      issues.push(['GOOGLE_REDIRECT_URI', 'must be <API origin>/api/v1/auth/google/callback']);
    }
  }
  // Batch F: split hosting (frontend on a static host such as Cloudflare Pages, API on its own
  // origin). The derived default (<APP_BASE_URL>/api/v1/…) only works when Express serves the
  // frontend, so without FRONTEND_DIST_DIR the API callback must be named explicitly.
  if (
    env.GOOGLE_CLIENT_ID &&
    env.GOOGLE_CLIENT_SECRET &&
    !env.GOOGLE_REDIRECT_URI &&
    !env.FRONTEND_DIST_DIR
  ) {
    issues.push([
      'GOOGLE_REDIRECT_URI',
      'is required when the frontend is not served by this API (e.g. https://api.rentflow.software/api/v1/auth/google/callback)',
    ]);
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

/** Google sign-in settings derived from the environment (`enabled: false` when unset). */
export function googleAuthConfig(env) {
  const enabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const derived =
    env.NODE_ENV === 'production'
      ? `${new URL(env.APP_BASE_URL).origin}/api/v1/auth/google/callback`
      : `http://localhost:${env.PORT}/api/v1/auth/google/callback`;
  return Object.freeze({
    enabled,
    clientId: env.GOOGLE_CLIENT_ID ?? null,
    clientSecret: env.GOOGLE_CLIENT_SECRET ?? null,
    redirectUri: env.GOOGLE_REDIRECT_URI ?? derived,
  });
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
    googleAuth: googleAuthConfig(env),
    // A local production-mode check never listens on a public interface.
    listenHost: env.PRODUCTION_LOCAL_VERIFICATION ? '127.0.0.1' : env.HOST,
  });
}
