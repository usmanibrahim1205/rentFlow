import { ApiError } from '../../utils/ApiError.js';
import { User } from '../users/user.model.js';
import { BusinessEvent, NotificationJob } from './automation.models.js';
import { getDeliveryControl, RECIPIENT_VERIFICATION_AVAILABLE } from './control.js';
import {
  customerChannels,
  externalChannelsFor,
  externalDelayMsFor,
  externalTemplatesFor,
  stableKey,
  variablesFor,
  customerSilenced,
} from './planner.js';
import { addressOf, isSuppressedAddress, suppressionReason } from './worker.js';

/**
 * POST /integrations/n8n/events/:id/dispatch — n8n's routing decision for one
 * claimed event ("send template T on channels C"). n8n chooses the template
 * and channels from its routing table; RentFlow alone decides who receives
 * them and whether they may:
 *
 *  - the claim must be current (token, not expired) and routing must be n8n;
 *  - the template must belong to the event type (no arbitrary messages);
 *  - the recipient is the event's own customer — n8n cannot name one;
 *  - consent and preferences, channel switches, the dispatch audience
 *    (allowlist until recipient verification exists), the suppression list,
 *    and the message's relevance (cancelled, rescheduled, extended…) are checked.
 *
 * Messages are created with the same unique key as RentFlow's planner
 * (event:channel:recipient), so repeating a dispatch — or racing a second
 * execution — creates nothing new. Nothing is sent here: n8n claims the
 * messages afterwards through /jobs/claim.
 */

/** Why the dispatch audience excludes this customer (null = included). */
export function audienceBlock(control, channel, user) {
  const settings = control.channels?.[channel] ?? {};
  if ((settings.audience ?? 'allowlist') === 'allowlist') {
    return (settings.allowlist ?? []).some((id) => String(id) === String(user._id))
      ? null
      : 'NOT_ALLOWLISTED';
  }
  // `verified` (Milestones A/C): only addresses whose ownership was proven by a completed
  // challenge. The phone must be the verified one (a changed number is unverified again).
  if (!RECIPIENT_VERIFICATION_AVAILABLE) return 'NOT_VERIFIED';
  if (channel === 'email') return user.emailVerifiedAt ? null : 'NOT_VERIFIED';
  return user.phone && user.phoneVerifiedAt ? null : 'NOT_VERIFIED';
}

const resultView = (eventId, result, duplicate) => ({
  eventId: String(eventId),
  dispatched: true,
  duplicate,
  template: result.template,
  templateVersion: result.templateVersion,
  messages: result.messages,
  skipped: result.skipped,
});

async function channelDecision(channel, { control, user, template, candidate, now, eventType }) {
  if (control.channels?.[channel]?.enabled === false) return 'CHANNEL_DISABLED';
  if (eventType && !externalChannelsFor(eventType).includes(channel)) {
    return 'CHANNEL_NOT_ROUTED';
  }
  const consent = customerChannels(user, template, { emailEnabled: true, whatsappEnabled: true });
  if (!consent[channel]) return 'NO_CONSENT';
  const audience = audienceBlock(control, channel, user);
  if (audience) return audience;
  if (await isSuppressedAddress(channel, addressOf(user, channel))) return 'SUPPRESSED_ADDRESS';
  const stale = await suppressionReason({ ...candidate, channel }, now);
  return stale ? `NOT_RELEVANT: ${stale}` : null;
}

