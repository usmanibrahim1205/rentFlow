import { OAuth2Client } from 'google-auth-library';

/**
 * Google OpenID Connect adapter (Batch A).
 *
 * Flow: authorization code + PKCE (S256), with `state` (CSRF/replay binding) and
 * `nonce` (ID-token replay binding). Only the identity scopes `openid email profile`
 * are ever requested — no Gmail, Drive, Calendar or other Google data — and no refresh
 * token is asked for (`access_type=online`). The tokens Google returns are used once to
 * read the verified identity and then discarded; nothing from Google is stored except
 * the subject identifier and the address it reported.
 *
 * ID-token verification is done by google-auth-library (signature against Google's
 * published keys, `aud` = our client id, `iss` = accounts.google.com, `exp`/`iat` with a
 * bounded lifetime) and then re-checked by `validateGoogleClaims`, which also enforces
 * the nonce and the verified-email rule. Tests inject a provider double with the same
 * two methods; they never contact Google.
 */

export const GOOGLE_SCOPES = Object.freeze(['openid', 'email', 'profile']);
export const GOOGLE_ISSUERS = Object.freeze(['accounts.google.com', 'https://accounts.google.com']);
const CLOCK_SKEW_SECONDS = 300;

/** A failure reported to the user as a generic "Google sign-in failed". */
export class GoogleAuthError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GoogleAuthError';
    this.code = code;
  }
}

/**
 * Checks verified ID-token claims. Returns the identity RentFlow uses:
 * `{ sub, email, emailVerified, emailTrusted, name }`. Throws GoogleAuthError otherwise.
 *
 * `emailTrusted`: Google's `email_verified` is authoritative for Gmail addresses and for
 * Google Workspace accounts (`hd` present). For other addresses it only says the address
 * was verified when the Google account was created, so RentFlow still sends its own
 * verification link before relying on that address for anything.
 */
export function validateGoogleClaims(claims, { clientId, nonce, now = new Date() }) {
  if (!claims || typeof claims !== 'object')
    throw new GoogleAuthError('INVALID_TOKEN', 'No claims');
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new GoogleAuthError('INVALID_TOKEN', 'Issuer');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!clientId || !audiences.includes(clientId)) {
    throw new GoogleAuthError('INVALID_TOKEN', 'Audience');
  }
  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId) {
    throw new GoogleAuthError('INVALID_TOKEN', 'Authorized party');
  }
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    throw new GoogleAuthError('INVALID_TOKEN', 'Expired');
  }
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SECONDS > nowSeconds) {
    throw new GoogleAuthError('INVALID_TOKEN', 'Issued in the future');
  }
  if (!nonce || claims.nonce !== nonce) throw new GoogleAuthError('INVALID_TOKEN', 'Nonce');
  if (typeof claims.sub !== 'string' || !/^[\w-]{1,255}$/.test(claims.sub)) {
    throw new GoogleAuthError('INVALID_TOKEN', 'Subject');
  }
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
  if (!email || !emailVerified) {
    throw new GoogleAuthError('EMAIL_NOT_VERIFIED', 'Google did not report a verified email');
  }
  const emailTrusted = email.endsWith('@gmail.com') || typeof claims.hd === 'string';
  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 100) : '';
  return { sub: claims.sub, email, emailVerified, emailTrusted, name };
}

/**
 * The real provider. `getCerts` exists for tests that verify a locally signed token
 * through the same library code path; production uses Google's published keys.
 */
export function createGoogleProvider(config, { getCerts } = {}) {
  const client = new OAuth2Client({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: config.redirectUri,
  });

  async function verifyIdToken(idToken) {
    if (getCerts) {
      const ticket = await client.verifySignedJwtWithCertsAsync(
        idToken,
        await getCerts(),
        config.clientId,
        [...GOOGLE_ISSUERS],
      );
      return ticket.getPayload();
    }
    const ticket = await client.verifyIdToken({ idToken, audience: config.clientId });
    return ticket.getPayload();
  }

  return {
    authorizationUrl({ state, nonce, codeChallenge }) {
      return client.generateAuthUrl({
        access_type: 'online',
        scope: [...GOOGLE_SCOPES],
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
        include_granted_scopes: false,
      });
    },

    /** Exchanges the code (with the PKCE verifier) and returns the verified token payload. */
    async exchangeCode({ code, codeVerifier }) {
      let tokens;
      try {
        ({ tokens } = await client.getToken({ code, codeVerifier }));
      } catch {
        throw new GoogleAuthError('EXCHANGE_FAILED', 'Code exchange failed');
      }
      if (!tokens?.id_token) throw new GoogleAuthError('EXCHANGE_FAILED', 'No ID token');
      try {
        return await verifyIdToken(tokens.id_token);
      } catch {
        throw new GoogleAuthError('INVALID_TOKEN', 'ID token verification failed');
      }
    },

    verifyIdToken,
  };
}
