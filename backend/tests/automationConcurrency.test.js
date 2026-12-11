import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import mongoose from 'mongoose';
import {
  BusinessEvent,
  CapturedMessage,
  Notification,
  NotificationJob,
  WaitlistEntry,
} from '../src/modules/automation/automation.models.js';
import { signIntegrationRequest } from '../src/modules/automation/integrations.routes.js';
import { runReminders } from '../src/modules/automation/reminders.js';
import { evaluateWaitlist } from '../src/modules/automation/waitlist.js';
import {
  deliverJobs,
  JOB_LEASE_MS,
  processEvents,
  recoverExpiredJobs,
} from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { op } from '../src/utils/query.js';
import { testDatabaseUri } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN, useDeliveryOwner } from './automationHelpers.js';
import { confirmedRental, HOUR } from './lifecycleHelpers.js';
import {
  at,
  book,
  expectNoDoubleBooking,
  selection,
  stockedEquipment,
} from './reservationHelpers.js';

const WORKER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'support',
  'deliveryWorker.js',
);
let uri;
let ctx;
let vendor;
let customer;

beforeAll(async () => {
  uri = testDatabaseUri();
  await connectDatabase(uri);
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
});
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await disconnectDatabase();
  await ctx.cleanup();
});

function runProcess(mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, uri, mode], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`worker exited ${code}: ${err}`));
      try {
        return resolve(JSON.parse(out.trim().split('\n').at(-1)));
      } catch {
        return reject(new Error(`bad worker output: ${out} ${err}`));
      }
    });
  });
}

async function makeJobs(count, tag) {
  const user = await createUser(
    {
      email: `${tag}-${Date.now()}@example.test`,
      fullName: 'Many Jobs',
      password: 'many jobs password',
    },
    'customer',
  );
  const now = new Date();
  const docs = Array.from({ length: count }, (_, i) => ({
    jobKey: `${tag}-${i}-${Date.now()}`,
    template: 'reservation_confirmed',
    channel: 'email',
    recipient: user._id,
    vars: {
      reference: `RF-${tag.toUpperCase()}${i}`,
      startAt: now,
      endAt: now,
      equipment: '1 × Camera',
    },
    owner: 'express',
    notBefore: now,
    nextAttemptAt: now,
    idempotencyKey: `${tag}-${i}`,
  }));
  return NotificationJob.insertMany(docs);
}

async function expectEachDeliveredOnce(jobs) {
  for (const job of jobs) {
    const current = await NotificationJob.findById(job._id).lean();
    expect(current.status, String(job._id)).toBe('delivered');
    expect(await CapturedMessage.countDocuments({ job: job._id })).toBe(1);
  }
}

