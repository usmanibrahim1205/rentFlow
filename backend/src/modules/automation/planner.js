import { createHash } from 'node:crypto';
import { Reservation } from '../reservations/reservation.model.js';
import { User } from '../users/user.model.js';
import { Notification, NotificationJob, WaitlistEntry } from './automation.models.js';
import { isReminderTemplate, paymentFlags, render } from './templates.js';

/**
 * Event → notifications. For every event the planner decides (in Express):
 * which templates apply, who receives them (the reservation's customer, or
 * every active vendor), which channels the customer consented to, and the
 * template variables. It then writes in-app notifications and outbox jobs
 * with unique keys, so planning the same event twice creates nothing new.
 */

const ROUTES = {
  'reservation.created': { customer: 'reservation_received', vendor: 'vendor_new_reservation' },
  'reservation.confirmed': { customer: 'reservation_confirmed' },
  'reservation.rejected': { customer: 'reservation_rejected' },
  'reservation.cancelled': { customer: 'reservation_cancelled' },
  'reservation.expired': { customer: 'hold_expired' },
  'reservation.affected': { vendor: 'vendor_affected_reservation' },
  'rental.ready': { customer: 'ready_for_pickup' },
  'rental.checked_out': { customer: 'checkout_confirmation' },
  'rental.extended': { customer: 'extension_confirmation' },
  'rental.overdue': { customer: 'overdue_reminder', vendor: 'vendor_overdue' },
  'rental.missed_pickup': { vendor: 'vendor_missed_pickup' },
  'rental.unit_returned': { customer: 'return_acknowledgement' },
  'rental.returned': { customer: 'return_acknowledgement' },
  'rental.completed': { customer: 'rental_completed' },
  'rental.settled': { customer: 'rental_settled' },
  'rental.unit_lost': { customer: 'unit_lost_recorded', vendor: 'vendor_unit_lost' },
  'rental.overdue_escalated': { customer: 'overdue_escalated', vendor: 'vendor_overdue_escalated' },
  'extension.payment_due': { customer: 'extension_payment_due' },
  'extension.expired': { customer: 'extension_expired' },
  'payment.balance_verified': { customer: 'balance_payment_verified' },
  'payment.receipt_missing': { customer: 'payment_receipt_missing' },
  'payment.deadline_near': { customer: 'payment_deadline_near' },
  'refund.due': { customer: 'refund_due', vendor: 'vendor_refund_due' },
  'review.requested': { customer: 'review_request', channels: ['email'] },
  'attention.substitution_needed': { vendor: 'vendor_substitution_needed' },
  // Batch B. Approval is `rental.extended` (extension_confirmation, unchanged).
  'extension.requested': { vendor: 'vendor_extension_request' },
  'extension.revised': { customer: 'extension_revised' },
  'extension.rejected': { customer: 'extension_rejected' },
  // In-app and e-mail only: WhatsApp document delivery is a later batch.
  'document.issued': { customer: 'document_issued', channels: ['email'] },
  // Batch C. Review events are in-app only. An unread shop message may also reach the
  // customer by e-mail, once per read episode, after a delay, and only if still unread
  // when it is sent (suppressionReason); never WhatsApp, never the message text.
  'review.created': { vendor: 'vendor_new_review' },
  'review.responded': { customer: 'review_response', inAppOnly: true },
  'message.inquiry': { vendor: 'vendor_new_inquiry' },
  'message.unread': { customer: 'message_unread', channels: ['email'], delayMinutes: 15 },
  'message.vendor_unread': { vendor: 'vendor_message_unread' },
  'inspection.failed': { vendor: 'vendor_inspection_failed' },
  'maintenance.opened': { vendor: 'vendor_maintenance' },
  'payment.recorded': { customer: 'payment_received' },
  // The customer hears it from reservation_confirmed (and the receipt document); the shop here.
  'payment.verified': { vendor: 'vendor_payment_verified' },
  'payment.correction_requested': { customer: 'payment_correction_requested' },
  'payment.refund_due': { customer: 'payment_refund_due' },
  'payment.refunded': { customer: 'payment_refunded' },
  'charges.approved': { customer: 'charges_approved' },
  'deposit.settled': { customer: 'deposit_settled' },
  'reminder.pickup': {
    customer: 'pickup_reminder',
    vendorIf: ['needsPreparation', 'vendor_preparation_due'],
  },
  'reminder.return': { customer: 'return_reminder' },
  'reminder.overdue': { customer: 'overdue_reminder' },
  'reminder.settlement': { customer: 'payment_reminder' },
  'reminder.vendor_settlement': { vendor: 'vendor_settlement_due' },
  'waitlist.available': { customer: 'waitlist_available' },
  'automation.delivery_failures': { vendor: 'vendor_delivery_failures' },
  // Support requests: in-app only (no email/WhatsApp jobs).
  'support.issue_created': { vendor: 'vendor_support_issue' },
  'support.issue_responded': { customer: 'support_response', inAppOnly: true },
  'support.issue_status_changed': { customer: 'support_status', inAppOnly: true },
  // Recorded for audit only (Batch B): extension.withdrawn, handover.verified.
  // Recorded for audit / waitlist triggers only: rental.preparing,
  // reservation.reassigned, inspection.passed, maintenance.completed,
  // inventory.available (Batch A availability alerts).
};

