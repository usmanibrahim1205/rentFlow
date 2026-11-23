import { clearSessionCookie, cookieNames } from '../modules/auth/cookies.js';
import { resolveSession } from '../modules/auth/sessions.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Requires a valid session cookie. On success sets:
 *   req.user  — the Mongoose User document (role comes from the database, never the client)
 *   req.auth  — { sessionId, expiresAt }
 */
export function createAuthenticate(env) {
  const cookieName = cookieNames(env).session;

  return async function authenticate(req, res, next) {
    const token = req.cookies?.[cookieName];
    if (!token) return next(ApiError.unauthenticated());

    const resolved = await resolveSession(token, env);
    if (!resolved) {
      clearSessionCookie(res, env);
      return next(ApiError.unauthenticated('Your session has expired. Please sign in again.'));
    }

    req.user = resolved.user;
    req.auth = { sessionId: resolved.sessionId, expiresAt: resolved.expiresAt };
    return next();
  };
}

/** Allows the request only if the authenticated user has one of the given roles. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(ApiError.unauthenticated());
    if (!roles.includes(req.user.role)) return next(ApiError.forbidden());
    return next();
  };
}
