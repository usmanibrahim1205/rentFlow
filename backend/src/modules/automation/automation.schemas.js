import { z } from 'zod';
import { objectId } from '../inventory/inventory.schemas.js';
import { selectionRules, selectionShape } from '../reservations/reservation.schemas.js';
import { JOB_STATUSES, WAITLIST_STATUSES } from './automation.models.js';
import { normalizePhone } from './phone.js';

const param = (schema) => z.preprocess((value) => (value === '' ? undefined : value), schema);
const page = param(z.coerce.number().int().min(1).max(10_000).default(1));
const limit = (max, fallback) => param(z.coerce.number().int().min(1).max(max).default(fallback));

export const idParams = z.object({ id: objectId('id') });

export const notificationListQuery = z.object({
  unread: param(z.enum(['true', 'false']).optional()),
  page,
  limit: limit(50, 20),
});

/** Phone is normalised to E.164 (see phone.js); null/'' removes it. */
const phoneSchema = z.union([z.string().max(40), z.null()]).transform((value, ctx) => {
  if (value === null || value.trim() === '') return null;
  const normalised = normalizePhone(value);
  if (!normalised) {
    ctx.addIssue({
      code: 'custom',
      message: 'Use a mobile number like 03001234567 or +923001234567',
    });
    return z.NEVER;
  }
  return normalised;
});

export const preferencesSchema = z.strictObject({
  phone: phoneSchema.optional(),
  notificationPreferences: z
    .strictObject({
      emailUpdates: z.boolean(),
      emailReminders: z.boolean(),
      inAppReminders: z.boolean(),
      whatsappOptIn: z.boolean(),
      whatsappReminders: z.boolean(),
      whatsappMarketing: z.boolean(),
    })
    .partial()
    .default({}),
});

/**
 * Availability alert (Batch A): the selection and period, plus the external channels the
 * customer wants for this alert. In-app is always included; email / WhatsApp still need
 * the account's consent and a verified number when a message is actually sent. Without
 * `channels` the alert follows the account's preferences, exactly as before Batch A.
 */
export const waitlistJoinSchema = z
  .strictObject({
    ...selectionShape,
    channels: z
      .strictObject({ email: z.boolean().default(true), whatsapp: z.boolean().default(false) })
      .optional(),
  })
  .superRefine(selectionRules);

export const waitlistListQuery = z.object({
  status: param(z.enum([...WAITLIST_STATUSES, 'active', 'all']).default('all')),
  page,
  limit: limit(50, 10),
});

export const jobListQuery = z.object({
  status: param(z.enum([...JOB_STATUSES, 'all', 'attention']).default('all')),
  channel: param(z.enum(['email', 'whatsapp']).optional()),
  page,
  limit: limit(100, 20),
});

export const capturedListQuery = z.object({ page, limit: limit(100, 20) });

const hours = z.number().int().min(1).max(168);
export const automationSettingsSchema = z.strictObject({
  version: z.number().int().min(1),
  reminders: z
    .strictObject({
      pickupReminders: z.boolean(),
      pickupHoursBefore: hours,
      returnReminders: z.boolean(),
      returnHoursBefore: hours,
      overdueReminders: z.boolean(),
      overdueRepeatHours: hours,
      missedPickupAlerts: z.boolean(),
      missedPickupMinutes: z.number().int().min(5).max(1440),
      settlementReminders: z.boolean(),
      settlementRepeatHours: hours,
      maxDelayMinutes: z.number().int().min(5).max(1440),
    })
    .partial()
    .default({}),
  waitlist: z
    .strictObject({
      cooldownHours: hours,
      maxNotificationsPerRun: z.number().int().min(1).max(500),
    })
    .partial()
    .default({}),
});

// ---- n8n integration ------------------------------------------------------------------

export const n8nClaimSchema = z
  .strictObject({
    // Batch F closure: up to 50 requested; RentFlow clamps to N8N_CLAIM_MAX_BATCH and the
    // channel's remaining hourly/daily budget.
    limit: z.number().int().min(1).max(50).default(5),
    channels: z
      .array(z.enum(['email', 'whatsapp']))
      .max(2)
      .optional(),
    templates: z
      .array(z.string().regex(/^[a-z_]{3,60}$/))
      .max(40)
      .optional(),
    // Phase 1: only the messages a dispatched event produced.
    eventId: objectId('eventId').optional(),
    // Phase 2: `dispatch` = only jobs created by /dispatch (rendered by n8n, checkpointed);
    // the env-free workflows never receive legacy jobs that RentFlow pre-rendered.
    origin: z.enum(['dispatch', 'security', 'conversation']).optional(),
    // Batch F: event-driven delivery of one Flo reply (F1). Only with origin `conversation`.
    jobId: objectId('jobId').optional(),
  })
  .refine((body) => !body.jobId || body.origin === 'conversation', {
    message: 'jobId is only accepted with origin "conversation"',
    path: ['jobId'],
  });

const shortId = (max = 100) =>
  z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,100}$/)
    .max(max);
const claimToken = z.string().min(20).max(100);
const channelList = z
  .array(z.enum(['email', 'whatsapp']))
  .max(2)
  .refine((list) => new Set(list).size === list.length, 'Channels must not repeat');