/** Events after which availability may have improved (waitlist evaluation). */
export const AVAILABILITY_EVENTS = new Set([
  'reservation.cancelled',
  'reservation.rejected',
  'reservation.expired',
  'reservation.reassigned',
  'inspection.passed',
  'maintenance.completed',
  'inventory.available',
]);

/**
 * Event types that can produce an external (email / WhatsApp) customer message,
 * and the templates n8n may use for each. RentFlow refuses a /dispatch whose
 * template does not belong to the event (automation Phase 1).
 */
/** An event recorded for audit whose customer message another event already covers. */
export const customerSilenced = (event) => event?.data?.notifyCustomer === false;

export function externalTemplatesFor(type) {
  const route = ROUTES[type];
  return route?.customer && !route.inAppOnly ? [route.customer] : [];
}
export const hasExternalRoute = (type) => externalTemplatesFor(type).length > 0;
/** External channels an event may use (Batch B: documents are e-mail only). */
export const externalChannelsFor = (type) => ROUTES[type]?.channels ?? ['email', 'whatsapp'];
/** Batch C: how long an external message for this event waits before its first attempt. */
export const externalDelayMsFor = (type) => (ROUTES[type]?.delayMinutes ?? 0) * 60_000;

const equipmentSummary = (items) =>
  items.map((item) => `${item.quantity} × ${item.equipmentName}`).join(', ');

export const stableKey = (...parts) =>
  createHash('sha256').update(parts.map(String).join('|')).digest('hex').slice(0, 40);

export async function variablesFor(event) {
  const vars = { ...(event.data ?? {}) };
  if (event.reservation) {
    const doc = await Reservation.findById(event.reservation, {
      reference: 1,
      startAt: 1,
      endAt: 1,
      items: 1,
      customer: 1,
      status: 1,
      holdExpiresAt: 1,
      payment: 1,
    }).lean();
    if (doc) {
      Object.assign(vars, {
        reservationId: String(doc._id),
        reference: doc.reference,
        startAt: doc.startAt,
        endAt: doc.endAt,
        equipment: equipmentSummary(doc.items),
        // Only meaningful while the request is pending (reservation_received).
        ...(doc.status === 'pending_confirmation' &&
          doc.holdExpiresAt && { holdExpiresAt: doc.holdExpiresAt }),
        // Prepaid checkout: what the "received" message asks the customer to do.
        ...(doc.payment && {
          paymentMode: doc.payment.mode,
          advancePayable: doc.payment.advanceRequired,
          confirmedVia: doc.payment.confirmedVia ?? null,
        }),
        ...(event.data ?? {}),
      });
      // Plain flags, so n8n's catalogue (truthy conditions only) words messages like RentFlow.
      Object.assign(vars, paymentFlags(vars));
      return { vars, customerId: doc.customer };
    }
  }
  if (event.entity?.kind === 'waitlist') {
    const entry = await WaitlistEntry.findById(event.entity.id).lean();
    if (entry) {
      Object.assign(vars, {
        waitlistId: String(entry._id),
        startAt: entry.startAt,
        endAt: entry.endAt,
        equipment: entry.demand.map((d) => `${d.quantity} × ${d.name}`).join(', '),
        ...(entry.packages?.length && {
          packages: entry.packages
            .map(({ name }) => name)
            .filter(Boolean)
            .join(', '),
        }),
      });
      return { vars, customerId: entry.customer };
    }
  }
  return { vars, customerId: event.customer };
}

