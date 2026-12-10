import { op } from '../../utils/query.js';
import { NotificationJob } from '../automation/automation.models.js';
import { DeliverySuppression } from '../automation/n8n.models.js';
import { addressHash } from '../automation/providerPolicy.js';
import { openPayload } from '../accountSecurity/secrets.js';
import { User } from '../users/user.model.js';
import { WhatsappContact, WhatsappLink } from './whatsapp.models.js';

/**
 * Batch E — the CONVERSATIONAL delivery policy for Flo's WhatsApp replies, kept apart from
 * the proactive notification policy so that either can change without weakening the other.
 *
 * Mode `inherit_proactive_limits` (the only mode until a conversational policy is approved):
 * every safety rule of proactive WhatsApp notifications still applies to replies, because
 * replies use the same claim and pre-send checkpoint:
 *   - quiet hours 21:00–09:00 PKT (a reply waits until 09:00),
 *   - the atomic ≥ 30 s gap between any two WhatsApp sends, 40 per hour, 200 per day,
 *   - pause, channel switch, provider health, suppression list, the live-send gate,
 *   - no automatic resend of an uncertain WAHA send,
 *   - the per-recipient daily limit (`recipientLimits.whatsapp.perDay`), counted per
 *     ADDRESS here because a public sender has no account.
 * Replies add stricter rules of their own: a reply is cancelled when a newer message from
 * the same sender exists (it would answer an outdated question), when it is older than
 * FLO_WHATSAPP_REPLY_MAX_AGE_MINUTES, when the sender opted out, or — for replies with
 * account data — when the link that authorised them is no longer active.
 * What it does NOT do: an incoming message is never treated as consent to notifications or
 * marketing, and the account's notification preferences are not changed.
 */
export const CONVERSATION_POLICY = Object.freeze({
  mode: 'inherit_proactive_limits',
  appliesQuietHours: true,
  appliesPacing: true,
  appliesChannelCaps: true,
  appliesRecipientLimit: true,
  recipientLimitKey: 'address',
  supersededByNewerMessage: true,
});

const DAY = 24 * 3600_000;

/** Why a conversation reply must not be sent (now), or null. */
export async function conversationBlock(job, now = new Date()) {
  const c = job.conversation;
  if (!c?.contact) return 'CONVERSATION_MISSING';
  if (c.expiresAt && new Date(c.expiresAt) <= now) return 'REPLY_EXPIRED';
  const contact = await WhatsappContact.findById(c.contact, {
    status: 1,
    latestSeq: 1,
    optedOutAt: 1,
    reactivatedAt: 1,
  }).lean();
  if (!contact) return 'CONTACT_GONE';
  if (contact.status !== 'active') return 'CONTACT_BLOCKED';
  if (c.kind === 'optout_confirmation') {
    // The confirmation of STOP is the one message sent to an opted-out sender; a later
    // START makes it pointless.
    if (contact.reactivatedAt && new Date(contact.reactivatedAt) > new Date(job.createdAt)) {
      return 'SUPERSEDED';
    }
  } else {
    if (contact.optedOutAt) return 'OPTED_OUT';
    if (CONVERSATION_POLICY.supersededByNewerMessage && (contact.latestSeq ?? 0) > c.seq) {
      return 'SUPERSEDED';
    }
  }
  if (c.private) {
    const link = c.link
      ? await WhatsappLink.findOne(
          { _id: c.link, status: 'active', expiresAt: op({ $gt: now }) },
          { user: 1 },
        ).lean()
      : null;
    if (!link || String(link.user) !== String(job.recipient)) return 'LINK_NO_LONGER_ACTIVE';
    const user = await User.findById(job.recipient, { status: 1 }).lean();
    if (!user || user.status !== 'active') return 'ACCOUNT_NOT_ACTIVE';
  }
  return null;
}

/** Address and text of a conversation reply (from its sealed payload), or a reason to suppress. */
export async function prepareConversationMessage(job, env, { control } = {}) {
  if (control?.channels?.whatsapp?.enabled === false) {
    return { suppress: 'The whatsapp channel is switched off' };
  }
  const sealed = await NotificationJob.findById(job._id, { secret: 1 }).select('+secret').lean();
  const payload = openPayload(env, sealed?.secret);
  if (!payload?.to || !payload?.text) return { suppress: 'CONVERSATION_PAYLOAD_UNAVAILABLE' };
  const hash = addressHash('whatsapp', payload.to);
  if (await DeliverySuppression.exists({ channel: 'whatsapp', addressHash: hash })) {
    return { suppress: 'The address is on the suppression list (blocked or invalid)' };
  }
  const user = job.recipient
    ? await User.findById(job.recipient, { fullName: 1, status: 1 }).lean()
    : null;
  return {
    user,
    conversation: true,
    payload: { text: payload.text },
    addressHash: hash,
    message: {
      to: payload.to,
      text: payload.text,
      redacted: 'Flo WhatsApp reply — the text is not kept in delivery records.',
    },
  };
}

/** Per-address daily limit for a conversation reply: when it may next be sent, or null. */
export async function conversationRecipientLimitUntil(control, job, hash, now = new Date()) {
  const perDay = control.recipientLimits?.whatsapp?.perDay;
  if (!perDay || !hash) return null;
  const since = new Date(now.getTime() - DAY);
  const rows = await NotificationJob.aggregate([
    {
      $match: {
        channel: 'whatsapp',
        _id: { $ne: job._id },
        'attempts.addressHash': hash,
        'attempts.providerCalledAt': { $gte: since },
      },
    },
    { $unwind: '$attempts' },
    {
      $match: { 'attempts.addressHash': hash, 'attempts.providerCalledAt': { $gte: since } },
    },
    { $sort: { 'attempts.providerCalledAt': 1 } },
    { $project: { at: '$attempts.providerCalledAt' } },
  ]);
  if (rows.length < perDay) return null;
  return new Date(new Date(rows[rows.length - perDay].at).getTime() + DAY);
}
