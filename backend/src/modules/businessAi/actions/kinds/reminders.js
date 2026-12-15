import { op } from '../../../../utils/query.js';
import { BusinessEvent } from '../../../automation/automation.models.js';
import { recordEvent } from '../../../automation/events.js';
import { customerChannels } from '../../../automation/planner.js';
import { getAutomationSettings } from '../../../automation/settings.js';
import { financialSummary } from '../../../operations/common.js';
import { effectiveStatus } from '../../../operations/lifecycle.js';
import { User } from '../../../users/user.model.js';
import { VENDOR_ROUTES, link } from '../../blocks.js';
import { pkt } from '../../common.js';
import {
  blocked,
  fingerprint,
  needs,
  rentalByReference,
  reservationLink,
  statusLabel,
  text,
} from '../common.js';

/**
 * Customer reminders triggered by staff. RentFlow has NO separate sender: a manual reminder
 * records the SAME reminder event the scheduler records (`reminder.pickup`, `.return`,
 * `.overdue`, `.settlement`) through `recordEvent`. From there everything is unchanged: the
 * planner applies the customer's channel choices and consent, n8n owns external delivery,
 * quiet hours / pacing / suppression apply, and delivery re-checks eligibility. A
 * deterministic dedupe key prevents duplicates; queueing is never reported as delivery.
 */

const KARACHI_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' });

const REMINDERS = {
  pickup: {
    label: 'Pickup reminder',
    type: 'reminder.pickup',
    template: 'pickup_reminder',
    setting: 'pickupReminders',
    purpose: (r) => `Reminds the customer to collect ${r.reference} at ${pkt(r.startAt)}.`,
    eligible: (r, status, now) =>
      ['confirmed', 'preparing', 'ready_for_pickup'].includes(status) && r.startAt > now
        ? null
        : `A pickup reminder needs an approved rental whose pickup (${pkt(r.startAt)}) is still ahead; ${r.reference} is "${statusLabel(status)}".`,
    keys: (r) => [
      `pickup:${r._id}:${r.startAt.toISOString()}`,
      `manual-pickup:${r._id}:${r.startAt.toISOString()}`,
    ],
    data: () => ({ needsPreparation: false }),
  },
  return: {
    label: 'Return reminder',
    type: 'reminder.return',
    template: 'return_reminder',
    setting: 'returnReminders',
    purpose: (r) => `Reminds the customer that ${r.reference} is due back at ${pkt(r.endAt)}.`,
    eligible: (r, status, now) =>
      ['active', 'partially_returned'].includes(status) && r.endAt > now
        ? null
        : `A return reminder needs a rental with the customer and a return time still ahead; ${r.reference} is "${statusLabel(status)}".`,
    keys: (r) => [
      `return:${r._id}:${r.endAt.toISOString()}`,
      `manual-return:${r._id}:${r.endAt.toISOString()}`,
    ],
    data: () => ({}),
  },
  overdue: {
    label: 'Overdue return reminder',
    type: 'reminder.overdue',
    template: 'overdue_reminder',
    setting: 'overdueReminders',
    purpose: (r) => `Reminds the customer that ${r.reference} was due back at ${pkt(r.endAt)}.`,
    eligible: (r, status) =>
      status === 'overdue' ? null : `${r.reference} is not overdue ("${statusLabel(status)}").`,
    keys: (r, now) => [`manual-overdue:${r._id}:${KARACHI_DAY.format(now)}`],
    data: () => ({}),
  },
  payment: {
    label: 'Outstanding payment reminder',
    type: 'reminder.settlement',
    template: 'payment_reminder',
    setting: 'settlementReminders',
    purpose: (r, extra) =>
      `Reminds the customer that Rs ${extra.balance.toLocaleString('en-US')} is still owed on ${r.reference}.`,
    eligible: (r, status, now, extra) =>
      !['completed', 'awaiting_inspection'].includes(r.status)
        ? `RentFlow's payment reminder is for returned rentals with a balance; ${r.reference} is "${statusLabel(status)}". The balance is collected at pickup or return instead.`
        : extra.balance > 0
          ? null
          : `Nothing is owed on ${r.reference}.`,
    keys: (r, now) => [`manual-settlement:${r._id}:${KARACHI_DAY.format(now)}`],
    data: (extra) => ({ balance: extra.balance }),
  },
};

async function existingEvent(keys) {
  return BusinessEvent.findOne(
    { dedupeKey: op({ $in: keys }) },
    { occurredAt: 1, dedupeKey: 1 },
  ).lean();
}

const reminderState = async (proposal) => {
  const doc = await rentalByReference(proposal.target.reference);
  if (!doc) return 'gone';
  const status = effectiveStatus(doc, new Date());
  return fingerprint({
    status,
    start: doc.startAt,
    end: doc.endAt,
    sent: Boolean(await existingEvent(proposal.params.keys)),
  });
};

