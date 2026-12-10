/**
 * Cookie names and attributes for the session and CSRF cookies.
 *
 * Production uses the `__Host-` prefix, which browsers only accept for
 * cookies that are Secure, have Path=/ and no Domain — so the cookie cannot
 * be set or shadowed by another subdomain.
 */
export function cookieNames(env) {
  const prefix = env.isProduction ? '__Host-' : '';
  return {
    session: `${prefix}rf_session`,
    csrf: `${prefix}rf_csrf`,
    // Batch A: Google sign-in attempt binding and pending Google registration (short-lived).
    googleAttempt: `${prefix}rf_oauth`,
    googleSignup: `${prefix}rf_gsignup`,
  };
}

export function baseCookieOptions(env) {
  return {
    httpOnly: true, // not readable from JavaScript
    secure: env.isProduction, // HTTPS only in production; local dev runs on http://localhost
    sameSite: 'lax', // not sent on cross-site sub-requests (fetch, forms, images)
    path: '/',
  };
}

export function setSessionCookie(res, env, token) {
  res.cookie(cookieNames(env).session, token, {
    ...baseCookieOptions(env),
    maxAge: env.sessionTtlMs,
  });
}

export function clearSessionCookie(res, env) {
  res.clearCookie(cookieNames(env).session, baseCookieOptions(env));
}