/** Channels a customer receives for a template, from preferences and configuration. */
export function customerChannels(user, template, { emailEnabled, whatsappEnabled }) {
  const prefs = user.notificationPreferences ?? {};
  const reminder = isReminderTemplate(template);
  return {
    inApp: !reminder || prefs.inAppReminders !== false,
    email:
      emailEnabled &&
      user.status === 'active' &&
      (reminder ? prefs.emailReminders !== false : prefs.emailUpdates !== false),
    whatsapp:
      whatsappEnabled &&
      user.status === 'active' &&
      prefs.whatsappOptIn === true &&
      Boolean(user.phone) &&
      // Milestone C: only a number confirmed with a WhatsApp code receives messages.
      Boolean(user.phoneVerifiedAt) &&
      (!reminder || prefs.whatsappReminders !== false),
  };
}

async function insertIgnoringDuplicates(Model, docs) {
  if (docs.length === 0) return 0;
  try {
    const result = await Model.insertMany(docs, { ordered: false });
    return result.length;
  } catch (error) {
    // Unique keys: whatever was already planned is skipped, the rest inserted.
    if (error?.code === 11000 || error?.writeErrors?.every?.((e) => e.code === 11000)) {
      return error.insertedDocs?.length ?? error.result?.insertedCount ?? 0;
    }
    throw error;
  }
}

/**
 * Plans everything for one event. Safe to call repeatedly for the same event
 * (crash recovery, two workers): unique keys make it a no-op the second time.
 */
export async function planEvent(event, { env, owner = env.DELIVERY_OWNER, external = true }) {
  const route = ROUTES[event.type];
  if (!route) return { notifications: 0, jobs: 0 };
  const { vars, customerId } = await variablesFor(event);
  const notifications = [];
  const jobs = [];
  const now = new Date();
  const appBaseUrl = env.APP_BASE_URL;
  const entity = {
    kind: event.entity?.kind ?? (event.reservation ? 'reservation' : null),
    id: event.entity?.id ?? event.reservation ?? null,
    reference: vars.reference ?? null,
  };

  if (route.customer && customerId && !customerSilenced(event)) {
    const user = await User.findById(customerId).lean();
    if (user && user.role === 'customer') {
      const channels = customerChannels(user, route.customer, {
        emailEnabled: env.EMAIL_PROVIDER !== 'disabled',
        whatsappEnabled: env.WHATSAPP_PROVIDER !== 'disabled',
      });
      // Batch A: an availability alert narrows the external channels to those the
      // customer chose for it (consent above still applies; in-app is always on).
      if (event.entity?.kind === 'waitlist' && event.entity.id) {
        const entry = await WaitlistEntry.findById(event.entity.id, { channels: 1 }).lean();
        if (entry?.channels) {
          channels.email = channels.email && entry.channels.email !== false;
          channels.whatsapp = channels.whatsapp && entry.channels.whatsapp === true;
        }
      }
      const content = render(route.customer, vars, { recipientName: user.fullName, appBaseUrl });
      if (channels.inApp) {
        notifications.push({
          recipient: user._id,
          audience: 'customer',
          type: route.customer,
          title: content.title,
          message: content.message,
          entity,
          link: content.link,
          dedupeKey: `event:${event._id}`,
        });
      }
      for (const channel of ['email', 'whatsapp']) {
        // With n8n event routing, external messages are decided by n8n (/dispatch).
        if (!external || !channels[channel] || route.inAppOnly) continue;
        if (route.channels && !route.channels.includes(channel)) continue;
        const jobKey = `${event._id}:${channel}:${user._id}`;
        const sendAfter = new Date(now.getTime() + externalDelayMsFor(event.type));
        jobs.push({
          jobKey,
          event: event._id,
          template: route.customer,
          channel,
          recipient: user._id,
          reservation: event.reservation ?? null,
          waitlistEntry: event.entity?.kind === 'waitlist' ? event.entity.id : null,
          vars,
          owner,
          status: 'pending',
          notBefore: sendAfter,
          nextAttemptAt: sendAfter,
          idempotencyKey: `rentflow-${stableKey(jobKey)}`,
        });
      }
    }
  }

  const vendorTemplate =
    route.vendor ?? (route.vendorIf && vars[route.vendorIf[0]] ? route.vendorIf[1] : null);
  if (vendorTemplate) {
    const vendors = await User.find({ role: 'vendor', status: 'active' }, { fullName: 1 }).lean();
    for (const vendor of vendors) {
      const content = render(vendorTemplate, vars, { recipientName: vendor.fullName, appBaseUrl });
      notifications.push({
        recipient: vendor._id,
        audience: 'vendor',
        type: vendorTemplate,
        title: content.title,
        message: content.message,
        entity,
        link: content.link,
        dedupeKey: `event:${event._id}:vendor`,
      });
    }
  }

  return {
    notifications: await insertIgnoringDuplicates(Notification, notifications),
    jobs: await insertIgnoringDuplicates(NotificationJob, jobs),
  };
}
