import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { parseAllowedIps } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { IntegrationNonce } from './n8n.models.js';

/**
 * Service authentication for n8n → RentFlow calls (`/api/v1/integrations/n8n`).
 * These are not browser endpoints: no cookies, no CSRF. Layers, in order:
 *
 * 1. Source allowlist (N8N_ALLOWED_IPS, optional) on req.ip.
 * 2. Per-IP limit on failed authentication (brute force).
 * 3. Bearer credential, looked up by SHA-256 digest in constant time. Each
 *    credential has scopes: the main N8N_SERVICE_TOKEN has all of them; the
 *    optional N8N_RECEIPTS_TOKEN may only record provider receipts, and the optional
 *    N8N_CONVERSATION_TOKEN (Batch E) may only hand over and process WhatsApp messages.
 * 4. Request signature — KEPT from Phase 10B (not removed until a verified
 *    replacement exists):
 *      v1  X-RentFlow-Timestamp + X-RentFlow-Signature =
 *          hex HMAC-SHA256(token, `${timestamp}.${raw body}`)   (legacy workflows)
 *      v2  additionally X-RentFlow-Signature-Version: 2 and X-RentFlow-Nonce;
 *          the HMAC covers timestamp, nonce, method, path and body, and each
 *          nonce is accepted once (stored ~15 min) — a captured request can
 *          neither be replayed nor re-targeted at another endpoint.
 *    Every endpoint added in automation Phase 1 requires v2.
 * 5. Per-credential rate limit (N8N_RATE_LIMIT_PER_MINUTE).
 *
 * Errors never echo tokens, signatures or nonces.
 */

export const SIGNATURE_WINDOW_MS = 5 * 60_000;
// `conversation` (Batch E): Flo WhatsApp inbound intake and processing only.
// `payments` (prepaid Phase 4): NayaPay notification email intake only. Not held by the core
// token: only N8N_PAYMENTS_TOKEN carries it, so no other workflow can report money received.
export const SCOPES = Object.freeze(['events', 'delivery', 'receipts', 'ops', 'conversation']);
export const PAYMENTS_SCOPE = 'payments';
const NONCE = /^[A-Za-z0-9_-]{16,100}$/;

/** v1: HMAC-SHA256 hex of `${timestamp}.${rawBody}` with the service token. */
export function signIntegrationRequest(token, timestamp, rawBody = '') {
  return createHmac('sha256', token).update(`${timestamp}.${rawBody}`).digest('hex');
}

/** v2: HMAC-SHA256 hex over timestamp, nonce, method, path (with query) and body. */
export function signIntegrationRequestV2(token, { timestamp, nonce, method, path, rawBody = '' }) {
  return createHmac('sha256', token)
    .update(['v2', timestamp, nonce, String(method).toUpperCase(), path, rawBody].join('\n'))
    .digest('hex');
}

const digest = (value) => createHash('sha256').update(String(value)).digest();

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The configured credentials (token digests for lookup; the token itself only as HMAC key). */
export function integrationCredentials(env) {
  const list = [];
  if (env.N8N_SERVICE_TOKEN) {
    list.push({
      id: 'n8n-core',
      scopes: new Set(SCOPES),
      tokenDigest: digest(env.N8N_SERVICE_TOKEN),
      signingKey: env.N8N_SERVICE_TOKEN,
    });
  }
  if (env.N8N_RECEIPTS_TOKEN) {
    list.push({
      id: 'n8n-receipts',
      scopes: new Set(['receipts']),
      tokenDigest: digest(env.N8N_RECEIPTS_TOKEN),
      signingKey: env.N8N_RECEIPTS_TOKEN,
    });
  }
  if (env.N8N_CONVERSATION_TOKEN) {
    list.push({
      id: 'n8n-conversation',
      scopes: new Set(['conversation']),
      tokenDigest: digest(env.N8N_CONVERSATION_TOKEN),
      signingKey: env.N8N_CONVERSATION_TOKEN,
    });
  }
  if (env.N8N_PAYMENTS_TOKEN) {
    list.push({
      id: 'n8n-payments',
      scopes: new Set([PAYMENTS_SCOPE]),
      tokenDigest: digest(env.N8N_PAYMENTS_TOKEN),
      signingKey: env.N8N_PAYMENTS_TOKEN,
    });
  }
  return list;
}

