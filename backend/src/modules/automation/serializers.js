import { maskEmail, maskPhone } from './phone.js';

const id = (value) => (value ? String(value._id ?? value) : null);

export function notificationView(n) {
  return {
    id: id(n._id),
    type: n.type,
    title: n.title,
    message: n.message,
    entity: n.entity?.kind
      ? { kind: n.entity.kind, id: id(n.entity.id), reference: n.entity.reference ?? null }
      : null,
    link: n.link,
    read: Boolean(n.readAt),
    readAt: n.readAt ?? null,
    createdAt: n.createdAt,
  };
}

/** Customer's own waitlist entry (no internal ids beyond its own). */
export function waitlistView(e) {
  return {
    id: id(e._id),
    status: e.status,
    startAt: e.startAt,
    endAt: e.endAt,
    items: e.demand.map((d) => ({ name: d.name, slug: d.slug, quantity: d.quantity })),
    packages: (e.packages ?? []).map((p) => ({ name: p.name, slug: p.slug, quantity: p.quantity })),
    selection: {
      items: (e.selection?.items ?? []).map((i) => ({
        equipment: i.equipment,
        quantity: i.quantity,
      })),
      packages: (e.selection?.packages ?? []).map((p) => ({
        package: p.package,
        quantity: p.quantity,
      })),
    },
    notifiedAt: e.notifiedAt ?? null,
    notifyCount: e.notifyCount ?? 0,
    fulfilledBy: e.fulfilledBy ?? null,
    // Batch A: null channels = follows the account's notification preferences.
    channels: e.channels
      ? { inApp: true, email: e.channels.email !== false, whatsapp: e.channels.whatsapp === true }
      : null,
    expiresAt: e.expiresAt ?? e.startAt,
    history: (e.history ?? []).map((h) => ({ status: h.status, at: h.at, note: h.note })),
    createdAt: e.createdAt,
  };
}

export function vendorWaitlistView(e) {
  return {
    ...waitlistView(e),
    customer: e.customer?.fullName
      ? { id: id(e.customer._id), fullName: e.customer.fullName }
      : { id: id(e.customer) },
    lastEvaluatedAt: e.lastEvaluatedAt ?? null,
  };
}

/** Delivery job for the vendor automation view: masked recipient, no secrets. */
/**
 * Delivery environment, including Phase 6 records that only had `mode`:
 * a legacy "live" written for an n8n delivery was never verified as live.
 */
function environmentOf(record, owner = record.owner) {
  if (record.environment) return record.environment;
  if (record.mode === 'captured') return 'captured';
  if (record.mode === 'live') return owner === 'n8n' ? 'unverified' : 'live';
  return null;
}

export function deliveryLabel(job) {
  if (job.status === 'uncertain') return 'uncertain';
  return environmentOf(job);
}

export function jobView(j, recipient) {
  return {
    id: id(j._id),
    template: j.template,
    channel: j.channel,
    status: j.status,
    owner: j.owner,
    recipient: recipient
      ? {
          id: id(recipient._id),
          name: recipient.fullName,
          address: j.channel === 'email' ? maskEmail(recipient.email) : maskPhone(recipient.phone),
        }
      : { id: id(j.recipient) },
    reservation: id(j.reservation),
    reference: j.vars?.reference ?? null,
    provider: j.provider,
    mechanism: j.mechanism ?? (j.mode ? j.owner : null),
    environment: environmentOf(j),
    // One label for people: captured | mock | live | unverified | uncertain.
    deliveryLabel: deliveryLabel(j),
    providerMessageId: j.providerMessageId,
    attemptCount: j.attemptCount,
    maxAttempts: j.maxAttempts,
    nextAttemptAt: ['pending', 'retry'].includes(j.status) ? j.nextAttemptAt : null,
    deliveredAt: j.deliveredAt,
    suppressedReason: j.suppressedReason || null,
    lastError: j.lastError?.code
      ? { code: j.lastError.code, message: j.lastError.message, retryable: j.lastError.retryable }
      : null,
    attempts: (j.attempts ?? []).map((a) => ({
      number: a.number,
      owner: a.owner,
      startedAt: a.startedAt,
      finishedAt: a.finishedAt,
      outcome: a.outcome,
      provider: a.provider,
      mechanism: a.mechanism ?? (a.mode ? a.owner : null),
      environment: environmentOf(a, a.owner),
      providerMessageId: a.providerMessageId,
      errorCode: a.errorCode,
      errorMessage: a.errorMessage,
    })),
    // Milestone A/E: verification and recovery messages are never resent by staff.
    security: j.origin === 'security',
    // Batch E: Flo WhatsApp replies (text never kept; never resent by staff).
    conversation: j.origin === 'conversation',
    canRetry:
      j.origin !== 'security' &&
      j.origin !== 'conversation' &&
      ['failed', 'uncertain'].includes(j.status),
    canResolve: j.status === 'uncertain',
    // Uncertain jobs may already have reached the recipient: resending needs confirmation.
    retryRequiresConfirmation: j.status === 'uncertain',
    manualRetries: (j.manualRetries ?? []).map((r) => ({
      by: id(r.by),
      at: r.at,
      previousStatus: r.previousStatus,
      decision: r.decision,
      acknowledgedPossibleDuplicate: r.acknowledgedPossibleDuplicate,
    })),
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

export function capturedView(c) {
  return {
    id: id(c._id),
    job: id(c.job),
    channel: c.channel,
    to: c.to,
    subject: c.subject,
    text: c.text,
    template: c.template,
    createdAt: c.createdAt,
  };
}

export function preferencesView(user) {
  const p = user.notificationPreferences ?? {};
  return {
    phone: user.phone ?? null,
    // Milestone C: WhatsApp is sent only to a confirmed number.
    phoneVerified: Boolean(user.phone && user.phoneVerifiedAt),
    phoneVerifiedAt: user.phone ? (user.phoneVerifiedAt ?? null) : null,
    notificationPreferences: {
      emailUpdates: p.emailUpdates !== false,
      emailReminders: p.emailReminders !== false,
      inAppReminders: p.inAppReminders !== false,
      whatsappOptIn: p.whatsappOptIn === true,
      whatsappOptInAt: p.whatsappOptInAt ?? null,
      whatsappReminders: p.whatsappReminders !== false,
      whatsappMarketing: p.whatsappMarketing === true,
      whatsappMarketingAt: p.whatsappMarketingAt ?? null,
    },
  };
}
