/**
 * Batch B — notifications for extension decisions and issued documents.
 * Reuses the existing event → planner → outbox path; simulated (capture)
 * providers only. Document emails are email-only: they never become WhatsApp
 * jobs, even for a customer who opted in to WhatsApp.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTransaction } from '../src/config/transactions.js';
import { NotificationJob, Notification } from '../src/modules/automation/automation.models.js';
import { recordEvent } from '../src/modules/automation/events.js';
import { externalChannelsFor } from '../src/modules/automation/planner.js';
import { render } from '../src/modules/automation/templates.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { confirmTestPhone, connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp } from './automationHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

let ctx;
let vendor;
let customer;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
  await expectStatus(
    customer.put('/users/me/preferences', {
      phone: '03001234568',
      notificationPreferences: { whatsappOptIn: true },
    }),
    200,
  );
  await confirmTestPhone('+923001234568');
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

async function reservation() {
  const stock = await stockedEquipment(vendor, { units: 1 });
  const res = await expectStatus(
    book(
      customer,
      selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }], startAt: at(0) }),
    ),
    201,
  );
  const doc = await Reservation.findOne({ reference: res.body.reservation.reference });
  await processEvents({ env: ctx.env }); // reservation.created
  await NotificationJob.deleteMany({ reservation: doc._id });
  await Notification.deleteMany({ 'entity.reference': doc.reference });
  return doc;
}

const record = (doc, type, data) =>
  runTransaction((session) =>
    recordEvent(session, {
      type,
      reservation: doc._id,
      customer: doc.customer,
      actorType: type === 'document.issued' ? 'system' : 'vendor',
      data: { reference: doc.reference, ...data },
    }),
  );

describe('Batch B notifications', () => {
  it('document emails are email-only, even with WhatsApp consent', async () => {
    expect(externalChannelsFor('document.issued')).toEqual(['email']);
    const doc = await reservation();
    await record(doc, 'document.issued', {
      documentType: 'invoice',
      documentLabel: 'Invoice',
      number: 'INV-2026-999001',
      amount: 12000,
    });
    await processEvents({ env: ctx.env });
    const jobs = await NotificationJob.find({ reservation: doc._id }).lean();
    expect(jobs.map((j) => j.channel)).toEqual(['email']);
    expect(jobs[0].template).toBe('document_issued');
    const inApp = await Notification.find({ 'entity.reference': doc.reference }).lean();
    expect(inApp).toHaveLength(1);
  });

  it('a rejected extension notifies the customer on their channels', async () => {
    const doc = await reservation();
    await record(doc, 'extension.rejected', { reason: 'Already booked that evening' });
    await processEvents({ env: ctx.env });
    const jobs = await NotificationJob.find({ reservation: doc._id }).lean();
    expect(jobs.map((j) => j.channel).sort()).toEqual(['email', 'whatsapp']);
    expect(jobs.every((j) => j.template === 'extension_rejected')).toBe(true);
  });

  it('a new extension request notifies the rental team in-app only', async () => {
    const doc = await reservation();
    await record(doc, 'extension.requested', {
      extensionRequest: '0123456789abcdef01234567',
      requestedEndAt: at(30),
      charge: 2400,
    });
    await processEvents({ env: ctx.env });
    expect(await NotificationJob.countDocuments({ reservation: doc._id })).toBe(0);
    const vendorUser = await User.findOne({ role: 'vendor' }).lean();
    const inApp = await Notification.find({ 'entity.reference': doc.reference }).lean();
    expect(inApp.length).toBeGreaterThan(0);
    expect(inApp.every((n) => n.audience === 'vendor')).toBe(true);
    expect(inApp.every((n) => String(n.recipient) !== String(doc.customer))).toBe(true);
    expect(inApp.map((n) => String(n.recipient))).toContain(String(vendorUser._id));
  });

  it('templates render the new messages without leaking unknown values', () => {
    const opts = { recipientName: 'Test Customer', appBaseUrl: 'https://rentflow.example.test' };
    const revised = render(
      'extension_revised',
      { reference: 'RF-ABC123', requestedEndAt: at(30), charge: 3200 },
      opts,
    );
    expect(revised.text).toMatch(/not been extended yet/);
    expect(revised.text).toMatch(/Rs 3,200/);
    const issued = render(
      'document_issued',
      {
        reference: 'RF-ABC123',
        documentType: 'deposit_refund_receipt',
        number: 'DRF-2026-000004',
        amount: 5000,
      },
      opts,
    );
    expect(issued.title).toBe('Deposit refund receipt DRF-2026-000004 for RF-ABC123');
    expect(issued.text).not.toMatch(/undefined/);
  });
});
