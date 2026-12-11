import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AccountChallenge,
  SecurityAuditEvent,
} from '../src/modules/accountSecurity/accountSecurity.models.js';
import {
  issueChallenge,
  sweepSecurityPayloads,
} from '../src/modules/accountSecurity/challenges.js';
import { openPayload } from '../src/modules/accountSecurity/secrets.js';
import { CapturedMessage, NotificationJob } from '../src/modules/automation/automation.models.js';
import { updateDeliveryControl } from '../src/modules/automation/control.js';
import { signIntegrationRequestV2 } from '../src/modules/automation/integrationAuth.js';
import { deliverJobs, retryJob } from '../src/modules/automation/worker.js';
import { Session } from '../src/modules/auth/session.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { op } from '../src/utils/query.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, expectStatus } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN, useDeliveryOwner } from './automationHelpers.js';

/**
 * Milestone A — e-mail ownership verification, e-mail change and password recovery.
 * Delivery is exercised with the capture provider (Express) and through the n8n
 * integration endpoints (claim → checkpoint → result); nothing leaves the machine.
 */

const PASSWORD = 'account security password';
const NEW_PASSWORD = 'a brand new password 42';
let ctx;
let n = 0;
const email = (p = 'sec') => `${p}.${Date.now()}.${++n}@example.test`;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp({ N8N_AUTH_FAILURE_LIMIT: '1000' });
  await updateDeliveryControl({ quietHours: { enabled: false } }, { env: ctx.env });
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

// ---- helpers -------------------------------------------------------------------------------

async function registered(overrides = {}) {
  const api = client(ctx.app);
  const address = overrides.email ?? email();
  const res = await expectStatus(
    api.post('/auth/register', { fullName: 'Sam Secure', email: address, password: PASSWORD }),
    201,
  );
  return { api, user: res.body.user, email: address, res };
}

/** The secret a delivery mechanism would receive for the user's newest challenge. */
/**
 * Batch F closure: /auth/password/forgot answers 202 before any work (so its timing reveals
 * nothing) and finishes in the background with no completion handle, so the tests poll. The
 * default 1 s polling window was too short under the full parallel suite; polling still
 * returns as soon as the work is done.
 */
const BACKGROUND = { timeout: 10_000, interval: 50 };

async function latestSecret(userId, purpose) {
  const job = await NotificationJob.findOne({ recipient: userId, 'security.purpose': purpose })
    .sort({ _id: -1 })
    .select('+secret')
    .lean();
  const payload = openPayload(ctx.env, job?.secret);
  if (!payload) return null;
  return payload.code ?? decodeURIComponent(payload.path.split('#token=')[1]);
}