const unauthenticated = (
  code = 'SERVICE_UNAUTHENTICATED',
  message = 'Invalid service credentials',
) => new ApiError(401, code, message);

/** 1. Source allowlist. */
export function sourceAllowlist(env) {
  if (!env.N8N_ALLOWED_IPS) return (req, res, next) => next();
  const { value: list } = parseAllowedIps(env.N8N_ALLOWED_IPS);
  return (req, res, next) => {
    let ip = String(req.ip ?? '');
    if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
    const family = isIP(ip);
    if (family && list.check(ip, family === 6 ? 'ipv6' : 'ipv4')) return next();
    return next(
      new ApiError(403, 'SOURCE_NOT_ALLOWED', 'This address may not call the integration'),
    );
  };
}

/** 2. Failed-authentication limit per IP (only 401/403 count). */
export function failedAuthLimiter({ limit = 30 } = {}) {
  return rateLimit({
    windowMs: 15 * 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode !== 401 && res.statusCode !== 403,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many failed integration requests')),
  });
}

/** 3 + 4. Credential and signature (v1 or v2). Sets req.integration. */
export function serviceAuthentication(env) {
  const credentials = integrationCredentials(env);
  return async (req, res, next) => {
    const auth = req.get('authorization') ?? '';
    if (!auth.startsWith('Bearer ')) return next(unauthenticated());
    const presented = digest(auth.slice(7));
    let credential = null;
    for (const candidate of credentials) {
      // Every credential is compared (constant time) — no early exit by position.
      if (timingSafeEqual(candidate.tokenDigest, presented)) credential = candidate;
    }
    if (!credential) return next(unauthenticated());

    const timestamp = req.get('x-rentflow-timestamp') ?? '';
    const ts = Number(timestamp);
    if (!/^\d{10,16}$/.test(timestamp) || Math.abs(Date.now() - ts) > SIGNATURE_WINDOW_MS) {
      return next(unauthenticated('SIGNATURE_EXPIRED', 'Missing or stale request timestamp'));
    }
    const signature = req.get('x-rentflow-signature') ?? '';
    const rawBody = req.rawBody?.toString('utf8') ?? '';
    const version = req.get('x-rentflow-signature-version') ?? '1';
    if (version === '2') {
      const nonce = req.get('x-rentflow-nonce') ?? '';
      if (!NONCE.test(nonce))
        return next(unauthenticated('NONCE_INVALID', 'Missing or malformed nonce'));
      const expected = signIntegrationRequestV2(credential.signingKey, {
        timestamp,
        nonce,
        method: req.method,
        path: req.originalUrl,
        rawBody,
      });
      if (!safeEqual(signature, expected)) {
        return next(unauthenticated('SIGNATURE_INVALID', 'Invalid request signature'));
      }
      try {
        await IntegrationNonce.create({ _id: `${credential.id}:${nonce}`, createdAt: new Date() });
      } catch (error) {
        if (error?.code === 11000) {
          return next(unauthenticated('REQUEST_REPLAYED', 'This request was already received'));
        }
        return next(error);
      }
    } else if (version === '1') {
      if (
        !safeEqual(signature, signIntegrationRequest(credential.signingKey, timestamp, rawBody))
      ) {
        return next(unauthenticated('SIGNATURE_INVALID', 'Invalid request signature'));
      }
    } else {
      return next(unauthenticated('SIGNATURE_INVALID', 'Unknown signature version'));
    }
    req.integration = {
      credential: credential.id,
      scopes: credential.scopes,
      signatureVersion: Number(version),
    };
    return next();
  };
}

// ---- RentFlow → n8n event push (Phase 2B) ---------------------------------------------------

/**
 * Signed event pushes. The push carries a short-lived HS256 JWT (Authorization:
 * Bearer) instead of a reusable header token, so whatever n8n stores of the
 * request (its Webhook node records headers) is single-use and expires in a
 * minute. The signing secret (N8N_EVENT_WEBHOOK_TOKEN) is never transmitted: it
 * lives in RentFlow's environment and in n8n's encrypted "JWT Auth" credential.
 *
 * Claims: iss "rentflow", aud = the event-intake endpoint, sub/evt = event id,
 * etype = event type, mth = POST, jti = random single-use id, iat, exp = iat + 60 s.
 * n8n's Webhook node verifies signature and expiry natively (before any execution
 * starts); W1 checks the claims against the body; RentFlow verifies the token
 * again when n8n claims the event and accepts each jti once (replay protection).
 */
