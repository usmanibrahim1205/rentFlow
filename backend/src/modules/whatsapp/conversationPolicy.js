import { op } from '../../utils/query.js';
import { NotificationJob } from '../automation/automation.models.js';
import { DeliverySuppression } from '../automation/n8n.models.js';
import { addressHash } from '../automation/providerPolicy.js';
import { openPayload } from '../accountSecurity/secrets.js';
import { User } from '../users/user.model.js';
import { WhatsappContact, WhatsappLink } from './whatsapp.models.js';

/**
 * The CONVERSATIONAL delivery policy for Flo's WhatsApp replies, kept apart from the
 * proactive notification policy so that either can change without weakening the other.
 *
 * Batch F, mode `conversational` (approved). A reply answers a message the customer has
 * just sent, so it is delivered at once, around the clock:
 *   - NO quiet hours, NO 30 s proactive interval, NO proactive 40/hour and 200/day caps, and
 *     NO per-recipient daily limit. Replies are not counted against those quotas, and
 *     notifications are not counted against the reply caps.
 *   - A SHARED transport gate (WHATSAPP_TRANSPORT_MIN_GAP_MS, default 2 s) is taken by every
 *     WhatsApp provider request, replies and notifications alike, so the two policies together
 *     never burst. The gate is atomic, reserved conservatively and settled from the reported
 *     send time, exactly like the proactive slot (n8nDelivery.js).
 *   - Circuit breakers, not conversation limits: FLO_WHATSAPP_REPLY_MAX_PER_HOUR /
 *     _PER_DAY (all replies) and _PER_CONTACT_HOUR (one chat). The defaults sit far above
 *     what the inbound AI quotas let a normal conversation produce, so they only stop loops
 *     and runaway sending.
 * Still applied, unchanged: the global pause and the channel switch; provider health; the
 * suppression list; the live-send gate; opt-out; account-link revalidation; dedup; the
 * refusal of a repeated checkpoint; and no automatic resend of an uncertain WAHA send.
 * Replies add rules of their own: a reply is cancelled when a newer message from the same
 * sender exists (it would answer an outdated question), when it is older than
 * FLO_WHATSAPP_REPLY_MAX_AGE_MINUTES, when the sender opted out, or (for replies with account
 * data) when the link that authorised them is no longer active. A reply is never sent while
 * an earlier reply of the same chat is still in flight (ordering).
 * What it does NOT do: an incoming message is never treated as consent to notifications or
 * marketing, and the account's notification preferences are not changed.
 */
export const CONVERSATION_POLICY = Object.freeze({
  mode: 'conversational',
  appliesQuietHours: false,
  appliesProactivePacing: false,
  appliesProactiveCaps: false,
  appliesRecipientLimit: false,
  sharedTransportGate: true,
  supersededByNewerMessage: true,
  orderedPerChat: true,
});

const DAY = 24 * 3600_000;

/** Messages written by people (Chatwoot) or for staff: never superseded by Flo's logic. */
export const HUMAN_KINDS = new Set(['agent', 'staff_alert']);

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
    // A person's reply (Chatwoot) and the administrator's alert are not answers to one
    // question: a newer customer message never makes them obsolete.
    if (contact.optedOutAt && c.kind !== 'staff_alert') return 'OPTED_OUT';
    if (
      CONVERSATION_POLICY.supersededByNewerMessage &&
      !HUMAN_KINDS.has(c.kind) &&
      (contact.latestSeq ?? 0) > c.seq
    ) {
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

const HOUR = 3600_000;

async function repliesSentSince(match, since) {
  const [row] = await NotificationJob.aggregate([
    {
      $match: {
        origin: 'conversation',
        channel: 'whatsapp',
        ...match,
        'attempts.providerCalledAt': { $gte: since },
      },
    },
    { $unwind: '$attempts' },
    { $match: { 'attempts.providerCalledAt': { $gte: since } } },
    { $count: 'n' },
  ]);
  return row?.n ?? 0;
}

/**
 * The conversational circuit breakers (never the proactive quotas). Returns
 * `{ reason, until }` when a reply must wait, or null. `job` may be omitted for the
 * shop-wide check only.
 */
export async function conversationCapBlock(env, job, now = new Date()) {
  const t = now.getTime();
  if ((await repliesSentSince({}, new Date(t - HOUR))) >= env.FLO_WHATSAPP_REPLY_MAX_PER_HOUR) {
    return { reason: 'REPLY_HOURLY_LIMIT', until: new Date(t + 5 * 60_000) };
  }
  if ((await repliesSentSince({}, new Date(t - DAY))) >= env.FLO_WHATSAPP_REPLY_MAX_PER_DAY) {
    return { reason: 'REPLY_DAILY_LIMIT', until: new Date(t + 30 * 60_000) };
  }
  const contact = job?.conversation?.contact;
  if (
    contact &&
    (await repliesSentSince(
      { 'conversation.contact': contact, _id: { $ne: job._id } },
      new Date(t - HOUR),
    )) >= env.FLO_WHATSAPP_REPLY_MAX_PER_CONTACT_HOUR
  ) {
    return { reason: 'REPLY_CONTACT_LIMIT', until: new Date(t + 5 * 60_000) };
  }
  return null;
}

/**
 * Ordering within one chat: a reply waits while an EARLIER reply of the same chat is between
 * claim and result (it may be being sent right now). Newer waiting replies supersede older
 * waiting ones when they are queued, so only in-flight replies can be overtaken here.
 */
export async function earlierReplyInFlight(job, now = new Date()) {
  const c = job.conversation;
  if (!c?.contact) return false;
  return Boolean(
    await NotificationJob.exists({
      origin: 'conversation',
      'conversation.contact': c.contact,
      _id: op({ $ne: job._id }),
      'conversation.seq': op({ $lte: c.seq }),
      status: 'processing',
      leaseUntil: op({ $gt: now }),
    }),
  );
}
