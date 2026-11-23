import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { baseCookieOptions, cookieNames } from '../modules/auth/cookies.js';
import { ApiError } from '../utils/ApiError.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const NONCE_PATTERN = /^[\w-]{43}$/; // 32 random bytes, base64url

/**
 * CSRF protection using the signed double-submit pattern.
 *
 * - A random nonce lives in an HTTP-only cookie.
 * - The client obtains the matching token, HMAC(CSRF_SECRET, nonce), from
 *   GET /api/v1/auth/csrf and sends it in the `X-CSRF-Token` header on every
 *   state-changing request.
 *
 * Another site can make the browser send the cookie, but cannot read the token
 * (CORS blocks reading the response) or attach the custom header (CORS
 * preflight is rejected for foreign origins), so forged requests fail.
 */
export function createCsrf(env) {
  const cookieName = cookieNames(env).csrf;
  const sign = (nonce) => createHmac('sha256', env.CSRF_SECRET).update(nonce).digest('base64url');

  function setNonce(res) {
    const nonce = randomBytes(32).toString('base64url');
    res.cookie(cookieName, nonce, { ...baseCookieOptions(env), maxAge: env.sessionTtlMs });
    return nonce;
  }

  /** Returns a token for the current nonce, creating the nonce if needed. */
  function issueToken(req, res) {
    const existing = req.cookies?.[cookieName];
    const nonce = existing && NONCE_PATTERN.test(existing) ? existing : setNonce(res);
    return sign(nonce);
  }

  /** Replaces the nonce (on login/logout) so tokens from before are no longer valid. */
  function rotate(res) {
    setNonce(res);
  }

  function protect(req, res, next) {
    if (SAFE_METHODS.has(req.method)) return next();

    const nonce = req.cookies?.[cookieName];
    const provided = req.get('x-csrf-token');
    if (nonce && provided && NONCE_PATTERN.test(nonce)) {
      const expected = Buffer.from(sign(nonce));
      const actual = Buffer.from(provided);
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        return next();
      }
    }
    return next(new ApiError(403, 'CSRF_INVALID', 'Missing or invalid CSRF token'));
  }

  return { issueToken, rotate, protect };
}
