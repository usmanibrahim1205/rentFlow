import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from '../../../utils/ApiError.js';
import { op } from '../../../utils/query.js';
import { audit } from '../../accountSecurity/challenges.js';
import { User } from '../../users/user.model.js';
import { verifyPassword } from '../password.js';
import { GoogleAuthAttempt, GoogleSignupTicket } from './google.models.js';
import { GoogleAuthError, validateGoogleClaims } from './provider.js';

/**
 * Google sign-in, registration and account linking (Batch A). See docs/GOOGLE-SIGN-IN.md.
 *
 * Identity rules:
 * - An account is recognised ONLY by the linked Google subject (`google.sub`). A matching
 *   email address never signs anyone in and never links anything: when the Google address
 *   already belongs to a RentFlow account, the person is told to sign in with that
 *   account's password and link Google from their account settings.
 * - Linking requires an existing signed-in session, a fresh password confirmation, a
 *   CSRF-protected start request, and the same session at the callback.
 * - Google registration always creates a `customer`; disabled accounts and vendor
 *   accounts never sign in through Google.
 */

export const ATTEMPT_TTL_MS = 10 * 60 * 1000;
export const SIGNUP_TTL_MS = 15 * 60 * 1000;

const randomToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (value) => createHash('sha256').update(String(value)).digest('hex');
const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');

/** Callback outcomes the browser is redirected with (`?google_error=<code>`). */
export const GOOGLE_ERRORS = Object.freeze({
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
  FAILED: 'failed',
  EMAIL_UNVERIFIED: 'email_unverified',
  ACCOUNT_EXISTS: 'account_exists',
  UNAVAILABLE: 'unavailable',
  ALREADY_LINKED: 'already_linked',
  DIFFERENT_GOOGLE: 'different_google',
  SESSION_CHANGED: 'session_changed',
});