export const n8nResultSchema = z.strictObject({
  claimToken,
  // `deferred` (Phase 1): certainly not sent, try later (e.g. WhatsApp session offline).
  outcome: z.enum(['delivered', 'retryable', 'permanent', 'uncertain', 'deferred']),
  provider: z
    .string()
    .regex(/^[a-z0-9_-]{2,40}$/)
    .default('n8n'),
  providerMessageId: z.string().max(200).nullable().optional(),
  errorCode: z.string().max(80).nullable().optional(),
  errorMessage: z.string().max(300).nullable().optional(),
  // What the endpoint n8n called really was, as declared by the operator
  // (RENTFLOW_DELIVERY_ENVIRONMENT). Missing → "unverified".
  environment: z.enum(['mock', 'live', 'unverified']).default('unverified'),
  providerHost: z.string().max(253).nullable().optional(),
  // Provider Retry-After for a retryable result (Phase 10B); capped at 1 h by the worker.
  retryAfterMs: z.number().int().min(0).max(86_400_000).nullable().optional(),
  // Phase 1: the provider template n8n rendered, its version, and the n8n execution.
  templateId: shortId().nullable().optional(),
  templateVersion: shortId(40).nullable().optional(),
  executionId: shortId().nullable().optional(),
  // Phase 2B: when n8n started the provider request (immediately before its HTTP node).
  sendAttemptAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

// ---- n8n integration: automation Phase 1 ---------------------------------------------------

export const n8nEventClaimSchema = z.strictObject({
  limit: z.number().int().min(1).max(20).default(10),
  types: z
    .array(z.string().regex(/^[a-z_]+\.[a-z_]+$/))
    .max(40)
    .optional(),
});

// Phase 2B: W1 forwards the push's single-use JWT so RentFlow verifies it and consumes its jti.
export const n8nEventClaimOneSchema = z.strictObject({
  pushToken: z
    .string()
    .max(2048)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    .optional(),
});

export const n8nDispatchSchema = z
  .strictObject({
    claimToken,
    template: z
      .string()
      .regex(/^[a-z_]{3,60}$/)
      .nullable()
      .default(null),
    templateVersion: shortId(40).nullable().default(null),
    channels: channelList,
  })
  .refine((body) => body.channels.length === 0 || body.template, {
    message: 'A template is required when channels are given',
    path: ['template'],
  });

export const n8nCheckpointSchema = z.strictObject({
  claimToken,
  provider: z.enum(['brevo', 'waha']),
  executionId: shortId().nullable().optional(),
  // Phase 4: whether n8n is about to call the REAL provider (`live`) or the local
  // simulator. RentFlow allows `live` only for e-mail, only when N8N_LIVE_EMAIL_ENABLED
  // is on, and only to an authorised test recipient.
  mode: z.enum(['simulated', 'live']).default('simulated'),
});

// Already normalised by n8n from Brevo webhook events / WAHA message.ack.
export const n8nReceiptSchema = z.strictObject({
  provider: z.enum(['brevo', 'waha']),
  providerMessageId: z.string().min(1).max(200),
  status: z.enum([
    'accepted',
    'sent',
    'deferred',
    'soft_bounce',
    'delivered',
    'read',
    'hard_bounce',
    'invalid',
    'blocked',
    'spam',
    'unsubscribed',
    'failed',
  ]),
  providerEvent: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,60}$/)
    .optional(),
  providerEventId: shortId(200).optional(),
  occurredAt: z.iso.datetime({ offset: true }),
});

export const n8nHealthSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('provider'),
    name: z.enum(['brevo', 'waha']),
    channel: z.enum(['email', 'whatsapp']),
    state: z.enum(['healthy', 'degraded', 'unavailable', 'unknown']),
    detail: z.string().max(300).optional(),
    checkedAt: z.iso.datetime({ offset: true }),
    quota: z
      .strictObject({
        remaining: z.number().int().min(0).nullable(),
        limit: z.number().int().min(0).nullable(),
      })
      .optional(),
    executionId: shortId().optional(),
  }),
  z.strictObject({
    kind: z.literal('workflow'),
    name: z.string().regex(/^[a-z0-9-]{2,60}$/),
    state: z.enum(['healthy', 'degraded', 'unavailable', 'unknown']).default('healthy'),
    detail: z.string().max(300).optional(),
    checkedAt: z.iso.datetime({ offset: true }),
    executionId: shortId().optional(),
  }),
]);

export const n8nWorkflowErrorSchema = z.strictObject({
  workflow: z.string().regex(/^[a-z0-9-]{2,60}$/),
  executionId: shortId().optional(),
  node: z.string().max(100).optional(),
  severity: z.enum(['error', 'warning']).default('error'),
  message: z.string().min(1).max(2000),
  occurredAt: z.iso.datetime({ offset: true }),
});

/** Vendor retry of a failed/uncertain job; uncertain jobs need explicit confirmation. */
export const retryJobSchema = z.strictObject({
  confirmPossibleDuplicate: z.boolean().optional(),
});

// ---- Milestone E: vendor automation console ----
export const resolveJobSchema = z.strictObject({
  // received: the recipient confirmed it arrived; not_received: close it without resending.
  resolution: z.enum(['received', 'not_received']),
});
export const pauseSchema = z.strictObject({
  channel: z.enum(['all', 'email', 'whatsapp']),
  paused: z.boolean(),
  reason: z.string().trim().max(200).optional(),
});
export const suppressionListQuery = z.object({
  channel: param(z.enum(['email', 'whatsapp']).optional()),
  page,
  limit: limit(100, 25),
});
export const auditListQuery = z.object({
  kind: param(z.enum(['control', 'security']).default('control')),
  page,
  limit: limit(100, 25),
});
