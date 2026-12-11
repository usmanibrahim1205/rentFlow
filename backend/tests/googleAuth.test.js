import { createHash, generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createGoogleProvider, validateGoogleClaims } from '../src/modules/auth/google/provider.js';
import { GoogleAuthAttempt, GoogleSignupTicket } from '../src/modules/auth/google/google.models.js';
import { safeReturnTo } from '../src/modules/auth/google/google.service.js';
import { SecurityAuditEvent } from '../src/modules/accountSecurity/accountSecurity.models.js';
import { issueChallenge } from '../src/modules/accountSecurity/challenges.js';
import { User } from '../src/modules/users/user.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';

/**
 * Batch A — Google sign-in. Deterministic: Google is replaced by a provider double that
 * returns claims for known authorization codes and records the PKCE verifier it was
 * given. One block verifies a locally signed ID token through google-auth-library itself.
 * Nothing here contacts Google; live sign-in is NOT verified by these tests.
 */

const CLIENT_ID = 'rentflow-test.apps.googleusercontent.com';
const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: 'test-secret-not-real',
  // The suite makes many attempts from one "IP"; the limiter test lowers this.
  GOOGLE_AUTH_RATE_LIMIT_MAX: '1000',
};
const PASSWORD = 'correct horse battery';
let counter = 0;
const unique = (prefix) => `${prefix}.${Date.now()}.${++counter}`;

function fakeGoogle() {
  const codes = new Map();
  const seen = [];
  return {
    seen,
    /** Registers a code that will "return" an ID token with these claims (nonce added later). */
    issue(code, claims) {
      codes.set(code, claims);
    },
    authorizationUrl({ state, nonce, codeChallenge }) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        scope: 'openid email profile',
      }).toString();
      return url.toString();
    },
    async exchangeCode({ code, codeVerifier }) {
      seen.push({ code, codeVerifier });
      const claims = codes.get(code);
      if (!claims) throw new Error('invalid_grant');
      return typeof claims === 'function' ? claims() : claims;
    },
  };
}

const google = fakeGoogle();
const app = createApp(testEnv(GOOGLE_ENV), { googleProvider: google });
const disabledApp = createApp(testEnv());

