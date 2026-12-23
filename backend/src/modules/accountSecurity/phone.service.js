import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import {
  channelBlock,
  getDeliveryControl,
  providerHealthByChannel,
} from '../automation/control.js';
import { User } from '../users/user.model.js';
import { SecurityAuditEvent } from './accountSecurity.models.js';
import { audit, endChallenges, issueChallenge, verifyCode } from './challenges.js';

/**
 * Milestone C — WhatsApp phone verification (one-time code) and WhatsApp consent.
 *
 *  - A number is "confirmed" only by a code delivered to it over WhatsApp; RentFlow sends
 *    WhatsApp messages only to a confirmed number of a customer who opted in (planner.js).
 *  - Changing or removing the number clears the confirmation, withdraws WhatsApp consent and
 *    ends any outstanding code (the old number can no longer confirm anything).
 *  - Consent (transactional opt-in, and the separate marketing choice) is recorded with time and
 *    source in the security audit trail; it is independent of delivery suppression, which
 *    RentFlow applies on its own (bounces, blocks).
 *  - A code is only requested when WhatsApp can deliver it now: never in quiet hours, never while
 *    the channel is paused or switched off, never when nothing could send it. Pacing still
 *    applies at the send checkpoint, and a code that could arrive only after it expires is not
 *    sent at all (challenges.securityDeliveryBlock).
 */

export const CONSENT_ACTIONS = Object.freeze([
  'whatsapp_consent_granted',
  'whatsapp_consent_withdrawn',
  'whatsapp_marketing_changed',
  'phone_changed',
  'phone_verified',
]);

const normalisePhone = (value) => (value ? String(value).trim() : null);

/** "00:00" → "12:00 am". */
const clockTime = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

/** Why a WhatsApp code cannot be sent now (null = it can). */
export async function phoneCodeBlock(env, now = new Date()) {
  const control = await getDeliveryControl(env);
  if (control.deliveryOwner !== 'n8n' && env.WHATSAPP_PROVIDER === 'disabled') {
    return { code: 'WHATSAPP_UNAVAILABLE', message: 'WhatsApp messages are not available yet.' };
  }
  const block = channelBlock(control, 'whatsapp', {
    health: await providerHealthByChannel(now),
    now,
  });
  if (!block) return null;
  if (block.reason === 'QUIET_HOURS') {
    return {
      code: 'WHATSAPP_QUIET_HOURS',
      message: `WhatsApp codes are sent between ${clockTime(control.quietHours.end)} and ${clockTime(control.quietHours.start)} (Pakistan time). Try again then.`,
      retryAt: block.until ?? null,
    };
  }
  return {
    code: 'WHATSAPP_UNAVAILABLE',
    message: 'WhatsApp messages cannot be sent right now. Try again later.',
    retryAt: block.until ?? null,
  };
}

/** Sends a confirmation code to the user's current number (POST /users/me/phone/verification). */
export async function requestPhoneCode({ env, user, ip = null, notify = null }, now = new Date()) {
  const phone = normalisePhone(user.phone);
  if (!phone) {
    throw ApiError.validation([
      { location: 'body', path: 'phone', message: 'Add a mobile number first' },
    ]);
  }
  if (user.phoneVerifiedAt) {
    throw new ApiError(409, 'PHONE_ALREADY_VERIFIED', 'This number is already confirmed.');
  }
  const blocked = await phoneCodeBlock(env, now);
  if (blocked) {
    await audit(
      {
        user,
        action: 'phone_verification_throttled',
        outcome: 'failure',
        reason: blocked.code,
        channel: 'whatsapp',
        ip,
      },
      now,
    );
    throw new ApiError(409, blocked.code, blocked.message, { retryAt: blocked.retryAt ?? null });
  }
  try {
    const issued = await issueChallenge(
      { env, user, purpose: 'phone_verification', target: phone, notify },
      now,
    );
    await audit(
      {
        user,
        action: 'phone_verification_requested',
        channel: 'whatsapp',
        address: phone,
        ip,
        challenge: issued.challengeId,
      },
      now,
    );
    return issued;
  } catch (error) {
    if (error?.statusCode === 429) {
      await audit(
        {
          user,
          action: 'phone_verification_throttled',
          outcome: 'failure',
          reason: error.code,
          channel: 'whatsapp',
          ip,
        },
        now,
      );
    }
    throw error;
  }
}

