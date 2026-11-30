import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Session } from '../src/modules/auth/session.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';

const app = createApp(testEnv());

const PASSWORD = 'correct horse battery';
let counter = 0;
const uniqueEmail = (prefix = 'customer') => `${prefix}.${Date.now()}.${++counter}@example.test`;

// ---- helpers -------------------------------------------------------------

async function csrfToken(agent) {
  const res = await agent.get('/api/v1/auth/csrf').expect(200);
  return res.body.csrfToken;
}

/** Sends a state-changing request with a valid CSRF token, like the frontend does. */
async function send(agent, method, path, body) {
  const token = await csrfToken(agent);
  return agent[method](path).set('X-CSRF-Token', token).send(body);
}

async function expectStatus(pending, status) {
  const res = await pending;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res;
}

function register(agent, overrides = {}) {
  return send(agent, 'post', '/api/v1/auth/register', {
    fullName: 'Test Customer',
    email: uniqueEmail(),
    password: PASSWORD,
    ...overrides,
  });
}

function login(agent, email, password = PASSWORD, portal) {
  return send(agent, 'post', '/api/v1/auth/login', { email, password, portal });
}

async function signedInCustomer() {
  const agent = request.agent(app);
  const email = uniqueEmail();
  await expectStatus(register(agent, { email }), 201);
  return { agent, email };
}

async function signedInVendor() {
  const email = uniqueEmail('vendor');
  await createUser({ email, fullName: 'Test Vendor', password: PASSWORD }, 'vendor');
  const agent = request.agent(app);
  await expectStatus(login(agent, email, PASSWORD, 'vendor'), 200);
  return { agent, email };
}

function getSetCookie(res, name) {
  return (res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
}

function sessionTokenFrom(res) {
  return getSetCookie(res, 'rf_session')?.split(';')[0].split('=')[1];
}

// ---- lifecycle -----------------------------------------------------------

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);

// ---- tests ---------------------------------------------------------------

describe('POST /api/v1/auth/register', () => {
  it('creates a customer, signs them in and never returns the password hash', async () => {
    const agent = request.agent(app);
    const res = await register(agent, {
      email: '  New.Person@Example.TEST ',
      fullName: 'Ada  Lovelace ',
    });

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      email: 'new.person@example.test',
      fullName: 'Ada Lovelace',
      role: 'customer',
      status: 'active',
    });
    expect(res.body.user.id).toMatch(/^[a-f0-9]{24}$/);
    expect(res.body.user.createdAt).toBeDefined();
    expect(res.body.user.updatedAt).toBeDefined();
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);
    expect(getSetCookie(res, 'rf_session')).toBeDefined();

    // The new session works straight away.
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.user.email).toBe('new.person@example.test');
  });

  it('stores an Argon2id hash, not the password', async () => {
    const email = uniqueEmail();
    await expectStatus(register(request.agent(app), { email }), 201);

    const stored = await User.findOne({ email }).select('+passwordHash').lean();
    expect(stored.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(stored.passwordHash).not.toContain(PASSWORD);
    expect(await argon2.verify(stored.passwordHash, PASSWORD)).toBe(true);
    expect(await argon2.verify(stored.passwordHash, 'wrong password')).toBe(false);
  });

  it('rejects a duplicate email regardless of case', async () => {
    const email = uniqueEmail();
    await expectStatus(register(request.agent(app), { email }), 201);

    const res = await register(request.agent(app), { email: email.toUpperCase() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_IN_USE');
    expect(await User.countDocuments({ email })).toBe(1);
  });

  it('never lets the client choose a role', async () => {
    const email = uniqueEmail();
    const res = await register(request.agent(app), { email, role: 'vendor' });

    expect(res.status).toBe(422);
    expect(res.body.error.details[0].message).toMatch(/role/);
    expect(await User.exists({ email })).toBeNull();
  });

  it('validates input', async () => {
    const res = await send(request.agent(app), 'post', '/api/v1/auth/register', {
      fullName: 'A',
      email: 'not-an-email',
      password: 'short',
    });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d) => d.path).sort()).toEqual([
      'email',
      'fullName',
      'password',
    ]);
  });

  it('rejects markup and control characters in names', async () => {
    const res = await register(request.agent(app), { fullName: '<script>alert(1)</script>' });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].path).toBe('fullName');
  });

  it('rejects malformed JSON', async () => {
    const agent = request.agent(app);
    const token = await csrfToken(agent);
    const res = await agent
      .post('/api/v1/auth/register')
      .set('X-CSRF-Token', token)
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(res.status).toBe(400);
  });
});

