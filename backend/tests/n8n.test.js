import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { signIntegrationRequest } from '../src/modules/automation/integrations.routes.js';
import { deliverJobs, processEvents } from '../src/modules/automation/worker.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';
import { book, selection, stockedEquipment } from './reservationHelpers.js';

let ctx;
let vendor;
let customer;

beforeAll(async () => {
  await connectTestDatabase();
  // n8n owns external delivery in this suite.
  ctx = await createAutomationApp({ DELIVERY_OWNER: 'n8n' });
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

/** A signed service request, as the n8n workflows send it. */
function n8n(
  method,
  path,
  body,
  { token = SERVICE_TOKEN, timestamp = Date.now(), signature } = {},
) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = request(ctx.app)
    [method](`/api/v1/integrations/n8n${path}`)
    .set('Authorization', `Bearer ${token}`)
    .set('X-RentFlow-Timestamp', String(timestamp))
    .set(
      'X-RentFlow-Signature',
      signature ?? signIntegrationRequest(token, String(timestamp), raw),
    );
  if (body !== undefined) req.set('Content-Type', 'application/json').send(raw);
  return req;
}

async function plannedJobs() {
  const stock = await stockedEquipment(vendor, { units: 1 });
  await expectStatus(
    book(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
    201,
  );
  await processEvents({ env: ctx.env });
}

describe('n8n service authentication', () => {
  it('rejects missing, wrong, unsigned, tampered and stale requests', async () => {
    expect((await request(ctx.app).get('/api/v1/integrations/n8n/health')).status).toBe(401);
    expect((await n8n('get', '/health', undefined, { token: 'x'.repeat(40) })).status).toBe(401);
    const stale = await n8n('get', '/health', undefined, { timestamp: Date.now() - 10 * 60_000 });
    expect(stale.body.error.code).toBe('SIGNATURE_EXPIRED');
    const forged = await n8n('get', '/health', undefined, { signature: 'ab'.repeat(32) });
    expect(forged.body.error.code).toBe('SIGNATURE_INVALID');
    // Signature over a different body (tampered in transit).
    const ts = String(Date.now());
    const tampered = await request(ctx.app)
      .post('/api/v1/integrations/n8n/jobs/claim')
      .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
      .set('X-RentFlow-Timestamp', ts)
      .set('X-RentFlow-Signature', signIntegrationRequest(SERVICE_TOKEN, ts, '{"limit":1}'))
      .set('Content-Type', 'application/json')
      .send('{"limit":20}');
    expect(tampered.status).toBe(401);
    const ok = await n8n('get', '/health');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, deliveryOwner: 'n8n' });
  });

  it('is not usable with a browser session, and vendor cookies grant nothing', async () => {
    const res = await vendor.agent.get('/api/v1/integrations/n8n/health');
    expect(res.status).toBe(401);
  });

  it('is disabled entirely when no service token is configured', async () => {
    const off = await createAutomationApp({ N8N_SERVICE_TOKEN: '' });
    const res = await request(off.app).get('/api/v1/integrations/n8n/health');
    expect(res.status).toBe(404);
    await off.cleanup();
  });
});

describe('n8n delivery ownership', () => {
  it('Express never delivers n8n-owned jobs; n8n claims them with RentFlow content', async () => {
    await plannedJobs();
    expect(
      await deliverJobs({
        env: { ...ctx.env, DELIVERY_OWNER: 'express' },
        providers: ctx.providers,
      }),
    ).toBe(0);
    const claim = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['email'] }),
      200,
    );
    expect(claim.body.items.length).toBeGreaterThanOrEqual(1);
    const item = claim.body.items[0];
    expect(item).toMatchObject({ channel: 'email', template: 'reservation_received' });
    expect(item.to).toMatch(/@example\.test$/);
    expect(item.subject).toMatch(/^Request RF-/);
    expect(item.html).toContain('<!doctype html>');
    expect(item.idempotencyKey).toMatch(/^rentflow-/);
    // A second claim does not hand out the same job while the lease is held.
    const again = await expectStatus(n8n('post', '/jobs/claim', { limit: 20 }), 200);
    expect(again.body.items.map((i) => i.jobId)).not.toContain(item.jobId);

    const result = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'delivered',
        provider: 'resend',
        providerMessageId: 'msg_n8n_1',
      }),
      200,
    );
    expect(result.body).toEqual({ accepted: true, duplicate: false, status: 'delivered' });
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job).toMatchObject({
      status: 'delivered',
      provider: 'resend',
      providerMessageId: 'msg_n8n_1',
      environment: 'unverified', // n8n ran, but nobody declared the endpoint live
      mechanism: 'n8n',
    });

    // The same result again (n8n retry / replay) is recognised and ignored.
    const duplicate = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'permanent',
      }),
      200,
    );
    expect(duplicate.body).toMatchObject({ accepted: false, duplicate: true, status: 'delivered' });
    expect((await NotificationJob.findById(item.jobId).lean()).status).toBe('delivered');
  });

  it('rejects results with a wrong claim token or for jobs n8n does not own', async () => {
    await plannedJobs();
    const { body } = await n8n('post', '/jobs/claim', { limit: 1 });
    const item = body.items[0];
    const forged = await n8n('post', `/jobs/${item.jobId}/result`, {
      claimToken: 'x'.repeat(32),
      outcome: 'delivered',
    });
    expect(forged.status).toBe(409);
    expect(forged.body.error.code).toBe('STALE_CLAIM');
    // Retryable result → back to retry for n8n, with backoff.
    await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'retryable',
        errorCode: 'HTTP_503',
      }),
      200,
    );
    expect((await NotificationJob.findById(item.jobId).lean()).status).toBe('retry');

    const [expressJob] = await NotificationJob.create([
      {
        jobKey: `express-only-${Date.now()}`,
        template: 'reservation_confirmed',
        channel: 'email',
        recipient: (await NotificationJob.findById(item.jobId).lean()).recipient,
        owner: 'express',
        notBefore: new Date(),
        nextAttemptAt: new Date(),
        idempotencyKey: 'express-only',
      },
    ]);
    const notMine = await n8n('post', `/jobs/${expressJob._id}/result`, {
      claimToken: 'y'.repeat(32),
      outcome: 'delivered',
    });
    expect(notMine.status).toBe(404);
  });

  it('cannot send arbitrary messages or change business data', async () => {
    for (const path of ['/send', '/messages', '/reservations', '/ledger']) {
      expect((await n8n('post', path, { to: 'x@example.com', text: 'hi' })).status).toBe(404);
    }
    const extra = await n8n('post', '/jobs/claim', { limit: 1, to: 'attacker@example.com' });
    expect(extra.status).toBe(422); // strict schema: no recipient override
  });

  it('runs reminders and waitlist evaluation decided by RentFlow', async () => {
    const reminders = await expectStatus(n8n('post', '/reminders/run', {}), 200);
    expect(reminders.body.reminders).toMatchObject({ pickup: expect.any(Number) });
    const waitlist = await expectStatus(n8n('post', '/waitlist/evaluate', {}), 200);
    expect(waitlist.body).toMatchObject({
      evaluated: expect.any(Number),
      notified: expect.any(Number),
    });
    const recover = await expectStatus(n8n('post', '/jobs/recover', {}), 200);
    expect(recover.body).toMatchObject({
      recovered: expect.any(Number),
      failed: expect.any(Number),
    });
  });
});