/** Confirms the current number with a code (POST /users/me/phone/verify). */
export async function confirmPhone({ env, user, code, ip = null }, now = new Date()) {
  let challenge;
  try {
    challenge = await verifyCode({ env, user, purpose: 'phone_verification', code }, now);
  } catch (error) {
    await audit(
      {
        user,
        action: 'phone_verification_failed',
        outcome: 'failure',
        reason: error.code,
        channel: 'whatsapp',
        ip,
      },
      now,
    );
    throw error;
  }
  // The code proves the number it was sent to — and only while that is still the user's number.
  const updated = await User.findOneAndUpdate(
    { _id: user._id, phone: challenge.target },
    { $set: { phoneVerifiedAt: now } },
    { returnDocument: 'after' },
  );
  if (!updated) {
    await audit(
      {
        user,
        action: 'phone_verification_failed',
        outcome: 'failure',
        reason: 'PHONE_CHANGED',
        channel: 'whatsapp',
        ip,
      },
      now,
    );
    throw new ApiError(409, 'PHONE_CHANGED', 'Your number changed. Request a new code.');
  }
  await audit(
    {
      user,
      action: 'phone_verified',
      outcome: 'success',
      channel: 'whatsapp',
      address: challenge.target,
      ip,
      challenge: challenge._id,
    },
    now,
  );
  return updated;
}

/**
 * Applies a preferences change (PUT /me/preferences) with the Milestone C rules and records
 * every consent change. Mutates and saves `user`; returns it.
 */
export async function applyPreferences({ user, phone, prefs, ip = null }, now = new Date()) {
  const before = {
    phone: normalisePhone(user.phone),
    optIn: user.notificationPreferences?.whatsappOptIn === true,
    marketing: user.notificationPreferences?.whatsappMarketing === true,
  };
  const nextPhone = phone === undefined ? before.phone : normalisePhone(phone);
  const phoneChanged = nextPhone !== before.phone;
  if (prefs.whatsappOptIn === true && !nextPhone) {
    throw ApiError.validation([
      {
        location: 'body',
        path: 'phone',
        message: 'Add a mobile number to receive WhatsApp messages',
      },
    ]);
  }
  const current = user.notificationPreferences?.toObject?.() ?? {
    ...(user.notificationPreferences ?? {}),
  };
  const next = { ...current, ...prefs };
  if (phoneChanged) {
    user.phone = nextPhone;
    user.phoneVerifiedAt = null;
    // A new number needs fresh consent: earlier consent was given for the old one.
    if (before.optIn && prefs.whatsappOptIn !== true) next.whatsappOptIn = false;
    if (before.marketing && prefs.whatsappMarketing !== true) next.whatsappMarketing = false;
  }
  if (!nextPhone) {
    next.whatsappOptIn = false;
    next.whatsappMarketing = false;
  }
  // Marketing consent is a separate, optional choice that needs the transactional opt-in.
  if (!next.whatsappOptIn) next.whatsappMarketing = false;
  if (next.whatsappOptIn && (!before.optIn || phoneChanged)) next.whatsappOptInAt = now;
  if (!next.whatsappOptIn) next.whatsappOptInAt = null;
  if (next.whatsappMarketing !== before.marketing || (phoneChanged && next.whatsappMarketing))
    next.whatsappMarketingAt = next.whatsappMarketing ? now : null;
  user.notificationPreferences = next;
  await user.save();

  if (phoneChanged) {
    await endChallenges(
      { user: user._id, purpose: 'phone_verification' },
      'cancelled',
      'Phone number changed',
      now,
    );
    await audit(
      {
        user,
        action: 'phone_changed',
        outcome: 'success',
        reason: nextPhone ? 'changed' : 'removed',
        channel: 'whatsapp',
        address: nextPhone,
        ip,
      },
      now,
    );
  }
  const optIn = next.whatsappOptIn === true;
  if (optIn !== before.optIn || (phoneChanged && optIn)) {
    await audit(
      {
        user,
        action: optIn ? 'whatsapp_consent_granted' : 'whatsapp_consent_withdrawn',
        outcome: 'success',
        reason: phoneChanged ? (optIn ? 'new number' : 'number changed') : 'preferences',
        channel: 'whatsapp',
        address: nextPhone,
        ip,
      },
      now,
    );
  }
  if ((next.whatsappMarketing === true) !== before.marketing) {
    await audit(
      {
        user,
        action: 'whatsapp_marketing_changed',
        outcome: 'success',
        reason: next.whatsappMarketing ? 'granted' : 'withdrawn',
        channel: 'whatsapp',
        address: nextPhone,
        ip,
      },
      now,
    );
  }
  return user;
}

/** The user's own consent and number history (newest first), without any hashes. */
export async function consentHistory(user, { limit = 50 } = {}) {
  const rows = await SecurityAuditEvent.find({
    user: user._id,
    action: op({ $in: CONSENT_ACTIONS }),
  })
    .sort({ at: -1, _id: -1 })
    .limit(limit)
    .lean();
  const label = {
    whatsapp_consent_granted: 'WhatsApp updates switched on',
    whatsapp_consent_withdrawn: 'WhatsApp updates switched off',
    whatsapp_marketing_changed: 'WhatsApp offers preference changed',
    phone_changed: 'Mobile number changed',
    phone_verified: 'Mobile number confirmed',
  };
  return rows.map((r) => ({
    id: String(r._id),
    action: r.action,
    label: label[r.action],
    detail: r.reason ?? null,
    at: r.at,
  }));
}