function n8n(method, path, body) {
  const url = `/api/v1/integrations/n8n${path}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Date.now());
  const nonce = randomUUID().replaceAll('-', '');
  const signature = signIntegrationRequestV2(SERVICE_TOKEN, {
    timestamp,
    nonce,
    method,
    path: url,
    rawBody: raw,
  });
  const req = request(ctx.app)
    [method](url)
    .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
    .set('X-RentFlow-Timestamp', timestamp)
    .set('X-RentFlow-Signature-Version', '2')
    .set('X-RentFlow-Nonce', nonce)
    .set('X-RentFlow-Signature', signature);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(raw);
}

const later = (ms) => new Date(Date.now() + ms);

// ---- registration and verification ------------------------------------------------------------

describe('registration → e-mail verification', () => {
  it('registers unverified, queues a sealed link, and never returns or stores the raw token', async () => {
    const { user, res, email: address } = await registered();
    expect(user.emailVerifiedAt).toBeNull();
    expect(res.body.verification.expiresAt).toBeTruthy();
    const token = await latestSecret(user.id, 'email_verification');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(res.body)).not.toContain(token);

    const challenge = await AccountChallenge.findOne({ user: user.id })
      .select('+secretHash +target')
      .lean();
    expect(challenge).toMatchObject({
      purpose: 'email_verification',
      status: 'active',
      target: address,
    });
    expect(JSON.stringify(challenge)).not.toContain(token);
    const job = await NotificationJob.findOne({ 'security.challenge': challenge._id }).lean();
    expect(job).toMatchObject({ origin: 'security', owner: 'express', channel: 'email' });
    expect(job.secret).toBeUndefined(); // never selected by default
    expect(JSON.stringify(job)).not.toContain(token);
  });

  it('verifies once; the same link then reports "used"; garbage is "invalid"', async () => {
    const { api, user } = await registered();
    const token = await latestSecret(user.id, 'email_verification');
    const ok = await expectStatus(client(ctx.app).post('/auth/email/verify', { token }), 200);
    expect(ok.body).toMatchObject({ verified: true, changed: false });
    const me = await expectStatus(api.get('/auth/me'), 200);
    expect(me.body.user.emailVerifiedAt).toBeTruthy();

    const again = await expectStatus(client(ctx.app).post('/auth/email/verify', { token }), 400);
    expect(again.body.error.code).toBe('TOKEN_USED');
    const bad = await expectStatus(
      client(ctx.app).post('/auth/email/verify', { token: 'x'.repeat(43) }),
      400,
    );
    expect(bad.body.error.code).toBe('TOKEN_INVALID');
    // Its pending message (if any) is retired and the sealed payload destroyed.
    const job = await NotificationJob.findOne({ recipient: user.id }).select('+secret').lean();
    expect(job.secret).toBeUndefined();

    const resend = await expectStatus(api.post('/auth/email/verification'), 409);
    expect(resend.body.error.code).toBe('ALREADY_VERIFIED');
  });

  it('a newer link supersedes the older one, whose message is withdrawn', async () => {
    const { user } = await registered();
    const first = await latestSecret(user.id, 'email_verification');
    const doc = await User.findById(user.id);
    await issueChallenge(
      { env: ctx.env, user: doc, purpose: 'email_verification', target: doc.email },
      later(2 * 60_000),
    );
    const res = await expectStatus(
      client(ctx.app).post('/auth/email/verify', { token: first }),
      400,
    );
    expect(res.body.error.code).toBe('TOKEN_SUPERSEDED');
    const jobs = await NotificationJob.find({ recipient: user.id })
      .sort({ _id: 1 })
      .select('+secret')
      .lean();
    expect(jobs[0]).toMatchObject({
      status: 'suppressed',
      suppressedReason: 'CHALLENGE_SUPERSEDED',
    });
    expect(jobs[0].secret).toBeUndefined();
    const second = await latestSecret(user.id, 'email_verification');
    await expectStatus(client(ctx.app).post('/auth/email/verify', { token: second }), 200);
  });

  it('an expired link is refused and its message is never delivered', async () => {
    const created = await createUser(
      { email: email('exp'), fullName: 'Ex Pired', password: PASSWORD },
      'customer',
    );
    const issued = await issueChallenge(
      { env: ctx.env, user: created, purpose: 'email_verification', target: created.email },
      new Date(Date.now() - 25 * 3600_000),
    );
    const res = await expectStatus(
      client(ctx.app).post('/auth/email/verify', { token: issued.secretForTests }),
      400,
    );
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    const swept = await sweepSecurityPayloads();
    expect(swept.expired).toBeGreaterThanOrEqual(1);
    const job = await NotificationJob.findOne({ 'security.challenge': issued.challengeId })
      .select('+secret')
      .lean();
    expect(job).toMatchObject({ status: 'suppressed', suppressedReason: 'CHALLENGE_EXPIRED' });
    expect(job.secret).toBeUndefined();
  });

  it('enforces the resend cooldown and the hourly cap', async () => {
    const { api } = await registered();
    const cool = await expectStatus(api.post('/auth/email/verification'), 429);
    expect(cool.body.error.code).toBe('CHALLENGE_COOLDOWN');
    expect(cool.body.error.details.retryAfterSeconds).toBeGreaterThan(0);

    const created = await createUser(
      { email: email('cap'), fullName: 'Cap Ped', password: PASSWORD },
      'customer',
    );
    for (let i = 0; i < 5; i += 1) {
      await issueChallenge(
        { env: ctx.env, user: created, purpose: 'email_verification', target: created.email },
        later(i * 2 * 60_000),
      );
    }
    await expect(
      issueChallenge(
        { env: ctx.env, user: created, purpose: 'email_verification', target: created.email },
        later(12 * 60_000),
      ),
    ).rejects.toMatchObject({ statusCode: 429, code: 'CHALLENGE_LIMIT' });
  });

  it('concurrent resends cannot both pass the cooldown', async () => {
    const created = await createUser(
      { email: email('race'), fullName: 'Ra Ce', password: PASSWORD },
      'customer',
    );
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        issueChallenge({
          env: ctx.env,
          user: created,
          purpose: 'email_verification',
          target: created.email,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await AccountChallenge.countDocuments({ user: created._id, status: 'active' })).toBe(1);
  });
});

// ---- delivery -------------------------------------------------------------------------------------

describe('delivery of security messages', () => {
  it('Express delivers through capture with the secret withheld, then destroys the payload', async () => {
    const { user } = await registered();
    const token = await latestSecret(user.id, 'email_verification');
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const job = await NotificationJob.findOne({ recipient: user.id }).select('+secret').lean();
    expect(job.status).toBe('delivered');
    expect(job.secret).toBeUndefined();
    const captured = await CapturedMessage.findOne({ job: job._id }).lean();
    expect(captured.text).toContain('withheld');
    expect(JSON.stringify(captured)).not.toContain(token);
    // The link is still valid: only the delivery copy was destroyed.
    await expectStatus(client(ctx.app).post('/auth/email/verify', { token }), 200);
  });

  it('staff cannot resend a security message', async () => {
    const { user } = await registered();
    const job = await NotificationJob.findOne({ recipient: user.id }).lean();
    await NotificationJob.updateOne({ _id: job._id }, { $set: { status: 'failed' } });
    await expect(retryJob(job._id, { vendor: { _id: user.id } })).rejects.toMatchObject({
      code: 'SECURITY_MESSAGE_NOT_RESENDABLE',
    });
  });

  it('n8n claims security messages only with origin "security"; the claim carries the path', async () => {
    await useDeliveryOwner('n8n', ctx.env);
    try {
      await NotificationJob.updateMany(
        { status: op({ $in: ['pending', 'retry', 'deferred'] }) },
        { $set: { status: 'suppressed' } },
      );
      const { user, email: address } = await registered();
      const token = await latestSecret(user.id, 'email_verification');
      const job = await NotificationJob.findOne({ recipient: user.id }).lean();
      expect(job.owner).toBe('n8n');

      const legacy = await expectStatus(n8n('post', '/jobs/claim', { limit: 5 }), 200);
      expect(legacy.body.items.map((i) => i.jobId)).not.toContain(String(job._id));
      const dispatch = await expectStatus(
        n8n('post', '/jobs/claim', { limit: 5, origin: 'dispatch' }),
        200,
      );
      expect(dispatch.body.items.map((i) => i.jobId)).not.toContain(String(job._id));

      const claim = await expectStatus(
        n8n('post', '/jobs/claim', { limit: 5, origin: 'security', channels: ['email'] }),
        200,
      );
      const item = claim.body.items.find((i) => i.jobId === String(job._id));
      expect(item).toMatchObject({
        security: true,
        purpose: 'email_verification',
        checkpointRequired: true,
        template: 'account_email_verification',
        recipient: { address },
      });
      expect(item.vars.path).toBe(`/verify-email#token=${token}`);

      const cp = await expectStatus(
        n8n('post', `/jobs/${job._id}/sending`, { claimToken: item.claimToken, provider: 'brevo' }),
        200,
      );
      expect(cp.body.proceed).toBe(true);
      const result = await expectStatus(
        n8n('post', `/jobs/${job._id}/result`, {
          claimToken: item.claimToken,
          outcome: 'delivered',
          provider: 'brevo',
          providerMessageId: 'sim-msg-1',
          environment: 'mock',
        }),
        200,
      );
      expect(result.body.status).toBe('delivered');
      const after = await NotificationJob.findById(job._id).select('+secret').lean();
      expect(after.secret).toBeUndefined();
    } finally {
      await useDeliveryOwner('express', ctx.env);
    }
  });

  it('a live security e-mail still needs an authorised live test recipient', async () => {
    await useDeliveryOwner('n8n', ctx.env);
    try {
      await NotificationJob.updateMany(
        { status: op({ $in: ['pending', 'retry', 'deferred'] }) },
        { $set: { status: 'suppressed' } },
      );
      const { user } = await registered();
      const job = await NotificationJob.findOne({ recipient: user.id }).lean();
      const claim = await expectStatus(
        n8n('post', '/jobs/claim', { limit: 5, origin: 'security', channels: ['email'] }),
        200,
      );
      const item = claim.body.items.find((i) => i.jobId === String(job._id));
      const cp = await expectStatus(
        n8n('post', `/jobs/${job._id}/sending`, {
          claimToken: item.claimToken,
          provider: 'brevo',
          mode: 'live',
        }),
        200,
      );
      expect(cp.body).toMatchObject({ proceed: false, reason: 'LIVE_DELIVERY_DISABLED' });
    } finally {
      await useDeliveryOwner('express', ctx.env);
    }
  });
});