describe('worker concurrency (in-process)', () => {
  it('several workers claiming the same jobs deliver each exactly once', async () => {
    const jobs = await makeJobs(30, 'inproc');
    await Promise.all(
      Array.from({ length: 6 }, () => deliverJobs({ env: ctx.env, providers: ctx.providers })),
    );
    await expectEachDeliveredOnce(jobs);
  });

  it('several workers processing the same events create each notification once', async () => {
    const bookings = [];
    for (let i = 0; i < 6; i += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const res = await expectStatus(
        book(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
        201,
      );
      bookings.push(res.body.reservation.reference);
    }
    await Promise.all(Array.from({ length: 5 }, () => processEvents({ env: ctx.env })));
    const docs = await Reservation.find({ reference: op({ $in: bookings }) }, { _id: 1 }).lean();
    for (const doc of docs) {
      expect(
        await Notification.countDocuments({ 'entity.id': doc._id, audience: 'customer' }),
      ).toBe(1);
      expect(await NotificationJob.countDocuments({ reservation: doc._id })).toBe(1);
      expect((await BusinessEvent.findOne({ reservation: doc._id }).lean()).status).toBe(
        'processed',
      );
    }
  });

  it('concurrent reminder runs schedule a reminder once', async () => {
    const { id } = await confirmedRental(vendor, customer);
    await Reservation.updateOne(
      { _id: id },
      {
        $set: {
          startAt: new Date(Date.now() + 23 * HOUR),
          endAt: new Date(Date.now() + 40 * HOUR),
          'statusHistory.$[c].at': new Date(Date.now() - 72 * HOUR),
        },
      },
      { arrayFilters: [{ 'c.to': 'confirmed' }] },
    );
    await Promise.all(Array.from({ length: 6 }, () => runReminders()));
    expect(await BusinessEvent.countDocuments({ reservation: id, type: 'reminder.pickup' })).toBe(
      1,
    );
  });

  it('concurrent waitlist evaluations notify an entry once', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      startAt: at(200),
      endAt: at(210),
    });
    const held = await expectStatus(book(customer, body), 201);
    const waiter = await signedIn(ctx.app, 'customer');
    const { entry } = (await expectStatus(waiter.post('/customer/waitlist', body), 201)).body;
    const doc = await Reservation.findOne({ reference: held.body.reservation.reference });
    await expectStatus(
      vendor.post(`/vendor/reservations/${doc._id}/reject`, { reason: 'Mistake' }),
      200,
    );
    await Promise.all(Array.from({ length: 6 }, () => evaluateWaitlist()));
    const current = await WaitlistEntry.findById(entry.id).lean();
    expect(current.notifyCount).toBe(1);
    expect(
      await BusinessEvent.countDocuments({ type: 'waitlist.available', 'entity.id': current._id }),
    ).toBe(1);
  });

  it('waitlist evaluation racing a reservation never double-books', async () => {
    for (let round = 0; round < 3; round += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const body = selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: at(300 + round * 20),
        endAt: at(310 + round * 20),
      });
      const held = await expectStatus(book(customer, body), 201);
      const waiter = await signedIn(ctx.app, 'customer');
      const { entry } = (await expectStatus(waiter.post('/customer/waitlist', body), 201)).body;
      const racer = await signedIn(ctx.app, 'customer');
      const doc = await Reservation.findOne({ reference: held.body.reservation.reference });
      await expectStatus(
        vendor.post(`/vendor/reservations/${doc._id}/reject`, { reason: 'Mistake' }),
        200,
      );
      const [, booked] = await Promise.all([
        evaluateWaitlist(),
        book(racer, body),
        evaluateWaitlist(),
      ]);
      expect([201, 409]).toContain(booked.status);
      await expectNoDoubleBooking();
      const current = await WaitlistEntry.findById(entry.id).lean();
      expect(current.notifyCount).toBeLessThanOrEqual(1);
    }
  });

  it('duplicate n8n delivery results are accepted exactly once', async () => {
    const n8nCtx = await createAutomationApp({ DELIVERY_OWNER: 'n8n' });
    await useDeliveryOwner('n8n', n8nCtx.env);
    const [job] = await makeJobs(1, 'n8ndup');
    await NotificationJob.updateOne({ _id: job._id }, { $set: { owner: 'n8n' } });
    const signed = (method, url, body) => {
      const raw = body === undefined ? '' : JSON.stringify(body);
      const ts = String(Date.now());
      const req = request(n8nCtx.app)
        [method](`/api/v1/integrations/n8n${url}`)
        .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
        .set('X-RentFlow-Timestamp', ts)
        .set('X-RentFlow-Signature', signIntegrationRequest(SERVICE_TOKEN, ts, raw));
      return body === undefined ? req : req.set('Content-Type', 'application/json').send(raw);
    };
    const claim = await signed('post', '/jobs/claim', { limit: 20 });
    const item = claim.body.items.find((i) => i.jobId === String(job._id));
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        signed('post', `/jobs/${item.jobId}/result`, {
          claimToken: item.claimToken,
          outcome: 'delivered',
          providerMessageId: 'm1',
        }),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.accepted)).toHaveLength(1);
    expect(results.filter((r) => r.body.duplicate)).toHaveLength(4);
    const current = await NotificationJob.findById(job._id).lean();
    expect(current.attempts).toHaveLength(1);
    await useDeliveryOwner('express', n8nCtx.env);
    await n8nCtx.cleanup();
  });
});

describe('worker concurrency (separate Node.js processes)', () => {
  it('three worker processes plus a crashed one deliver every job exactly once', async () => {
    const jobs = await makeJobs(40, 'multiproc');
    const crashed = await runProcess('crash'); // claims a job, calls the provider, dies
    expect(crashed.claimed).toBeTruthy();

    const results = await Promise.all([
      runProcess('deliver'),
      runProcess('deliver'),
      runProcess('deliver'),
    ]);
    const workers = new Set(results.map((r) => r.worker));
    expect(workers.size).toBe(3);
    // Our 39 unclaimed jobs (plus any other pending work in this database).
    expect(results.reduce((sum, r) => sum + r.count, 0)).toBeGreaterThanOrEqual(39);

    const stuck = await NotificationJob.findById(crashed.claimed).lean();
    expect(stuck.status).toBe('processing'); // lease still held by the dead worker
    // Lease expiry → recovery (email is safe to resend with its idempotency key).
    await recoverExpiredJobs(new Date(Date.now() + JOB_LEASE_MS + 1000));
    await NotificationJob.updateOne(
      { _id: crashed.claimed },
      { $set: { nextAttemptAt: new Date() } },
    );
    const after = await runProcess('deliver');
    expect(after.count).toBeGreaterThanOrEqual(1);
    await expectEachDeliveredOnce(jobs);
    const recovered = await NotificationJob.findById(crashed.claimed).lean();
    expect(recovered.attempts.map((a) => a.outcome)).toEqual(['abandoned', 'delivered']);
  }, 60_000);

  it('event processors in separate processes plan each event once', async () => {
    const refs = [];
    for (let i = 0; i < 4; i += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const res = await expectStatus(
        book(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
        201,
      );
      refs.push(res.body.reservation.reference);
    }
    await Promise.all([runProcess('events'), runProcess('events'), runProcess('events')]);
    const docs = await Reservation.find({ reference: op({ $in: refs }) }, { _id: 1 }).lean();
    for (const doc of docs) {
      expect(
        await Notification.countDocuments({ 'entity.id': doc._id, audience: 'customer' }),
      ).toBe(1);
      expect(await NotificationJob.countDocuments({ reservation: doc._id })).toBe(1);
    }
  }, 60_000);
});