describe('POST /api/v1/auth/login', () => {
  let email;
  beforeAll(async () => {
    email = uniqueEmail();
    await expectStatus(register(request.agent(app), { email }), 201);
  });

  it('signs in with correct credentials', async () => {
    const agent = request.agent(app);
    const res = await login(agent, email.toUpperCase());

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
    expect(getSetCookie(res, 'rf_session')).toBeDefined();
    await agent.get('/api/v1/auth/me').expect(200);
  });

  it('gives the same generic error for a wrong password and an unknown email', async () => {
    const wrongPassword = await login(request.agent(app), email, 'not the password');
    const unknownEmail = await login(request.agent(app), uniqueEmail('nobody'));

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.error).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: 'Incorrect email or password',
    });
    expect(unknownEmail.body.error).toEqual(wrongPassword.body.error);
    expect(getSetCookie(wrongPassword, 'rf_session')).toBeUndefined();
  });

  it('only admits accounts whose role matches the sign-in portal', async () => {
    // Customer through the vendor form: generic failure.
    const customerAsVendor = await login(request.agent(app), email, PASSWORD, 'vendor');
    expect(customerAsVendor.status).toBe(401);
    expect(customerAsVendor.body.error.code).toBe('INVALID_CREDENTIALS');

    // Vendor through the customer form: generic failure; through the vendor form: success.
    const vendorEmail = uniqueEmail('vendor');
    await createUser({ email: vendorEmail, fullName: 'Vendor', password: PASSWORD }, 'vendor');
    expect((await login(request.agent(app), vendorEmail)).status).toBe(401);
    expect((await login(request.agent(app), vendorEmail, PASSWORD, 'vendor')).status).toBe(200);
  });

  it('refuses disabled accounts with the generic error', async () => {
    const disabledEmail = uniqueEmail();
    await expectStatus(register(request.agent(app), { email: disabledEmail }), 201);
    await User.updateOne({ email: disabledEmail }, { status: 'disabled' });

    const res = await login(request.agent(app), disabledEmail);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('validates input', async () => {
    const res = await send(request.agent(app), 'post', '/api/v1/auth/login', {
      email: 'bad',
      password: '',
      portal: 'admin',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details.map((d) => d.path).sort()).toEqual([
      'email',
      'password',
      'portal',
    ]);
  });

  it('replaces any session the browser already had (no session fixation)', async () => {
    const agent = request.agent(app);
    const first = sessionTokenFrom(await login(agent, email));
    const second = sessionTokenFrom(await login(agent, email));

    expect(first).not.toBe(second);
    const replay = await request(app).get('/api/v1/auth/me').set('Cookie', `rf_session=${first}`);
    expect(replay.status).toBe(401);
  });
});

describe('session cookie', () => {
  it('is HttpOnly, SameSite=Lax, path-wide and expires with the session (development)', async () => {
    const res = await register(request.agent(app));
    const cookie = getSetCookie(res, 'rf_session');

    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=604800/); // 7 days
    expect(cookie).not.toMatch(/Secure/i); // local dev runs over http
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('is Secure with the __Host- prefix in production', async () => {
    const prodApp = createApp(
      testEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'prod-like-jwt-secret-0123456789abcdef012345678',
        CSRF_SECRET: 'prod-like-csrf-secret-0123456789abcdef01234567',
        // Phase 10D: production refuses http/localhost origins (CFG-10A-02).
        CLIENT_ORIGINS: 'https://rentals.rentflow-shop.app',
        APP_BASE_URL: 'https://rentals.rentflow-shop.app',
      }),
    );
    const email = uniqueEmail();
    await createUser({ email, fullName: 'Prod Customer', password: PASSWORD }, 'customer');

    // Drive the request manually: supertest's agent would not resend Secure cookies over http.
    const csrfRes = await request(prodApp).get('/api/v1/auth/csrf');
    const csrfCookie = getSetCookie(csrfRes, '__Host-rf_csrf');
    expect(csrfCookie).toMatch(/Secure/);

    const res = await request(prodApp)
      .post('/api/v1/auth/login')
      .set('Cookie', csrfCookie.split(';')[0])
      .set('X-CSRF-Token', csrfRes.body.csrfToken)
      .send({ email, password: PASSWORD });

    expect(res.status).toBe(200);
    const cookie = getSetCookie(res, '__Host-rf_session');
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('contains a signed, expiring JWT that references a server-side session', async () => {
    const res = await register(request.agent(app));
    const token = sessionTokenFrom(res);
    const { header, payload } = jwt.decode(token, { complete: true });

    expect(header.alg).toBe('HS256');
    expect(payload).toMatchObject({
      sub: res.body.user.id,
      iss: 'rentflow-api',
      aud: 'rentflow-web',
    });
    expect(payload.exp - payload.iat).toBe(7 * 24 * 60 * 60);
    // No role or personal data inside the token.
    expect(payload.role).toBeUndefined();
    expect(payload.email).toBeUndefined();
    expect(await Session.exists({ _id: payload.sid, user: res.body.user.id })).toBeTruthy();
  });
});

describe('session restoration (GET /api/v1/auth/me)', () => {
  it('restores the user from the cookie alone, as after a page refresh', async () => {
    const res = await register(request.agent(app));
    const token = sessionTokenFrom(res);

    const restored = await request(app).get('/api/v1/auth/me').set('Cookie', `rf_session=${token}`);

    expect(restored.status).toBe(200);
    expect(restored.body.user).toEqual(res.body.user);
    expect(new Date(restored.body.session.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('rejects requests without a session', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects tampered, foreign-signed and unsigned tokens and clears the cookie', async () => {
    const res = await register(request.agent(app));
    const token = sessionTokenFrom(res);
    const { payload } = jwt.decode(token, { complete: true });

    const tampered = token.slice(0, -4) + (token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    const foreign = jwt.sign({ sid: payload.sid }, 'some-other-secret-that-is-long-enough!!', {
      subject: payload.sub,
      issuer: 'rentflow-api',
      audience: 'rentflow-web',
      expiresIn: 60,
    });
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...payload })}.`;

    for (const bad of [tampered, foreign, unsigned, 'garbage']) {
      const attempt = await request(app).get('/api/v1/auth/me').set('Cookie', `rf_session=${bad}`);
      expect(attempt.status).toBe(401);
      expect(getSetCookie(attempt, 'rf_session')).toMatch(/Expires=Thu, 01 Jan 1970/);
    }
  });

  it('rejects a valid JWT whose server-side session has expired', async () => {
    const res = await register(request.agent(app));
    const { payload } = jwt.decode(sessionTokenFrom(res), { complete: true });
    await Session.updateOne({ _id: payload.sid }, { expiresAt: new Date(Date.now() - 1000) });

    const attempt = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', `rf_session=${sessionTokenFrom(res)}`);
    expect(attempt.status).toBe(401);
  });

  it('ends the session of a user who has been disabled', async () => {
    const { agent, email } = await signedInCustomer();
    await User.updateOne({ email }, { status: 'disabled' });
    await agent.get('/api/v1/auth/me').expect(401);
  });
});

describe('POST /api/v1/auth/logout', () => {
  it('clears the cookie and revokes the session on the server', async () => {
    const agent = request.agent(app);
    const registered = await register(agent);
    const token = sessionTokenFrom(registered);
    const { payload } = jwt.decode(token, { complete: true });

    const res = await send(agent, 'post', '/api/v1/auth/logout');
    expect(res.status).toBe(204);
    expect(getSetCookie(res, 'rf_session')).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(await Session.exists({ _id: payload.sid })).toBeNull();

    // The same agent is now signed out...
    await agent.get('/api/v1/auth/me').expect(401);
    // ...and a copy of the old, still unexpired JWT is useless.
    const replay = await request(app).get('/api/v1/auth/me').set('Cookie', `rf_session=${token}`);
    expect(replay.status).toBe(401);
  });

  it('only ends the current session, not the user’s other devices', async () => {
    const { agent, email } = await signedInCustomer();
    const otherDevice = request.agent(app);
    await expectStatus(login(otherDevice, email), 200);

    await expectStatus(send(agent, 'post', '/api/v1/auth/logout'), 204);
    await otherDevice.get('/api/v1/auth/me').expect(200);
  });

  it('succeeds when already signed out', async () => {
    await expectStatus(send(request.agent(app), 'post', '/api/v1/auth/logout'), 204);
  });
});

describe('role-based access', () => {
  let customer;
  let vendor;
  beforeAll(async () => {
    customer = await signedInCustomer();
    vendor = await signedInVendor();
  });

  it('requires authentication for portal APIs', async () => {
    for (const path of ['/api/v1/customer/access', '/api/v1/vendor/access', '/api/v1/users/me']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }
  });

  it('lets customers into the customer API but not the vendor API', async () => {
    const own = await customer.agent.get('/api/v1/customer/access');
    expect(own.status).toBe(200);
    expect(own.body.portal).toBe('customer');

    const vendorArea = await customer.agent.get('/api/v1/vendor/access');
    expect(vendorArea.status).toBe(403);
    expect(vendorArea.body.error.code).toBe('FORBIDDEN');
  });

  it('lets vendors into the vendor API but not customer-private APIs', async () => {
    const own = await vendor.agent.get('/api/v1/vendor/access');
    expect(own.status).toBe(200);
    expect(own.body.portal).toBe('vendor');

    const customerArea = await vendor.agent.get('/api/v1/customer/access');
    expect(customerArea.status).toBe(403);
  });

  it('ignores role claims sent by the client', async () => {
    const res = await customer.agent
      .get('/api/v1/vendor/access?role=vendor')
      .set('X-Role', 'vendor')
      .set('X-User-Role', 'vendor');
    expect(res.status).toBe(403);
  });

  it('reads the role from the database on every request', async () => {
    const { agent, email } = await signedInCustomer();
    await agent.get('/api/v1/vendor/access').expect(403);

    await User.updateOne({ email }, { role: 'vendor' });
    await agent.get('/api/v1/vendor/access').expect(200);
    await agent.get('/api/v1/customer/access').expect(403);
  });
});

describe('profile (GET/PATCH /api/v1/users/me)', () => {
  let session;
  beforeEach(async () => {
    session = await signedInCustomer();
  });

  it('returns the signed-in user’s profile', async () => {
    const res = await session.agent.get('/api/v1/users/me');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: session.email, role: 'customer' });
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('updates the full name', async () => {
    const before = (await session.agent.get('/api/v1/users/me')).body.user;
    const res = await send(session.agent, 'patch', '/api/v1/users/me', {
      fullName: '  Grace   Hopper ',
    });

    expect(res.status).toBe(200);
    expect(res.body.user.fullName).toBe('Grace Hopper');
    expect(new Date(res.body.user.updatedAt) >= new Date(before.updatedAt)).toBe(true);
    expect((await User.findOne({ email: session.email })).fullName).toBe('Grace Hopper');
  });

  it('does not allow changing email, role or status', async () => {
    for (const field of [{ email: 'x@example.test' }, { role: 'vendor' }, { status: 'active' }]) {
      const res = await send(session.agent, 'patch', '/api/v1/users/me', {
        fullName: 'Still Customer',
        ...field,
      });
      expect(res.status).toBe(422);
    }
    const user = await User.findOne({ email: session.email });
    expect(user.role).toBe('customer');
  });

  it('validates the new name', async () => {
    const res = await send(session.agent, 'patch', '/api/v1/users/me', { fullName: ' ' });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].path).toBe('fullName');
  });
});

describe('CSRF protection', () => {
  it('issues a token without requiring a session', async () => {
    const res = await request(app).get('/api/v1/auth/csrf');
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toMatch(/^[\w-]{43}$/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(getSetCookie(res, 'rf_csrf')).toMatch(/HttpOnly/);
  });

  it('rejects state-changing requests without a token', async () => {
    const { agent } = await signedInCustomer();

    for (const [method, path, body] of [
      ['post', '/api/v1/auth/login', { email: 'a@b.test', password: 'x' }],
      ['post', '/api/v1/auth/register', {}],
      ['post', '/api/v1/auth/logout'],
      ['patch', '/api/v1/users/me', { fullName: 'Changed By Attacker' }],
    ]) {
      const res = await agent[method](path).send(body);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('CSRF_INVALID');
    }
    // The session survived the forged logout.
    await agent.get('/api/v1/auth/me').expect(200);
  });

  it('rejects a wrong token and a token belonging to another browser', async () => {
    const { agent } = await signedInCustomer();
    const otherBrowserToken = await csrfToken(request.agent(app));

    const wrong = await agent
      .patch('/api/v1/users/me')
      .set('X-CSRF-Token', 'x'.repeat(43))
      .send({ fullName: 'Nope' });
    const foreign = await agent
      .patch('/api/v1/users/me')
      .set('X-CSRF-Token', otherBrowserToken)
      .send({ fullName: 'Nope' });

    expect(wrong.status).toBe(403);
    expect(foreign.status).toBe(403);
  });

  it('rotates the token on sign-in', async () => {
    const agent = request.agent(app);
    const before = await csrfToken(agent);
    const email = uniqueEmail();
    await agent
      .post('/api/v1/auth/register')
      .set('X-CSRF-Token', before)
      .send({ fullName: 'Rotating Customer', email, password: PASSWORD })
      .expect(201);

    const stale = await agent
      .patch('/api/v1/users/me')
      .set('X-CSRF-Token', before)
      .send({ fullName: 'Stale Token' });
    expect(stale.status).toBe(403);

    const after = await csrfToken(agent);
    expect(after).not.toBe(before);
    await agent
      .patch('/api/v1/users/me')
      .set('X-CSRF-Token', after)
      .send({ fullName: 'Fresh Token' })
      .expect(200);
  });

  it('does not require a token for safe requests', async () => {
    const { agent } = await signedInCustomer();
    await agent.get('/api/v1/users/me').expect(200);
  });
});

describe('rate limiting', () => {
  it('limits failed sign-in attempts per client', async () => {
    const limitedApp = createApp(testEnv({ LOGIN_RATE_LIMIT_MAX: '3' }));
    const agent = request.agent(limitedApp);
    const attempt = async () => {
      const token = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
      return agent
        .post('/api/v1/auth/login')
        .set('X-CSRF-Token', token)
        .send({ email: 'victim@example.test', password: 'guess' });
    };

    for (let i = 0; i < 3; i += 1) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('limits registrations per client', async () => {
    const limitedApp = createApp(testEnv({ REGISTER_RATE_LIMIT_MAX: '2' }));
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      const agent = request.agent(limitedApp);
      const token = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
      const res = await agent
        .post('/api/v1/auth/register')
        .set('X-CSRF-Token', token)
        .send({ fullName: 'Bulk Signup', email: uniqueEmail('bulk'), password: PASSWORD });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([201, 201, 429]);
  });
});