async function csrf(agent) {
  return (await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
}
async function send(agent, method, path, body) {
  // Token first: the agent attaches its cookies when the request is created.
  const token = await csrf(agent);
  return agent[method](path).set('X-CSRF-Token', token).send(body);
}

/** Starts an attempt; returns the state/nonce/challenge Google would receive. */
async function start(agent, body = {}) {
  const res = await send(agent, 'post', '/api/v1/auth/google/start', { intent: 'login', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const url = new URL(res.body.url);
  return {
    state: url.searchParams.get('state'),
    nonce: url.searchParams.get('nonce'),
    challenge: url.searchParams.get('code_challenge'),
    url,
  };
}

function claimsFor(identity, nonce, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: identity.sub,
    email: identity.email,
    email_verified: true,
    name: identity.name ?? 'Google Person',
    iat: now,
    exp: now + 600,
    nonce,
    ...overrides,
  };
}

/** Full Google round trip for `identity`; returns the callback response. */
async function roundTrip(agent, identity, { body, overrides } = {}) {
  const attempt = await start(agent, body);
  const code = unique('code');
  google.issue(code, claimsFor(identity, attempt.nonce, overrides));
  const res = await agent.get('/api/v1/auth/google/callback').query({ code, state: attempt.state });
  return { res, attempt, code };
}

const location = (res) => new URL(res.headers.location);
const newIdentity = (domain = 'gmail.com') => ({
  sub: unique('sub').replace(/\./g, ''),
  email: `${unique('g')}@${domain}`.toLowerCase(),
  name: 'Ayesha Khan',
});

async function signUp(agent, identity, fullName = 'Ayesha Khan') {
  const { res } = await roundTrip(agent, identity);
  expect(location(res).pathname).toBe('/register/google');
  const created = await send(agent, 'post', '/api/v1/auth/google/signup', { fullName });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created;
}

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);
beforeEach(() => {
  google.seen.length = 0;
});

describe('configuration', () => {
  it('reports whether Google sign-in is available and refuses it when not configured', async () => {
    const off = request.agent(disabledApp);
    expect((await off.get('/api/v1/auth/providers').expect(200)).body).toEqual({
      google: { enabled: false },
    });
    const res = await send(off, 'post', '/api/v1/auth/google/start', { intent: 'login' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('GOOGLE_AUTH_DISABLED');
    const callback = await off.get('/api/v1/auth/google/callback').query({ code: 'x', state: 'y' });
    expect(callback.status).toBe(303);
    expect(location(callback).searchParams.get('google_error')).toBe('failed');

    const on = request.agent(app);
    expect((await on.get('/api/v1/auth/providers').expect(200)).body.google.enabled).toBe(true);
  });

  it('rate-limits sign-in attempts per IP', async () => {
    const limited = createApp(testEnv({ ...GOOGLE_ENV, GOOGLE_AUTH_RATE_LIMIT_MAX: '2' }), {
      googleProvider: google,
    });
    const agent = request.agent(limited);
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await send(agent, 'post', '/api/v1/auth/google/start', {})).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });

  it('requires a CSRF token to start', async () => {
    const res = await request(app).post('/api/v1/auth/google/start').send({ intent: 'login' });
    expect(res.status).toBe(403);
  });

  it('asks only for identity scopes, with PKCE S256, state and nonce', async () => {
    const real = createGoogleProvider({
      clientId: CLIENT_ID,
      clientSecret: 'secret',
      redirectUri: 'http://localhost:5000/api/v1/auth/google/callback',
    });
    const url = new URL(real.authorizationUrl({ state: 's', nonce: 'n', codeChallenge: 'c' }));
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('online');
    expect(url.searchParams.get('state')).toBe('s');
    expect(url.searchParams.get('nonce')).toBe('n');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:5000/api/v1/auth/google/callback',
    );
  });
});

describe('first-time registration and returning users', () => {
  it('collects the name, then creates a verified customer with the Google identity', async () => {
    const agent = request.agent(app);
    const identity = newIdentity();
    const { res, attempt } = await roundTrip(agent, identity);
    expect(res.status).toBe(303);
    expect(location(res).pathname).toBe('/register/google');
    // PKCE: the verifier sent to the token endpoint hashes to the challenge Google saw.
    const verifier = google.seen.at(-1).codeVerifier;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(attempt.challenge);
    // No account exists until the person completes registration.
    expect(await User.exists({ email: identity.email })).toBeNull();

    const pending = await agent.get('/api/v1/auth/google/signup').expect(200);
    expect(pending.body.signup).toMatchObject({
      email: identity.email,
      suggestedName: 'Ayesha Khan',
      emailVerified: true,
    });

    const created = await send(agent, 'post', '/api/v1/auth/google/signup', {
      fullName: 'Ayesha K.',
    });
    expect(created.status).toBe(201);
    expect(created.body.user).toMatchObject({ email: identity.email, role: 'customer' });
    expect(created.body.user.google).toBeUndefined(); // never serialised
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.user.fullName).toBe('Ayesha K.');

    const stored = await User.findOne({ email: identity.email }).select('+passwordHash');
    expect(stored.google.sub).toBe(identity.sub);
    expect(stored.passwordHash).toBeUndefined();
    expect(stored.emailVerifiedAt).toBeInstanceOf(Date);
    // The pending registration cannot be used twice.
    const again = await send(agent, 'post', '/api/v1/auth/google/signup', { fullName: 'Other' });
    expect(again.status).toBe(410);
  });

  it('refuses a role or other fields smuggled into the registration form', async () => {
    const agent = request.agent(app);
    await roundTrip(agent, newIdentity());
    const res = await send(agent, 'post', '/api/v1/auth/google/signup', {
      fullName: 'Mallory',
      role: 'vendor',
    });
    expect(res.status).toBe(422);
  });

  it('does not trust Google for a non-Gmail, non-Workspace address: sends a verification', async () => {
    const agent = request.agent(app);
    const identity = newIdentity('example.test');
    const created = await signUp(agent, identity);
    expect(created.body.user.emailVerifiedAt).toBeNull();
    expect(created.body.verification).not.toBeNull();
  });

  it('signs a returning Google user in and returns them to a safe path', async () => {
    const identity = newIdentity();
    await signUp(request.agent(app), identity);
    const agent = request.agent(app);
    const { res } = await roundTrip(agent, identity, { body: { returnTo: '/packages/kit?q=1' } });
    expect(location(res).pathname + location(res).search).toBe('/packages/kit?q=1');
    expect(location(res).origin).toBe('http://localhost:5173');
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.user.email).toBe(identity.email);
  });

  it('never redirects outside the web app (open redirect)', async () => {
    const identity = newIdentity();
    await signUp(request.agent(app), identity);
    for (const returnTo of [
      'https://evil.test/',
      '//evil.test/x',
      '/\\evil.test',
      'javascript:alert(1)',
      '/api/v1/auth/me',
      '/login',
    ]) {
      const { res } = await roundTrip(request.agent(app), identity, { body: { returnTo } });
      const target = location(res);
      expect(target.origin, returnTo).toBe('http://localhost:5173');
      expect(target.pathname, returnTo).toBe('/account');
    }
    expect(safeReturnTo('/equipment/drill')).toBe('/equipment/drill');
    expect(safeReturnTo('/%2F%2Fevil')).toBe('/%2F%2Fevil'); // still a same-site path
  });

  it('two simultaneous completions create one account', async () => {
    const agent = request.agent(app);
    const identity = newIdentity();
    await roundTrip(agent, identity);
    const token = await csrf(agent);
    const results = await Promise.all(
      [1, 2].map(() =>
        agent
          .post('/api/v1/auth/google/signup')
          .set('X-CSRF-Token', token)
          .send({ fullName: 'Race Runner' }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await User.countDocuments({ email: identity.email })).toBe(1);
  });
});

describe('account protection', () => {
  it('does not link or sign in an existing account just because the email matches', async () => {
    const identity = newIdentity();
    await createUser(
      { email: identity.email, fullName: 'Existing', password: PASSWORD },
      'customer',
    );
    const agent = request.agent(app);
    const { res } = await roundTrip(agent, identity);
    expect(location(res).pathname).toBe('/login');
    expect(location(res).searchParams.get('google_error')).toBe('account_exists');
    await agent.get('/api/v1/auth/me').expect(401);
    const stored = await User.findOne({ email: identity.email });
    expect(stored.google).toBeUndefined();
  });

  it('a Google-only account cannot sign in with a password', async () => {
    const identity = newIdentity();
    await signUp(request.agent(app), identity);
    const res = await send(request.agent(app), 'post', '/api/v1/auth/login', {
      email: identity.email,
      password: 'anything at all',
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('keeps disabled accounts out', async () => {
    const identity = newIdentity();
    await signUp(request.agent(app), identity);
    await User.updateOne({ email: identity.email }, { $set: { status: 'disabled' } });
    const agent = request.agent(app);
    const { res } = await roundTrip(agent, identity);
    expect(location(res).searchParams.get('google_error')).toBe('unavailable');
    await agent.get('/api/v1/auth/me').expect(401);
  });

  it('rejects bad tokens: wrong nonce, audience, issuer, expired, unverified email', async () => {
    const cases = [
      [{ nonce: 'not-the-nonce' }, 'failed'],
      [{ aud: 'someone-else.apps.googleusercontent.com' }, 'failed'],
      [{ iss: 'https://evil.test' }, 'failed'],
      [{ exp: Math.floor(Date.now() / 1000) - 3600 }, 'failed'],
      [{ email_verified: false }, 'email_unverified'],
    ];
    for (const [overrides, expected] of cases) {
      const agent = request.agent(app);
      const { res } = await roundTrip(agent, newIdentity(), { overrides });
      expect(location(res).searchParams.get('google_error'), JSON.stringify(overrides)).toBe(
        expected,
      );
      await agent.get('/api/v1/auth/me').expect(401);
    }
    expect(await GoogleSignupTicket.countDocuments({ email: /never/ })).toBe(0);
  });

  it('handles cancellation, a missing cookie, a wrong state and replayed callbacks', async () => {
    // Denied on Google's consent screen.
    const denied = request.agent(app);
    const attempt = await start(denied);
    const res = await denied
      .get('/api/v1/auth/google/callback')
      .query({ error: 'access_denied', state: attempt.state });
    expect(location(res).searchParams.get('google_error')).toBe('cancelled');

    // Callback in a browser that never started the attempt (login CSRF / stolen URL).
    const owner = request.agent(app);
    const ownAttempt = await start(owner);
    const code = unique('code');
    google.issue(code, claimsFor(newIdentity(), ownAttempt.nonce));
    const stranger = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ code, state: ownAttempt.state });
    expect(location(stranger).searchParams.get('google_error')).toBe('expired');

    // Wrong state in the right browser: the attempt is not consumed by a bad state…
    const wrongState = await owner
      .get('/api/v1/auth/google/callback')
      .query({ code, state: 'x'.repeat(43) });
    expect(location(wrongState).searchParams.get('google_error')).toBe('expired');

    // …and the genuine callback works once, never twice.
    const fresh = request.agent(app);
    const { res: first, attempt: used, code: usedCode } = await roundTrip(fresh, newIdentity());
    expect(location(first).pathname).toBe('/register/google');
    const replay = await fresh
      .get('/api/v1/auth/google/callback')
      .query({ code: usedCode, state: used.state });
    expect(location(replay).searchParams.get('google_error')).toBe('expired');
    expect(await GoogleAuthAttempt.countDocuments({ state: used.state })).toBe(0);
  });

  it('expired attempts are refused', async () => {
    const agent = request.agent(app);
    const attempt = await start(agent);
    await GoogleAuthAttempt.updateOne(
      { state: attempt.state },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const code = unique('code');
    google.issue(code, claimsFor(newIdentity(), attempt.nonce));
    const res = await agent
      .get('/api/v1/auth/google/callback')
      .query({ code, state: attempt.state });
    expect(location(res).searchParams.get('google_error')).toBe('expired');
  });
});

describe('linking and unlinking', () => {
  async function passwordCustomer() {
    const agent = request.agent(app);
    const email = `${unique('c')}@example.test`;
    const res = await send(agent, 'post', '/api/v1/auth/register', {
      fullName: 'Password Customer',
      email,
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    return { agent, email };
  }

  it('links Google to the signed-in account after a password check', async () => {
    const { agent, email } = await passwordCustomer();
    const wrong = await send(agent, 'post', '/api/v1/auth/google/start', {
      intent: 'link',
      currentPassword: 'wrong password',
    });
    expect(wrong.status).toBe(422);

    const identity = newIdentity();
    const { res } = await roundTrip(agent, identity, {
      body: { intent: 'link', currentPassword: PASSWORD },
    });
    expect(location(res).pathname + location(res).search).toBe('/account?google=linked');
    const methods = await agent.get('/api/v1/auth/methods').expect(200);
    expect(methods.body.methods).toMatchObject({
      password: true,
      google: { linked: true, email: identity.email },
    });

    // The linked Google identity now signs into this account.
    const other = request.agent(app);
    await roundTrip(other, identity);
    expect((await other.get('/api/v1/auth/me').expect(200)).body.user.email).toBe(email);
  });

  it('requires a session to link, and the same session at the callback', async () => {
    const anonymous = await send(request.agent(app), 'post', '/api/v1/auth/google/start', {
      intent: 'link',
      currentPassword: PASSWORD,
    });
    expect(anonymous.status).toBe(401);

    const { agent } = await passwordCustomer();
    const attempt = await start(agent, { intent: 'link', currentPassword: PASSWORD });
    await send(agent, 'post', '/api/v1/auth/logout');
    const code = unique('code');
    google.issue(code, claimsFor(newIdentity(), attempt.nonce));
    const res = await agent
      .get('/api/v1/auth/google/callback')
      .query({ code, state: attempt.state });
    expect(location(res).pathname).toBe('/account');
    expect(location(res).searchParams.get('google_error')).toBe('session_changed');
  });

  it('refuses a Google identity that already belongs to another account', async () => {
    const identity = newIdentity();
    await signUp(request.agent(app), identity);
    const { agent, email } = await passwordCustomer();
    const { res } = await roundTrip(agent, identity, {
      body: { intent: 'link', currentPassword: PASSWORD },
    });
    expect(location(res).searchParams.get('google_error')).toBe('already_linked');
    expect((await User.findOne({ email })).google).toBeUndefined();
    expect(await User.countDocuments({ 'google.sub': identity.sub })).toBe(1);
  });

  it('only customers may link; vendors are never signed in through Google', async () => {
    const email = `${unique('v')}@example.test`;
    await createUser({ email, fullName: 'Vendor Person', password: PASSWORD }, 'vendor');
    const agent = request.agent(app);
    await send(agent, 'post', '/api/v1/auth/login', {
      email,
      password: PASSWORD,
      portal: 'vendor',
    });
    const res = await send(agent, 'post', '/api/v1/auth/google/start', {
      intent: 'link',
      currentPassword: PASSWORD,
    });
    expect(res.status).toBe(403);
    // Even if a vendor somehow had a Google link, Google sign-in would refuse it.
    const identity = newIdentity();
    await User.updateOne(
      { email },
      { $set: { google: { sub: identity.sub, email: identity.email, linkedAt: new Date() } } },
    );
    const { res: signIn } = await roundTrip(request.agent(app), identity);
    expect(location(signIn).searchParams.get('google_error')).toBe('unavailable');
  });

  it('unlinks only while another sign-in method remains', async () => {
    const googleOnly = request.agent(app);
    await signUp(googleOnly, newIdentity());
    const blocked = await send(googleOnly, 'delete', '/api/v1/auth/google');
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('LAST_SIGN_IN_METHOD');

    const { agent } = await passwordCustomer();
    await roundTrip(agent, newIdentity(), { body: { intent: 'link', currentPassword: PASSWORD } });
    const ok = await send(agent, 'delete', '/api/v1/auth/google');
    expect(ok.status).toBe(200);
    expect(ok.body.methods.google).toEqual({ linked: false });
    const again = await send(agent, 'delete', '/api/v1/auth/google');
    expect(again.body.error.code).toBe('GOOGLE_NOT_LINKED');
  });
});

describe('regression verification (Batch A close-out)', () => {
  async function passwordCustomer() {
    const agent = request.agent(app);
    const email = `${unique('c')}@example.test`;
    const res = await send(agent, 'post', '/api/v1/auth/register', {
      fullName: 'Password Customer',
      email,
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    return { agent, email };
  }

  async function resetPassword(email) {
    const user = await User.findOne({ email });
    const issued = await issueChallenge({
      env: testEnv(GOOGLE_ENV),
      user,
      purpose: 'password_reset',
      target: user.email,
    });
    const res = await send(request.agent(app), 'post', '/api/v1/auth/password/reset', {
      token: issued.secretForTests,
      password: 'the real owner 2027',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  it('a Google session is an ordinary customer session: vendor endpoints refuse it', async () => {
    const agent = request.agent(app);
    await signUp(agent, newIdentity());
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user.role).toBe('customer');
    expect((await agent.get('/api/v1/vendor/reservations')).status).toBe(403);
    expect((await agent.get('/api/v1/customer/reservations')).status).toBe(200);
    // State changes still need CSRF.
    expect((await agent.delete('/api/v1/auth/google')).status).toBe(403);
  });

  it('a suspended account cannot link, and its Google sign-in is refused', async () => {
    const { agent, email } = await passwordCustomer();
    const identity = newIdentity();
    await roundTrip(agent, identity, { body: { intent: 'link', currentPassword: PASSWORD } });
    await User.updateOne({ email }, { $set: { status: 'disabled' } });
    // The existing session no longer authenticates…
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    // …and Google cannot open a new one.
    const other = request.agent(app);
    const { res } = await roundTrip(other, identity);
    expect(location(res).searchParams.get('google_error')).toBe('unavailable');
    expect((await other.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('linking Google never verifies a different RentFlow email address', async () => {
    const { agent, email } = await passwordCustomer();
    await roundTrip(agent, newIdentity(), { body: { intent: 'link', currentPassword: PASSWORD } });
    expect((await User.findOne({ email })).emailVerifiedAt).toBeNull();
  });

  it('pre-hijacking: a reset on an unverified account removes a squatter’s Google link', async () => {
    // Squatter registers the victim's address with a password, then links their own Google.
    const { agent, email } = await passwordCustomer();
    const squatter = newIdentity();
    await roundTrip(agent, squatter, { body: { intent: 'link', currentPassword: PASSWORD } });
    expect((await User.findOne({ email })).google.sub).toBe(squatter.sub);

    // The mailbox owner resets the password: that proves the address is theirs.
    await resetPassword(email);
    const stored = await User.findOne({ email });
    expect(stored.google).toBeUndefined();
    expect(stored.emailVerifiedAt).toBeInstanceOf(Date);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401); // sessions revoked
    expect(
      await SecurityAuditEvent.exists({
        user: stored._id,
        action: 'google_unlinked',
        reason: 'password_reset_unverified_email',
      }),
    ).toBeTruthy();

    // The squatter's Google account no longer signs in to it: it is an unknown identity
    // again (sent to sign-up for its own address), with no session for the victim.
    const squatterAgent = request.agent(app);
    const { res } = await roundTrip(squatterAgent, squatter);
    expect(location(res).pathname).toBe('/register/google');
    expect((await squatterAgent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('a Google-only sign-up with an untrusted address is cleaned up the same way', async () => {
    const squatter = newIdentity('example.test'); // not Gmail / Workspace: not trusted
    await signUp(request.agent(app), squatter);
    await resetPassword(squatter.email);
    const stored = await User.findOne({ email: squatter.email }).select('+passwordHash');
    expect(stored.google).toBeUndefined();
    expect(typeof stored.passwordHash).toBe('string');
  });

  it('a verified account keeps its Google link through a password reset', async () => {
    const identity = newIdentity(); // Gmail: verified at sign-up
    await signUp(request.agent(app), identity);
    await resetPassword(identity.email);
    expect((await User.findOne({ email: identity.email })).google.sub).toBe(identity.sub);
  });

  it('audits linking and unlinking without tokens or codes', async () => {
    const { agent, email } = await passwordCustomer();
    const { code } = await roundTrip(agent, newIdentity(), {
      body: { intent: 'link', currentPassword: PASSWORD },
    });
    await send(agent, 'delete', '/api/v1/auth/google');
    const user = await User.findOne({ email });
    const events = await SecurityAuditEvent.find({ user: user._id }).lean();
    const actions = events.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['google_linked', 'google_unlinked']));
    expect(JSON.stringify(events)).not.toContain(code);
  });
});

describe('ID token verification through google-auth-library (locally signed)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const provider = createGoogleProvider(
    { clientId: CLIENT_ID, clientSecret: 'secret', redirectUri: 'http://localhost/cb' },
    { getCerts: async () => ({ k1: pem }) },
  );
  const sign = (claims) => jwt.sign(claims, privateKey, { algorithm: 'RS256', keyid: 'k1' });

  it('accepts a correctly signed token and the claim checks pass', async () => {
    const payload = await provider.verifyIdToken(
      sign(claimsFor({ sub: '1234567890', email: 'a@gmail.com' }, 'nonce-1')),
    );
    const identity = validateGoogleClaims(payload, { clientId: CLIENT_ID, nonce: 'nonce-1' });
    expect(identity).toMatchObject({ sub: '1234567890', email: 'a@gmail.com', emailTrusted: true });
  });

  it('rejects a wrong audience, a bad signature and an expired token', async () => {
    const base = claimsFor({ sub: '1', email: 'a@gmail.com' }, 'n');
    await expect(
      provider.verifyIdToken(sign({ ...base, aud: 'other.apps.googleusercontent.com' })),
    ).rejects.toThrow();
    const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await expect(
      provider.verifyIdToken(jwt.sign(base, otherKey, { algorithm: 'RS256', keyid: 'k1' })),
    ).rejects.toThrow();
    const past = Math.floor(Date.now() / 1000) - 7200;
    await expect(
      provider.verifyIdToken(sign({ ...base, iat: past, exp: past + 600 })),
    ).rejects.toThrow();
  });
});