const RETURN_TO_PATTERN = /^\/(?!\/)[\w\-./~%?=&#+,:@!$'()*;]*$/;

/**
 * A same-site path to return to after sign-in, or null. Absolute URLs, protocol-relative
 * `//host` paths, backslashes, control characters and API paths are refused, so the
 * redirect can never leave the RentFlow web app (open-redirect protection).
 */
export function safeReturnTo(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return null;
  if (!RETURN_TO_PATTERN.test(value)) return null;
  if (value.includes('\\') || /^\/api(\/|$)/i.test(value)) return null;
  // Never bounce back into the authentication pages themselves.
  if (/^\/(login|register|vendor\/login)(\/|\?|#|$)/.test(value)) return null;
  return value;
}

const disabled = () =>
  new ApiError(404, 'GOOGLE_AUTH_DISABLED', 'Google sign-in is not available right now');

const hasPassword = async (userId) =>
  Boolean(await User.exists({ _id: userId, passwordHash: op({ $type: 'string' }) }));

export function createGoogleAuthService({ env, provider }) {
  const config = env.googleAuth ?? { enabled: false };
  const enabled = Boolean(config.enabled && provider);
  const assertEnabled = () => {
    if (!enabled) throw disabled();
  };

  /**
   * Creates an attempt and returns `{ url, binding }`. The caller puts `binding` in the
   * HTTP-only attempt cookie; the URL carries `state`, `nonce` and the S256 challenge.
   */
  async function start({ intent, user = null, currentPassword, returnTo, ip }, now = new Date()) {
    assertEnabled();
    if (intent === 'link') {
      if (!user) throw ApiError.unauthenticated();
      if (user.role !== 'customer') {
        throw new ApiError(403, 'GOOGLE_NOT_ALLOWED', 'Google sign-in is for customer accounts');
      }
      if (user.google?.sub) {
        throw new ApiError(409, 'GOOGLE_ALREADY_LINKED', 'A Google account is already linked');
      }
      // Re-prove ownership: a borrowed or stolen session alone cannot attach a Google
      // identity that would outlive the session.
      const withHash = await User.findById(user._id).select('+passwordHash');
      if (
        !withHash?.passwordHash ||
        !(await verifyPassword(withHash.passwordHash, currentPassword ?? ''))
      ) {
        await audit({
          user,
          action: 'google_link_failed',
          outcome: 'failure',
          reason: 'password',
          ip,
        });
        throw ApiError.validation([
          { location: 'body', path: 'currentPassword', message: 'Current password is incorrect' },
        ]);
      }
    }
    const binding = randomToken();
    const state = randomToken();
    const nonce = randomToken();
    const codeVerifier = randomToken(); // 43 chars, within RFC 7636's 43–128
    await GoogleAuthAttempt.create({
      bindingHash: tokenHash(binding),
      state,
      nonce,
      codeVerifier,
      intent,
      user: intent === 'link' ? user._id : null,
      returnTo: safeReturnTo(returnTo),
      expiresAt: new Date(now.getTime() + ATTEMPT_TTL_MS),
    });
    const url = provider.authorizationUrl({
      state,
      nonce,
      codeChallenge: challengeOf(codeVerifier),
    });
    return { url, binding };
  }

  /**
   * Handles Google's redirect. Never throws: returns one of
   *   { kind: 'session', user, returnTo }       sign in
   *   { kind: 'signup', ticket, returnTo }      new person → complete registration
   *   { kind: 'linked', user }                  Google linked to the signed-in account
   *   { kind: 'error', code, intent }           shown on the sign-in / account page
   */
  async function callback({ binding, state, code, error, sessionUser, ip }, now = new Date()) {
    if (!enabled) return { kind: 'error', code: GOOGLE_ERRORS.FAILED, intent: 'login' };
    // Consume first (single use) — even a cancelled or failed callback burns the attempt,
    // so a captured callback URL can never be replayed.
    const attempt =
      binding && typeof state === 'string' && state.length <= 100
        ? await GoogleAuthAttempt.findOneAndDelete({
            bindingHash: tokenHash(binding),
            state,
            expiresAt: op({ $gt: now }),
          }).lean()
        : null;
    if (!attempt) return { kind: 'error', code: GOOGLE_ERRORS.EXPIRED, intent: 'login' };
    const fail = async (errorCode, reason, user = null) => {
      await audit({
        user,
        action: attempt.intent === 'link' ? 'google_link_failed' : 'google_signin_failed',
        outcome: 'failure',
        reason: reason ?? errorCode,
        ip,
      });
      return { kind: 'error', code: errorCode, intent: attempt.intent };
    };

    if (error) {
      return fail(
        error === 'access_denied' ? GOOGLE_ERRORS.CANCELLED : GOOGLE_ERRORS.FAILED,
        'provider_error',
      );
    }
    if (typeof code !== 'string' || code.length === 0 || code.length > 2048) {
      return fail(GOOGLE_ERRORS.FAILED, 'no_code');
    }

    let identity;
    try {
      const claims = await provider.exchangeCode({ code, codeVerifier: attempt.codeVerifier });
      identity = validateGoogleClaims(claims, {
        clientId: config.clientId,
        nonce: attempt.nonce,
        now,
      });
    } catch (caught) {
      const unverified = caught instanceof GoogleAuthError && caught.code === 'EMAIL_NOT_VERIFIED';
      return fail(
        unverified ? GOOGLE_ERRORS.EMAIL_UNVERIFIED : GOOGLE_ERRORS.FAILED,
        caught instanceof GoogleAuthError ? caught.code : 'exchange',
      );
    }

    if (attempt.intent === 'link') return link(attempt, identity, sessionUser, { ip, now, fail });

    const existing = await User.findOne({ 'google.sub': identity.sub });
    if (existing) {
      if (existing.status !== 'active' || existing.role !== 'customer') {
        return fail(GOOGLE_ERRORS.UNAVAILABLE, 'account_unavailable', existing);
      }
      await audit({ user: existing, action: 'google_signin', outcome: 'success', ip });
      return { kind: 'session', user: existing, returnTo: attempt.returnTo };
    }
    // Same address, different (or no) Google link: never linked automatically.
    if (await User.exists({ email: identity.email })) {
      return fail(GOOGLE_ERRORS.ACCOUNT_EXISTS, 'email_in_use');
    }
    const ticket = randomToken();
    await GoogleSignupTicket.create({
      ticketHash: tokenHash(ticket),
      sub: identity.sub,
      email: identity.email,
      emailTrusted: identity.emailTrusted,
      suggestedName: identity.name,
      returnTo: attempt.returnTo,
      expiresAt: new Date(now.getTime() + SIGNUP_TTL_MS),
    });
    return { kind: 'signup', ticket, returnTo: attempt.returnTo };
  }

  async function link(attempt, identity, sessionUser, { ip, now, fail }) {
    if (!sessionUser || String(sessionUser._id) !== String(attempt.user)) {
      return fail(GOOGLE_ERRORS.SESSION_CHANGED, 'session_changed');
    }
    if (sessionUser.role !== 'customer' || sessionUser.status !== 'active') {
      return fail(GOOGLE_ERRORS.UNAVAILABLE, 'account_unavailable', sessionUser);
    }
    if (sessionUser.google?.sub === identity.sub) return { kind: 'linked', user: sessionUser };
    if (sessionUser.google?.sub)
      return fail(GOOGLE_ERRORS.DIFFERENT_GOOGLE, 'different_google', sessionUser);
    const owner = await User.exists({ 'google.sub': identity.sub });
    if (owner) return fail(GOOGLE_ERRORS.ALREADY_LINKED, 'linked_elsewhere', sessionUser);
    try {
      const result = await User.updateOne(
        { _id: sessionUser._id, 'google.sub': op({ $exists: false }) },
        { $set: { google: { sub: identity.sub, email: identity.email, linkedAt: now } } },
      );
      if (result.matchedCount === 0) {
        return fail(GOOGLE_ERRORS.DIFFERENT_GOOGLE, 'raced', sessionUser);
      }
    } catch (caught) {
      if (caught?.code === 11000) return fail(GOOGLE_ERRORS.ALREADY_LINKED, 'raced', sessionUser);
      throw caught;
    }
    await audit({ user: sessionUser, action: 'google_linked', outcome: 'success', ip });
    return { kind: 'linked', user: sessionUser };
  }

  async function findSignup(ticket, now = new Date()) {
    assertEnabled();
    const doc = ticket
      ? await GoogleSignupTicket.findOne({
          ticketHash: tokenHash(ticket),
          usedAt: null,
          expiresAt: op({ $gt: now }),
        }).lean()
      : null;
    if (!doc) {
      throw new ApiError(
        410,
        'GOOGLE_SIGNUP_EXPIRED',
        'This Google sign-up has expired. Please continue with Google again.',
      );
    }
    return doc;
  }

  /** Creates the customer account for a pending Google registration. */
  async function completeSignup({ ticket, fullName, ip }, now = new Date()) {
    const doc = await findSignup(ticket, now);
    const conflict = (key) =>
      key === 'google'
        ? new ApiError(
            409,
            'GOOGLE_ALREADY_LINKED',
            'This Google account is already registered. Sign in instead.',
          )
        : new ApiError(409, 'EMAIL_IN_USE', 'An account with this email address already exists');
    if (await User.exists({ 'google.sub': doc.sub })) throw conflict('google');
    if (await User.exists({ email: doc.email })) throw conflict('email');
    let user;
    try {
      user = await User.create({
        email: doc.email,
        fullName,
        role: 'customer', // never anything else through Google
        google: { sub: doc.sub, email: doc.email, linkedAt: now },
        emailVerifiedAt: doc.emailTrusted ? now : null,
      });
    } catch (caught) {
      // A concurrent completion (or registration) won the race; the unique indexes decide.
      if (caught?.code === 11000) {
        throw conflict(caught.keyPattern?.['google.sub'] ? 'google' : 'email');
      }
      throw caught;
    }
    await GoogleSignupTicket.updateOne({ _id: doc._id }, { $set: { usedAt: now } });
    await audit({ user, action: 'account_registered', outcome: 'success', reason: 'google', ip });
    return { user, returnTo: doc.returnTo };
  }

  async function cancelSignup(ticket) {
    if (ticket) await GoogleSignupTicket.deleteOne({ ticketHash: tokenHash(ticket) });
  }

  /** Removes the Google link — only while a password remains to sign in with. */
  async function unlink(user, { ip } = {}) {
    if (!user.google?.sub) {
      throw new ApiError(409, 'GOOGLE_NOT_LINKED', 'No Google account is linked');
    }
    if (!(await hasPassword(user._id))) {
      throw new ApiError(
        409,
        'LAST_SIGN_IN_METHOD',
        'Google is the only way you sign in. Set a password first (use “Forgot your password?”), then unlink Google.',
      );
    }
    const result = await User.updateOne(
      { _id: user._id, 'google.sub': user.google.sub, passwordHash: op({ $type: 'string' }) },
      { $unset: { google: 1 } },
    );
    if (result.matchedCount === 0) {
      throw new ApiError(409, 'CONFLICT', 'Your sign-in methods changed. Reload and try again.');
    }
    await audit({ user, action: 'google_unlinked', outcome: 'success', ip });
  }

  /** The account's sign-in methods, for the account settings page. */
  async function methods(user) {
    return {
      password: await hasPassword(user._id),
      google: user.google?.sub
        ? { linked: true, email: user.google.email, linkedAt: user.google.linkedAt }
        : { linked: false },
      googleAvailable: enabled && user.role === 'customer',
    };
  }

  return { enabled, start, callback, findSignup, completeSignup, cancelSignup, unlink, methods };
}