export const EVENT_PUSH = Object.freeze({
  issuer: 'rentflow',
  audience: 'rentflow-n8n-event-intake',
  algorithm: 'HS256',
  lifetimeSeconds: 60,
});
const JTI = /^[a-f0-9]{32}$/;
const EVENT_ID = /^[a-f0-9]{24}$/;

/** Signs one push. Returns the compact JWT. */
export function signEventPush(secret, { eventId, type }, now = new Date()) {
  const iat = Math.floor(now.getTime() / 1000);
  return jwt.sign(
    {
      iss: EVENT_PUSH.issuer,
      aud: EVENT_PUSH.audience,
      sub: String(eventId),
      evt: String(eventId),
      etype: String(type),
      mth: 'POST',
      jti: randomBytes(16).toString('hex'),
      iat,
      exp: iat + EVENT_PUSH.lifetimeSeconds,
    },
    secret,
    { algorithm: EVENT_PUSH.algorithm },
  );
}

const pushRejected = (code, message, status = 401) => new ApiError(status, code, message);

/**
 * Verifies a push token forwarded by n8n for event `eventId` and consumes its jti.
 * Throws 401 (invalid / expired / wrong event) or 409 PUSH_REPLAYED.
 */
export async function consumeEventPush(secret, token, { eventId, now = new Date() }) {
  if (!secret) {
    throw pushRejected('PUSH_NOT_CONFIGURED', 'Signed event pushes are not configured', 400);
  }
  let claims;
  try {
    claims = jwt.verify(token, secret, {
      algorithms: [EVENT_PUSH.algorithm],
      issuer: EVENT_PUSH.issuer,
      audience: EVENT_PUSH.audience,
      clockTimestamp: Math.floor(now.getTime() / 1000),
    });
  } catch (error) {
    if (error?.name === 'TokenExpiredError') {
      throw pushRejected('PUSH_EXPIRED', 'The event push has expired');
    }
    throw pushRejected('PUSH_SIGNATURE_INVALID', 'Invalid event push signature');
  }
  const lifetime = Number(claims.exp) - Number(claims.iat);
  if (
    !Number.isInteger(claims.iat) ||
    !Number.isInteger(claims.exp) ||
    lifetime <= 0 ||
    lifetime > EVENT_PUSH.lifetimeSeconds ||
    claims.mth !== 'POST' ||
    !JTI.test(String(claims.jti ?? '')) ||
    !EVENT_ID.test(String(claims.evt ?? '')) ||
    claims.sub !== claims.evt
  ) {
    throw pushRejected('PUSH_SIGNATURE_INVALID', 'Invalid event push claims');
  }
  if (claims.evt !== String(eventId)) {
    throw pushRejected('PUSH_EVENT_MISMATCH', 'The push was signed for another event');
  }
  try {
    await IntegrationNonce.create({
      _id: `event-push:${claims.jti}`,
      createdAt: now,
      meta: { eventId: claims.evt },
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw pushRejected('PUSH_REPLAYED', 'This event push was already received', 409);
    }
    throw error;
  }
  return { eventId: claims.evt, type: claims.etype, jti: claims.jti };
}

/** 5. Requests per minute per credential. */
export function credentialLimiter(env) {
  return rateLimit({
    windowMs: 60_000,
    limit: env.N8N_RATE_LIMIT_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `credential:${req.integration?.credential ?? 'none'}`,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Integration request rate exceeded')),
  });
}

/** Route guard: the credential must hold `scope`; `v2` demands a path-bound signature. */
export function requireAccess(scope, { v2 = false } = {}) {
  return (req, res, next) => {
    if (!req.integration?.scopes.has(scope)) {
      return next(
        new ApiError(403, 'SCOPE_FORBIDDEN', 'This credential may not use this endpoint'),
      );
    }
    if (v2 && req.integration.signatureVersion !== 2) {
      return next(
        unauthenticated(
          'SIGNATURE_VERSION_REQUIRED',
          'This endpoint requires a version 2 request signature',
        ),
      );
    }
    return next();
  };
}