export const sendReminder = {
  kind: 'send_reminder',
  label: 'Send customer reminder',
  confirmLabel: 'Queue reminder',
  async prepare({ reference, reminder }, ctx) {
    const spec = REMINDERS[reminder];
    if (!spec)
      return needs(
        'reminder',
        'Supported reminders: pickup, return, overdue return and outstanding payment. Ask which one.',
      );
    const doc = await rentalByReference(reference);
    if (!doc) return needs('reference', `No rental has the reference "${text(reference, 20)}".`);
    const status = effectiveStatus(doc, ctx.now);
    const extra = reminder === 'payment' ? { balance: (await financialSummary(doc)).balance } : {};
    const problem = spec.eligible(doc, status, ctx.now, extra);
    if (problem) return blocked('REMINDER_NOT_ELIGIBLE', problem);
    const settings = await getAutomationSettings();
    if (settings.reminders?.[spec.setting] === false)
      return blocked(
        'REMINDER_SWITCHED_OFF',
        `${spec.label}s are switched off in the automation settings. Nothing can be sent.`,
      );
    const keys = spec.keys(doc, ctx.now);
    const sent = await existingEvent(keys);
    if (sent)
      return blocked(
        'REMINDER_ALREADY_SENT',
        `This ${spec.label.toLowerCase()} was already queued on ${pkt(sent.occurredAt)}. It is not sent twice.`,
      );
    const customer = await User.findById(doc.customer).lean();
    if (!customer || customer.status !== 'active')
      return blocked(
        'CUSTOMER_INACTIVE',
        'The customer account is not active, so no reminder can be sent.',
      );
    const channels = customerChannels(customer, spec.template, {
      emailEnabled: ctx.env.EMAIL_PROVIDER !== 'disabled',
      whatsappEnabled: ctx.env.WHATSAPP_PROVIDER !== 'disabled',
    });
    const eligible = [
      channels.inApp && 'In-app notification',
      channels.email && 'Email',
      channels.whatsapp && 'WhatsApp',
    ].filter(Boolean);
    if (!eligible.length)
      return blocked(
        'NO_CONSENTED_CHANNEL',
        'The customer has switched off every reminder channel, so RentFlow will not send one.',
      );
    return {
      ready: {
        subject: `reservation:${doc._id}:reminder:${reminder}`,
        target: {
          type: 'reservation',
          id: String(doc._id),
          reference: doc.reference,
          label: `${doc.reference} · ${text(doc.customerSnapshot?.fullName, 60)}`,
        },
        params: {
          reservationId: String(doc._id),
          customerId: String(doc.customer),
          type: spec.type,
          dedupeKey: keys.at(-1),
          keys,
          data: { reference: doc.reference, manual: true, ...spec.data(extra) },
        },
        preview: {
          title: `${spec.label} for ${doc.reference}`,
          facts: [
            { label: 'Recipient', value: text(doc.customerSnapshot?.fullName, 80) },
            { label: 'Rental', value: doc.reference },
            { label: 'Status', value: statusLabel(status) },
            { label: 'Purpose', value: spec.purpose(doc, extra) },
            { label: 'Eligible channels', value: eligible.join(', ') },
          ],
          effects: [
            "Queues RentFlow's standard reminder; the existing notification pipeline (n8n) delivers it.",
            "The customer's channel choices, quiet hours, pacing and suppression rules apply. WhatsApp may wait until quiet hours end.",
            'Queued is not delivered: delivery status appears under Automation.',
          ],
          links: [reservationLink(doc), link('Delivery status', VENDOR_ROUTES.automation())],
        },
        baseline: await reminderState({ target: { reference: doc.reference }, params: { keys } }),
      },
    };
  },
  state: (proposal) => reminderState(proposal),
  async execute(proposal, ctx) {
    const p = proposal.params;
    const created = await recordEvent(null, {
      type: p.type,
      reservation: p.reservationId,
      customer: p.customerId,
      entity: { kind: 'reservation', id: p.reservationId },
      actorType: 'vendor',
      actor: ctx.user._id,
      data: p.data,
      dedupeKey: p.dedupeKey,
    });
    return {
      message: created
        ? `Reminder queued for ${p.data.reference}. RentFlow's notification pipeline delivers it under the usual rules; it is not delivered yet.`
        : `This reminder was already queued for ${p.data.reference}; it is not sent twice.`,
      queued: Boolean(created),
      links: [link('Delivery status', VENDOR_ROUTES.automation())],
    };
  },
  async recover(proposal) {
    const e = await BusinessEvent.exists({ dedupeKey: proposal.params.dedupeKey });
    return e
      ? { applied: true, result: { message: 'Reminder queued (not yet delivered).', queued: true } }
      : { applied: false };
  },
};
