import { cookieNames, setSessionCookie } from './cookies.js';
import { createSession, revokeSessionToken } from './sessions.js';

/**
 * Starts a browser session for `user`: revokes the session this browser already had,
 * creates a new server-side session, sets the HTTP-only session cookie and rotates the
 * CSRF nonce (prevents session fixation and reuse of pre-sign-in CSRF tokens). Every
 * sign-in path uses this — password, registration and Google (Batch A).
 */
export async function startBrowserSession({ req, res, env, csrf, user }) {
  const previous = req.cookies?.[cookieNames(env).session];
  if (previous) await revokeSessionToken(previous, env);

  const { token } = await createSession(user, env);
  setSessionCookie(res, env, token);
  csrf.rotate(res);
}