// ---- password recovery ---------------------------------------------------------------------------

describe('password recovery', () => {
  const forgot = (address) => client(ctx.app).post('/auth/password/forgot', { email: address });

  it('answers identically for known and unknown addresses', async () => {
    const { user, email: address } = await registered();
    const known = await expectStatus(forgot(address), 202);
    const unknown = await expectStatus(forgot(email('nobody')), 202);
    expect(known.body).toEqual(unknown.body);
    await vi.waitFor(async () => {
      expect(
        await AccountChallenge.countDocuments({ user: user.id, purpose: 'password_reset' }),
      ).toBe(1);
    }, BACKGROUND);
    let audits;
    await vi.waitFor(async () => {
      audits = await SecurityAuditEvent.find({ action: 'password_reset_requested' }).lean();
      expect(audits.some((a) => a.reason === 'NO_ACTIVE_ACCOUNT' && !a.user)).toBe(true);
    }, BACKGROUND);
    for (const a of audits) expect(JSON.stringify(a)).not.toMatch(/@example\.test/);
  });

  it('disabled accounts get no reset link', async () => {
    const { user, email: address } = await registered();
    await User.updateOne({ _id: user.id }, { $set: { status: 'disabled' } });
    await expectStatus(forgot(address), 202);
    await new Promise((r) => setTimeout(r, 300));
    expect(
      await AccountChallenge.countDocuments({ user: user.id, purpose: 'password_reset' }),
    ).toBe(0);
  });

  it('resets once, revokes every session, proves the address and enforces the password policy', async () => {
    const { api, user, email: address } = await registered();
    const other = client(ctx.app);
    await expectStatus(other.post('/auth/login', { email: address, password: PASSWORD }), 200);
    expect(await Session.countDocuments({ user: user.id })).toBe(2);

    await expectStatus(forgot(address), 202);
    let token;
    await vi.waitFor(async () => {
      token = await latestSecret(user.id, 'password_reset');
      expect(token).toBeTruthy();
    }, BACKGROUND);
    const check = await expectStatus(
      client(ctx.app).post('/auth/password/reset/check', { token }),
      200,
    );
    expect(check.body.valid).toBe(true);

    const weak = await expectStatus(
      client(ctx.app).post('/auth/password/reset', { token, password: 'short' }),
      422,
    );
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');

    await expectStatus(
      client(ctx.app).post('/auth/password/reset', { token, password: NEW_PASSWORD }),
      200,
    );
    expect(await Session.countDocuments({ user: user.id })).toBe(0);
    await expectStatus(api.get('/auth/me'), 401);
    await expectStatus(
      client(ctx.app).post('/auth/login', { email: address, password: PASSWORD }),
      401,
    );
    await expectStatus(
      client(ctx.app).post('/auth/login', { email: address, password: NEW_PASSWORD }),
      200,
    );
    const doc = await User.findById(user.id).lean();
    expect(doc.emailVerifiedAt).toBeTruthy();
    expect(doc.passwordChangedAt).toBeTruthy();

    const replay = await expectStatus(
      client(ctx.app).post('/auth/password/reset', { token, password: 'another password 99' }),
      400,
    );
    expect(replay.body.error.code).toBe('TOKEN_USED');
    const after = await expectStatus(
      client(ctx.app).post('/auth/password/reset/check', { token }),
      200,
    );
    expect(after.body).toMatchObject({ valid: false, reason: 'TOKEN_USED' });
  });

  it('concurrent use of one reset token succeeds exactly once', async () => {
    const created = await createUser(
      { email: email('conc'), fullName: 'Con Current', password: PASSWORD },
      'customer',
    );
    const issued = await issueChallenge({
      env: ctx.env,
      user: created,
      purpose: 'password_reset',
      target: created.email,
    });
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        client(ctx.app).post('/auth/password/reset', {
          token: issued.secretForTests,
          password: `concurrent password ${i}`,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(5);
  });

  it('a reset link stops working after the e-mail address changes', async () => {
    const created = await createUser(
      { email: email('moved'), fullName: 'Mo Ved', password: PASSWORD },
      'customer',
    );
    const issued = await issueChallenge({
      env: ctx.env,
      user: created,
      purpose: 'password_reset',
      target: created.email,
    });
    await User.updateOne({ _id: created._id }, { $set: { email: email('moved-new') } });
    const res = await expectStatus(
      client(ctx.app).post('/auth/password/reset', {
        token: issued.secretForTests,
        password: NEW_PASSWORD,
      }),
      400,
    );
    expect(res.body.error.code).toBe('TOKEN_CANCELLED');
  });
});

// ---- e-mail change -------------------------------------------------------------------------------

describe('e-mail change', () => {
  it('requires the current password, refuses addresses in use, and switches only after verification', async () => {
    const { api, user, email: oldAddress } = await registered();
    const taken = (await registered()).email;
    const wrong = await expectStatus(
      api.post('/auth/email/change', { email: email('new'), currentPassword: 'wrong password' }),
      422,
    );
    expect(wrong.body.error.details[0].path).toBe('currentPassword');
    await expectStatus(
      api.post('/auth/email/change', { email: taken, currentPassword: PASSWORD }),
      409,
    );

    // Old address: an outstanding reset link must die with the change.
    const doc = await User.findById(user.id);
    const reset = await issueChallenge({
      env: ctx.env,
      user: doc,
      purpose: 'password_reset',
      target: doc.email,
    });

    const newAddress = email('new');
    await AccountChallenge.updateMany({ user: user.id }, { $set: { createdAt: new Date(0) } });
    await User.updateOne(
      { _id: user.id },
      { $set: { 'securityThrottle.email_verification': null } },
    );
    const change = await expectStatus(
      api.post('/auth/email/change', { email: newAddress, currentPassword: PASSWORD }),
      202,
    );
    expect(change.body.pendingEmail).toBe(newAddress);
    // Still signs in with the old address until verified.
    await expectStatus(
      client(ctx.app).post('/auth/login', { email: oldAddress, password: PASSWORD }),
      200,
    );

    const token = await latestSecret(user.id, 'email_verification');
    const job = await NotificationJob.findOne({
      recipient: user.id,
      'security.purpose': 'email_verification',
    })
      .sort({ _id: -1 })
      .lean();
    const target = await AccountChallenge.findById(job.security.challenge).select('+target').lean();
    expect(target.target).toBe(newAddress);

    const ok = await expectStatus(client(ctx.app).post('/auth/email/verify', { token }), 200);
    expect(ok.body).toMatchObject({ changed: true, email: newAddress });
    await expectStatus(
      client(ctx.app).post('/auth/login', { email: newAddress, password: PASSWORD }),
      200,
    );
    await expectStatus(
      client(ctx.app).post('/auth/login', { email: oldAddress, password: PASSWORD }),
      401,
    );
    const resetAfter = await expectStatus(
      client(ctx.app).post('/auth/password/reset', {
        token: reset.secretForTests,
        password: NEW_PASSWORD,
      }),
      400,
    );
    expect(resetAfter.body.error.code).toBe('TOKEN_CANCELLED');
    expect(
      await SecurityAuditEvent.exists({ user: user.id, action: 'email_changed' }),
    ).toBeTruthy();
  });

  it('cancelling a pending change withdraws its link', async () => {
    const { api, user } = await registered();
    await AccountChallenge.updateMany({ user: user.id }, { $set: { createdAt: new Date(0) } });
    await User.updateOne(
      { _id: user.id },
      { $set: { 'securityThrottle.email_verification': null } },
    );
    await expectStatus(
      api.post('/auth/email/change', { email: email('cancel'), currentPassword: PASSWORD }),
      202,
    );
    const token = await latestSecret(user.id, 'email_verification');
    await expectStatus(api.delete('/auth/email/change'), 200);
    const res = await expectStatus(client(ctx.app).post('/auth/email/verify', { token }), 400);
    expect(res.body.error.code).toBe('TOKEN_CANCELLED');
    expect((await User.findById(user.id).lean()).pendingEmail).toBeNull();
  });
});

describe('abuse protection', () => {
  it('limits unauthenticated token guessing per address', async () => {
    const limited = await createAutomationApp({ ACCOUNT_RECOVERY_RATE_LIMIT_MAX: '3' });
    try {
      const api = client(limited.app);
      for (let i = 0; i < 3; i += 1) {
        await expectStatus(
          api.post('/auth/password/reset', { token: 'y'.repeat(43), password: NEW_PASSWORD }),
          400,
        );
      }
      const blocked = await expectStatus(
        api.post('/auth/password/reset', { token: 'y'.repeat(43), password: NEW_PASSWORD }),
        429,
      );
      expect(blocked.body.error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.cleanup();
    }
  });

  it('never writes secrets into the audit trail', async () => {
    const audits = await SecurityAuditEvent.find({}).lean();
    expect(audits.length).toBeGreaterThan(5);
    const tokens = await NotificationJob.find({}).select('+secret').lean();
    expect(tokens.length).toBeGreaterThan(0);
    for (const a of audits) {
      expect(JSON.stringify(a)).not.toMatch(/[A-Za-z0-9_-]{43}/);
      expect(Object.keys(a)).not.toContain('target');
    }
    expect(mongoose.connection.readyState).toBe(1);
  });
});
