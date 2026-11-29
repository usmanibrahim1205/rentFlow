import { z } from 'zod';
import { objectId } from '../inventory/inventory.schemas.js';
import { quoteRequestSchema } from '../reservations/reservation.schemas.js';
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
    })
    .partial()
    .default({}),
});

export const waitlistJoinSchema = quoteRequestSchema;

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

export const n8nClaimSchema = z.strictObject({
  limit: z.number().int().min(1).max(20).default(5),
  channels: z
    .array(z.enum(['email', 'whatsapp']))
    .max(2)
    .optional(),
  templates: z
    .array(z.string().regex(/^[a-z_]{3,60}$/))
    .max(40)
    .optional(),
});

export const n8nResultSchema = z.strictObject({
  claimToken: z.string().min(20).max(100),
  outcome: z.enum(['delivered', 'retryable', 'permanent', 'uncertain']),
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
});

/** Vendor retry of a failed/uncertain job; uncertain jobs need explicit confirmation. */
export const retryJobSchema = z.strictObject({
  confirmPossibleDuplicate: z.boolean().optional(),
});