export async function dispatchEvent(
  eventId,
  { claimToken, template = null, templateVersion = null, channels },
  { env, now = new Date() },
) {
  const event = await BusinessEvent.findById(eventId).lean();
  if (!event?.handoff) throw ApiError.notFound('Event not found or not offered to n8n');
  const { handoff } = event;
  if (handoff.state === 'dispatched' && handoff.finalizedClaimToken === claimToken) {
    return resultView(event._id, handoff.result, true);
  }
  if (handoff.state !== 'claimed' || handoff.claimToken !== claimToken) {
    throw new ApiError(409, 'STALE_CLAIM', 'This event claim is no longer current');
  }
  if (new Date(handoff.claimedUntil) < now) {
    throw new ApiError(409, 'CLAIM_EXPIRED', 'This event claim has expired; claim it again');
  }
  const control = await getDeliveryControl(env);
  if (control.deliveryOwner !== 'n8n' || control.eventRouting !== 'n8n') {
    throw new ApiError(409, 'ROUTING_INACTIVE', 'n8n is not the active event router');
  }
  if (
    channels.length > 0 &&
    (!externalTemplatesFor(event.type).includes(template) || customerSilenced(event))
  ) {
    await BusinessEvent.updateOne(
      { _id: event._id, 'handoff.claimToken': claimToken },
      { $set: { 'handoff.lastError': `Template ${template} rejected for ${event.type}` } },
    );
    throw new ApiError(
      422,
      'TEMPLATE_NOT_ALLOWED',
      `Template ${template ?? '(none)'} cannot be used for ${event.type} events`,
      { allowed: externalTemplatesFor(event.type) },
    );
  }

  const messages = [];
  const skipped = [];
  if (channels.length > 0) {
    const { vars, customerId } = await variablesFor(event);
    const user = customerId ? await User.findById(customerId).lean() : null;
    const candidate = {
      template,
      vars,
      reservation: event.reservation ?? null,
      waitlistEntry: event.entity?.kind === 'waitlist' ? event.entity.id : null,
    };
    for (const channel of channels) {
      if (!user || user.role !== 'customer' || user.status !== 'active') {
        skipped.push({ channel, reason: 'NO_RECIPIENT' });
        continue;
      }
      const reason = await channelDecision(channel, {
        control,
        user,
        template,
        candidate,
        now,
        eventType: event.type,
      });
      if (reason) {
        skipped.push({ channel, reason });
        continue;
      }
      const jobKey = `${event._id}:${channel}:${user._id}`;
      const doc = await NotificationJob.findOneAndUpdate(
        { jobKey },
        {
          $setOnInsert: {
            jobKey,
            event: event._id,
            template,
            templateVersion,
            channel,
            recipient: user._id,
            ...candidate,
            owner: 'n8n',
            origin: 'dispatch',
            status: 'pending',
            notBefore: new Date(now.getTime() + externalDelayMsFor(event.type)),
            nextAttemptAt: new Date(now.getTime() + externalDelayMsFor(event.type)),
            idempotencyKey: `rentflow-${stableKey(jobKey)}`,
          },
        },
        { upsert: true, returnDocument: 'after', projection: { status: 1, channel: 1, origin: 1 } },
      )
        .lean()
        .catch(async (error) => {
          if (error?.code !== 11000) throw error; // concurrent upsert: the other one won
          return NotificationJob.findOne({ jobKey }, { status: 1, channel: 1, origin: 1 }).lean();
        });
      messages.push({ channel, jobId: String(doc._id), status: doc.status, origin: doc.origin });
    }
  }

  const result = {
    template,
    templateVersion,
    channels,
    messages,
    skipped,
  };
  const done = await BusinessEvent.updateOne(
    {
      _id: event._id,
      'handoff.state': 'claimed',
      'handoff.claimToken': claimToken,
    },
    {
      $set: {
        'handoff.state': 'dispatched',
        'handoff.finalizedClaimToken': claimToken,
        'handoff.claimToken': null,
        'handoff.claimedUntil': null,
        'handoff.finishedAt': now,
        'handoff.result': result,
        'handoff.lastError': null,
      },
    },
  );
  if (done.modifiedCount === 1) return resultView(event._id, result, false);
  // Lost a race: an identical dispatch with the same claim was recorded first.
  const current = await BusinessEvent.findById(event._id, { handoff: 1 }).lean();
  if (
    current?.handoff?.state === 'dispatched' &&
    current.handoff.finalizedClaimToken === claimToken
  ) {
    return resultView(event._id, current.handoff.result, true);
  }
  throw new ApiError(409, 'STALE_CLAIM', 'This event claim is no longer current');
}
