import { randomBytes } from 'node:crypto';
import { floWhatsappSessions } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { openPayload, sealPayload } from '../accountSecurity/secrets.js';
import { NotificationJob } from '../automation/automation.models.js';
import { getDeliveryControl } from '../automation/control.js';
import { AiProviderError } from '../ai/providers.js';
import { digest as answerDigest } from '../ai/assistant.service.js';
import { consumeAllowance, finishUsage, reserveUsage, returnAllowance } from '../ai/usage.js';
import { formatWhatsappReply, helpText, linkFor } from './format.js';
import { audit, createLinkingService, maskedPhone } from './linking.service.js';
import { correlation, openPhone, phoneHash, sealPhone, verifyWahaHmac } from './secrets.js';
import { normalizeWahaEvent } from './wahaInbound.js';
import { WhatsappContact, WhatsappInbound, WhatsappLink, WhatsappTurn } from './whatsapp.models.js';

/**
 * Batch E — Flo on WhatsApp: the channel service between n8n and the shared AI engine.
 *
 *   n8n F1 ──► acceptInbound  (WAHA HMAC verified here, raw body normalised here, dedup by
 *                              provider message id, per-contact sequence, sealed text)
 *   n8n F2 ──► processInbound (per-contact lease lock; the contact's pending messages in
 *                              sequence order; commands; limits; ONE AI turn for consecutive
 *                              texts; reply job) — idempotent: a repeat returns the result
 *   n8n F1 ──► /jobs/claim origin "conversation" + jobId (event-driven, right after processing)
 *              → S5X → checkpoint (conversational policy, shared transport gate) → WAHA
 *   n8n F3 ──► the same claim without jobId: recovery of replies F1 did not deliver
 *
 * The sender's identity is the WhatsApp chat proven by WAHA's HMAC; the account behind it
 * exists only through an active, re-validated link. The model never chooses either.
 */

export const LOCK_MS = 3 * 60_000;
export const PER_CONTACT_PENDING_LIMIT = 20;
export const NOTICE_INTERVAL_MS = 6 * 3600_000;
const MAX_GROUPS_PER_RUN = 5;
const MAX_ATTEMPTS = 3;

/** Commands typed as the WHOLE message (sentences that contain these words are not commands). */
export function parseCommand(text) {
  const t = String(text ?? '')
    .trim()
    .replace(/[.!]+$/, '');
  if (/^(help|menu|madad|commands)$/i.test(t)) return { command: 'HELP' };
  if (/^(stop|unsubscribe|band karo|band)$/i.test(t)) return { command: 'STOP' };
  if (/^(start|resume|shuru|shuru karo)$/i.test(t)) return { command: 'START' };
  if (/^(reset|restart|new chat)$/i.test(t)) return { command: 'RESET' };
  if (/^(disconnect|unlink)$/i.test(t)) return { command: 'DISCONNECT' };
  if (/^(human|agent|staff|person|insaan)$/i.test(t)) return { command: 'HUMAN' };
  const link = /^link\s+([A-Za-z0-9][A-Za-z0-9 -]{6,14})$/i.exec(t);
  if (link) return { command: 'LINK', argument: link[1] };
  return null;
}

const FINAL = new Set(['answered', 'coalesced', 'ignored', 'rate_limited', 'failed']);

export function createWhatsappService({ env, assistant }) {
  const linking = createLinkingService({ env });
  const sessions = floWhatsappSessions(env);
  const base = env.APP_BASE_URL;
  const replyMaxAgeMs = env.FLO_WHATSAPP_REPLY_MAX_AGE_MINUTES * 60_000;

  // ---- intake ----------------------------------------------------------------------------

  /**
   * n8n hands over one WAHA webhook delivery: the raw body (base64) and WAHA's HMAC header.
   * Returns what happened; never echoes content.
   */
  async function acceptInbound({ event, hmac, hmacAlgorithm }, now = new Date()) {
    const raw = Buffer.from(event, 'base64');
    let hmacVerified = false;
    if (env.WAHA_WEBHOOK_HMAC_KEY) {
      if (
        !hmac ||
        !verifyWahaHmac(raw, hmac, env.WAHA_WEBHOOK_HMAC_KEY, hmacAlgorithm ?? 'sha512')
      ) {
        await audit(
          { action: 'inbound_rejected', outcome: 'refused', reason: 'HMAC_INVALID' },
          now,
        );
        throw new ApiError(401, 'WAHA_SIGNATURE_INVALID', 'The WAHA webhook signature is invalid');
      }
      hmacVerified = true;
    } else if (env.FLO_WHATSAPP_REQUIRE_HMAC) {
      throw new ApiError(503, 'WAHA_HMAC_NOT_CONFIGURED', 'WAHA webhook HMAC is not configured');
    }
    let envelope;
    try {
      envelope = JSON.parse(raw.toString('utf8'));
    } catch {
      await audit({ action: 'inbound_ignored', outcome: 'info', reason: 'MALFORMED' }, now);
      return { accepted: false, ignored: true, reason: 'MALFORMED' };
    }
    const normalized = normalizeWahaEvent(envelope, {
      sessions,
      now: now.getTime(),
      maxAgeMs: env.FLO_WHATSAPP_MAX_MESSAGE_AGE_MINUTES * 60_000,
      maxChars: env.FLO_WHATSAPP_MAX_MESSAGE_CHARS,
    });
    const ignored = async (reason, extra = {}) => {
      await audit({ action: 'inbound_ignored', outcome: 'info', reason, ...extra }, now);
      return { accepted: false, ignored: true, reason };
    };
    if (!normalized.ok) return ignored(normalized.reason);
    const m = normalized.message;
    // Bot-loop protection: the session's own number, or a message id we sent ourselves.
    const me = typeof envelope.me?.id === 'string' ? envelope.me.id.replace(/@.*/, '') : null;
    if (me && m.phone && `+${me}` === m.phone) return ignored('OWN_NUMBER');
    if (me && m.lid && envelope.me?.lid && String(envelope.me.lid).replace(/@.*/, '') === m.lid) {
      return ignored('OWN_NUMBER');
    }
    if (await NotificationJob.exists({ providerMessageId: m.providerMessageId })) {
      return ignored('OWN_MESSAGE');
    }
    const ref = correlation(m.providerMessageId);
    const dup = await WhatsappInbound.findOne(
      { providerMessageId: m.providerMessageId },
      { _id: 1, status: 1 },
    ).lean();
    if (dup) {
      await audit({ action: 'inbound_duplicate', outcome: 'info', ref, inbound: dup._id }, now);
      return { accepted: false, duplicate: true, inboundId: String(dup._id), status: dup.status };
    }
    if (
      (await WhatsappInbound.countDocuments({ status: 'accepted' })) >= env.FLO_WHATSAPP_QUEUE_LIMIT
    ) {
      return ignored('QUEUE_FULL', { ref });
    }

    // Batch F: the chat identity is the phone (`+92…`) or, for a privacy-id sender, `lid:<id>`.
    // The two namespaces never mix and a LID is never turned into a phone number.
    const hash = phoneHash(env, m.address);
    let contact = await WhatsappContact.findOneAndUpdate(
      { phoneHash: hash },
      {
        $set: { lastInboundAt: now, session: m.session },
        $setOnInsert: {
          phoneHash: hash,
          phone: sealPhone(env, m.address),
          phoneLast4: m.address.slice(-4),
          idKind: m.lid ? 'lid' : 'phone',
          firstSeenAt: now,
        },
      },
      { upsert: true, returnDocument: 'after', projection: { phone: 0 } },
    )
      .lean()
      .catch(async (error) => {
        if (error?.code !== 11000) throw error;
        return WhatsappContact.findOne({ phoneHash: hash }, { phone: 0 }).lean();
      });
    if (contact.status !== 'active')
      return ignored('CONTACT_BLOCKED', { contact: contact._id, ref });

    const parsed = parseCommand(m.text);
    // An opted-out sender: nothing is stored or answered except START.
    if (contact.optedOutAt && parsed?.command !== 'START') {
      return ignored('OPTED_OUT', { contact: contact._id, ref });
    }
    const pending = await WhatsappInbound.countDocuments({
      contact: contact._id,
      status: 'accepted',
    });
    if (pending >= PER_CONTACT_PENDING_LIMIT) {
      return ignored('CONTACT_QUEUE_FULL', { contact: contact._id, ref });
    }

    contact = await WhatsappContact.findOneAndUpdate(
      { _id: contact._id },
      { $inc: { lastSeq: 1 } },
      { returnDocument: 'after', projection: { lastSeq: 1 } },
    ).lean();
    const seq = contact.lastSeq;
    let inbound;
    try {
      inbound = await WhatsappInbound.create({
        providerMessageId: m.providerMessageId,
        contact: contact._id,
        session: m.session,
        seq,
        kind: parsed ? 'command' : 'text',
        command: parsed?.command ?? null,
        providerTimestamp: new Date(m.providerTimestamp),
        receivedAt: now,
        hmacVerified,
        truncated: m.truncated,
        body: sealPayload(env, { text: m.text }),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // A concurrent delivery of the same message won the insert.
      const winner = await WhatsappInbound.findOne(
        { providerMessageId: m.providerMessageId },
        { _id: 1, status: 1 },
      ).lean();
      await audit({ action: 'inbound_duplicate', outcome: 'info', ref, inbound: winner?._id }, now);
      return {
        accepted: false,
        duplicate: true,
        inboundId: String(winner?._id),
        status: winner?.status,
      };
    }
    await WhatsappContact.updateOne({ _id: contact._id }, { $max: { latestSeq: seq } });
    await audit(
      {
        action: 'inbound_accepted',
        outcome: 'success',
        contact: contact._id,
        inbound: inbound._id,
        ref,
      },
      now,
    );
    return { accepted: true, inboundId: String(inbound._id), seq };
  }

  // ---- processing ------------------------------------------------------------------------

  async function lockContact(contactId, now) {
    const token = randomBytes(12).toString('hex');
    const locked = await WhatsappContact.findOneAndUpdate(
      {
        _id: contactId,
        $or: [{ busyUntil: null }, { busyUntil: op({ $lt: now }) }],
      },
      { $set: { busyUntil: new Date(now.getTime() + LOCK_MS), busyToken: token } },
      { returnDocument: 'after', projection: { phone: 0 } },
    ).lean();
    return locked ? { contact: locked, token } : null;
  }

  const unlock = (contactId, token) =>
    WhatsappContact.updateOne(
      { _id: contactId, busyToken: token },
      { $set: { busyUntil: null, busyToken: null } },
    );

  const result = (inbound) => ({
    inboundId: String(inbound._id),
    status: inbound.status,
    reason: inbound.reason ?? null,
    replyJobId: inbound.replyJob ? String(inbound.replyJob) : null,
  });

  /**
   * Processes the message (and, in order, every earlier pending message of its sender).
   * Idempotent: a finished message returns its recorded result; a message whose sender is
   * being processed right now answers `busy` (n8n's sweep retries later).
   */
  async function processInbound(id, now = new Date()) {
    let inbound = await WhatsappInbound.findById(id).lean();
    if (!inbound) throw ApiError.notFound('Message not found');
    if (FINAL.has(inbound.status)) return { ...result(inbound), duplicate: true };
    const control = await getDeliveryControl(env);
    if (control.deliveryOwner !== 'n8n') {
      // Replies can only be delivered by n8n's paced sender: nothing is spent meanwhile.
      return { ...result(inbound), status: 'held', reason: 'DELIVERY_OWNER_INACTIVE' };
    }
    const lock = await lockContact(inbound.contact, now);
    if (!lock) return { ...result(inbound), status: 'busy' };
    try {
      await processContact(lock.contact, now);
    } finally {
      await unlock(inbound.contact, lock.token);
    }
    inbound = await WhatsappInbound.findById(id).lean();
    return { ...result(inbound), duplicate: false, replyJobIds: await waitingReplies(inbound) };
  }

  /**
   * Batch F — event-driven delivery: the replies of this chat that wait to be sent now, in
   * order. F1 claims each by id straight after processing (no one-minute schedule). Anything
   * F1 misses is picked up by F3, the recovery sweep.
   */
  async function waitingReplies(inbound) {
    const jobs = await NotificationJob.find(
      {
        origin: 'conversation',
        'conversation.contact': inbound.contact,
        status: 'pending',
      },
      { _id: 1 },
    )
      .sort({ 'conversation.seq': 1, _id: 1 })
      .limit(5)
      .lean();
    return jobs.map((j) => String(j._id));
  }

  async function processContact(contact, now) {
    let groups = 0;
    while (groups < MAX_GROUPS_PER_RUN) {
      const pending = await WhatsappInbound.find({ contact: contact._id, status: 'accepted' })
        .select('+body')
        .sort({ seq: 1 })
        .limit(PER_CONTACT_PENDING_LIMIT)
        .lean();
      if (!pending.length) return;
      // Commands are handled one by one, in order; consecutive texts form one AI turn.
      const first = pending[0];
      if (first.kind === 'command') {
        await claimItems([first]);
        await handleCommand(first, now);
      } else {
        const texts = [];
        for (const item of pending) {
          if (item.kind !== 'text') break;
          texts.push(item);
        }
        await claimItems(texts);
        await handleTexts(texts, now);
      }
      groups += 1;
    }
  }

  const claimItems = (items) =>
    WhatsappInbound.updateMany(
      { _id: op({ $in: items.map((i) => i._id) }), status: 'accepted' },
      { $set: { status: 'processing' }, $inc: { attempts: 1 } },
    );

  const textOf = (item) => openPayload(env, item.body)?.text ?? '';

  async function finish(items, fields) {
    await WhatsappInbound.updateMany(
      { _id: op({ $in: items.map((i) => i._id) }) },
      { $set: { processedAt: new Date(), ...fields }, $unset: { body: 1 } },
    );
  }

  // ---- replies ---------------------------------------------------------------------------

  /**
   * Queues one reply as a conversation job (n8n's paced sender delivers it). Older replies
   * of this sender that are still waiting are cancelled: they answer an outdated question.
   */
  async function enqueueReply(
    contactId,
    inbound,
    { text, kind = 'reply', user = null, link = null, isPrivate = false },
    now = new Date(),
  ) {
    const full = await WhatsappContact.findById(contactId).select('+phone').lean();
    const to = openPhone(env, full?.phone);
    if (!to) return null;
    const jobKey = `flo:${inbound._id}:${kind}`;
    let job;
    try {
      job = await NotificationJob.create({
        jobKey,
        template: 'flo_reply',
        templateVersion: '1',
        channel: 'whatsapp',
        recipient: user?._id ?? null,
        owner: 'n8n',
        origin: 'conversation',
        status: 'pending',
        notBefore: now,
        nextAttemptAt: now,
        maxAttempts: 3,
        idempotencyKey: `flo-${inbound._id}-${kind}`,
        vars: {},
        conversation: {
          contact: contactId,
          inbound: inbound._id,
          seq: inbound.seq,
          kind,
          private: isPrivate,
          link: link?._id ?? null,
          expiresAt: new Date(now.getTime() + replyMaxAgeMs),
        },
        secret: sealPayload(env, { to, text }),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      job = await NotificationJob.findOne({ jobKey }, { _id: 1 }).lean();
      return job;
    }
    const superseded = await NotificationJob.updateMany(
      {
        origin: 'conversation',
        'conversation.contact': contactId,
        'conversation.seq': op({ $lt: inbound.seq }),
        'conversation.kind': op({ $ne: 'optout_confirmation' }),
        status: op({ $in: ['pending', 'retry', 'deferred'] }),
      },
      {
        $set: { status: 'suppressed', suppressedReason: 'SUPERSEDED' },
        $unset: { secret: 1 },
      },
    );
    if (superseded.modifiedCount) {
      await audit(
        {
          action: 'reply_superseded',
          outcome: 'info',
          contact: contactId,
          detail: { count: superseded.modifiedCount },
        },
        now,
      );
    }
    await audit(
      {
        action: 'reply_queued',
        outcome: 'success',
        contact: contactId,
        inbound: inbound._id,
        reason: kind,
      },
      now,
    );
    return job;
  }

  // ---- commands --------------------------------------------------------------------------

  async function handleCommand(item, now) {
    const contact = await WhatsappContact.findById(item.contact, { phone: 0 }).lean();
    const linked = await linking.activeLinkFor(contact, now);
    const reply = (text, kind = 'notice', extra = {}) =>
      enqueueReply(contact._id, item, { text, kind, ...extra }, now);
    let job;
    switch (item.command) {
      case 'STOP': {
        await WhatsappContact.updateOne(
          { _id: contact._id, optedOutAt: null },
          { $set: { optedOutAt: now } },
        );
        await audit(
          { action: 'opt_out', outcome: 'success', contact: contact._id, inbound: item._id },
          now,
        );
        job = await reply(
          'Okay — Flo will not reply to this chat any more. Send START to turn replies back on. (This does not change your RentFlow account notifications; manage those in your account settings.)',
          'optout_confirmation',
        );
        break;
      }
      case 'START': {
        const wasOut = Boolean(contact.optedOutAt);
        await WhatsappContact.updateOne(
          { _id: contact._id },
          { $set: { optedOutAt: null, ...(wasOut && { reactivatedAt: now }) } },
        );
        if (wasOut) {
          await audit(
            { action: 'reactivated', outcome: 'success', contact: contact._id, inbound: item._id },
            now,
          );
        }
        job = await reply(
          wasOut
            ? 'Flo replies are on again. What can I help with? 😊'
            : helpText({ linked: Boolean(linked), appBaseUrl: base }),
        );
        break;
      }
      case 'HELP':
        job = await reply(helpText({ linked: Boolean(linked), appBaseUrl: base }));
        break;
      case 'HUMAN':
        job = await reply(
          `I'm Flo, an AI assistant, and I can't transfer this chat. To reach the shop team, sign in on the website and use Messages: ${linkFor(base, '/account/messages')}`,
        );
        break;
      case 'RESET':
        await WhatsappContact.updateOne(
          { _id: contact._id },
          { $inc: { contextEpoch: 1 }, $set: { summary: '' } },
        );
        await audit({ action: 'context_reset', outcome: 'success', contact: contact._id }, now);
        job = await reply('Okay, starting a fresh conversation. How can I help?');
        break;
      case 'DISCONNECT': {
        const done = await linking.revokeFromWhatsapp(contact, now);
        job = await reply(
          done
            ? 'This WhatsApp chat is no longer connected to a RentFlow account. You can still ask Flo about equipment and prices.'
            : 'This WhatsApp chat is not connected to a RentFlow account.',
          'link_status',
        );
        break;
      }
      case 'LINK': {
        // The code is re-read from the sealed text (it is never stored in clear).
        const outcome = await linking.claim(
          contact,
          parseCommand(textOf(item))?.argument ?? '',
          now,
        );
        const messages = {
          claimed: `Almost done. Go back to RentFlow on the website and confirm the connection for the ${contact.idKind === 'lid' ? 'private WhatsApp ID' : 'number'} ending ${contact.phoneLast4}. If you did not request this, ignore this message.`,
          invalid:
            'That code is not valid or has expired. Create a new code in your RentFlow account settings and send it as: LINK XXXX-XXXX',
          locked:
            'Too many attempts. Please wait an hour and create a new code in your account settings.',
          already_linked: 'This WhatsApp chat is already connected to your RentFlow account.',
          linked_elsewhere:
            'This WhatsApp chat is already connected to a RentFlow account. Send DISCONNECT first, or disconnect it from that account.',
        };
        job = await reply(messages[outcome.outcome] ?? messages.invalid, 'link_status');
        break;
      }
      default:
        job = await reply(helpText({ linked: Boolean(linked), appBaseUrl: base }));
    }
    await finish([item], {
      status: 'answered',
      replyJob: job?._id ?? null,
      linkedUser: linked?.user?._id ?? null,
    });
  }

  // ---- limits ----------------------------------------------------------------------------

  async function takeAllowances(contact, linked, now) {
    const tenMin = Math.floor(now.getTime() / 600_000);
    const hour = Math.floor(now.getTime() / 3600_000);
    const day = Math.floor(now.getTime() / 86_400_000);
    const perTen = linked ? env.FLO_WHATSAPP_LINKED_PER_10_MIN : env.FLO_WHATSAPP_PUBLIC_PER_10_MIN;
    const taken = [];
    const take = async (key, limit, expiresAt) => {
      if (!(await consumeAllowance(key, limit, expiresAt))) return false;
      taken.push(key);
      return true;
    };
    const giveBack = () => Promise.all(taken.map((k) => returnAllowance(k)));
    if (!(await take(`wa:${contact._id}:t:${tenMin}`, perTen, new Date((tenMin + 2) * 600_000)))) {
      return { ok: false, reason: 'SENDER_LIMIT' };
    }
    if (
      !(await take(
        `wa:global:h:${hour}`,
        env.FLO_WHATSAPP_GLOBAL_PER_HOUR,
        new Date((hour + 2) * 3600_000),
      ))
    ) {
      await giveBack();
      return { ok: false, reason: 'GLOBAL_LIMIT' };
    }
    if (
      !(await take(
        `wa:global:d:${day}`,
        env.FLO_WHATSAPP_GLOBAL_PER_DAY,
        new Date((day + 2) * 86_400_000),
      ))
    ) {
      await giveBack();
      return { ok: false, reason: 'GLOBAL_LIMIT' };
    }
    try {
      // Per-account (linked) or per-sender (public) daily allowance, through the shared
      // usage service (atomic counters + request log).
      const log = await reserveUsage({
        user: linked?.user ?? null,
        subject: linked ? null : `wa:${contact._id}`,
        feature: 'whatsapp_assistant',
        limits: {
          perMinute: perTen,
          perDay: linked ? env.FLO_WHATSAPP_LINKED_PER_DAY : env.FLO_WHATSAPP_PUBLIC_PER_DAY,
        },
        provider: assistant.provider.kind,
        model: assistant.provider.model,
        now,
        log: { channel: 'whatsapp', ...(linked ? {} : { waContact: contact._id }) },
      });
      return { ok: true, log };
    } catch (error) {
      await giveBack();
      if (error instanceof ApiError && error.statusCode === 429)
        return { ok: false, reason: 'SENDER_LIMIT' };
      throw error;
    }
  }

  // ---- AI turn ---------------------------------------------------------------------------

  async function contextFor(contact, linked) {
    const turns = await WhatsappTurn.find({
      contact: contact._id,
      epoch: contact.contextEpoch,
      ...(linked ? {} : { private: false }),
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(assistant.limits.contextMessages)
      .lean();
    return turns.reverse().map((t) => ({ role: t.role, text: t.text, digest: t.digest }));
  }

  async function refreshSummary(contact, linked) {
    const filter = {
      contact: contact._id,
      epoch: contact.contextEpoch,
      ...(linked ? {} : { private: false }),
    };
    const total = await WhatsappTurn.countDocuments(filter);
    const window = assistant.limits.contextMessages;
    if (total <= window) return '';
    const older = await WhatsappTurn.find({ ...filter, role: 'user' })
      .sort({ createdAt: 1, _id: 1 })
      .limit(Math.max(0, Math.floor((total - window) / 2)))
      .lean();
    return older
      .map((t) => t.text.replace(/\s+/g, ' ').slice(0, 140))
      .join(' | ')
      .slice(-1500);
  }

  async function notice(contact, item, text, now) {
    const last = contact.lastLimitNoticeAt ? new Date(contact.lastLimitNoticeAt).getTime() : 0;
    if (now.getTime() - last < NOTICE_INTERVAL_MS) return null;
    const updated = await WhatsappContact.updateOne(
      { _id: contact._id, lastLimitNoticeAt: contact.lastLimitNoticeAt ?? null },
      { $set: { lastLimitNoticeAt: now } },
    );
    if (updated.modifiedCount !== 1) return null;
    return enqueueReply(contact._id, item, { text, kind: 'notice' }, now);
  }

  async function handleTexts(items, now) {
    const target = items[items.length - 1];
    const earlier = items.slice(0, -1);
    const contact = await WhatsappContact.findById(target.contact, { phone: 0 }).lean();
    const text = items
      .map(textOf)
      .filter(Boolean)
      .join('\n')
      .slice(0, env.FLO_WHATSAPP_MAX_MESSAGE_CHARS);
    const closeEarlier = () =>
      earlier.length
        ? finish(earlier, { status: 'coalesced', answeredBy: target._id })
        : Promise.resolve();

    if (contact.optedOutAt) {
      await finish(items, { status: 'ignored', reason: 'OPTED_OUT' });
      return;
    }
    const linked = await linking.activeLinkFor(contact, now);
    const allowance = await takeAllowances(contact, linked, now);
    if (!allowance.ok) {
      await audit(
        {
          action: 'rate_limited',
          outcome: 'refused',
          reason: allowance.reason,
          contact: contact._id,
          inbound: target._id,
        },
        now,
      );
      const job = await notice(
        contact,
        target,
        allowance.reason === 'GLOBAL_LIMIT'
          ? `Flo is very busy right now and can't answer. Please try again later, or browse the website: ${linkFor(base, '/equipment')}`
          : `You've reached Flo's message limit for now. Please try again later, or use the website: ${linkFor(base, '/equipment')}`,
        now,
      );
      await closeEarlier();
      await finish([target], {
        status: 'rate_limited',
        reason: allowance.reason,
        replyJob: job?._id ?? null,
      });
      return;
    }

    const started = Date.now();
    let answer;
    try {
      answer = await assistant.answerForChannel({
        channel: 'whatsapp',
        user: linked?.user ?? null,
        contactId: contact._id,
        text,
        history: await contextFor(contact, linked),
        summary: contact.summary,
        firstTurn: !contact.introducedAt,
        now,
        onAuthorizationFailure: (tool) =>
          audit(
            {
              action: 'authorization_failed',
              outcome: 'refused',
              reason: `TOOL:${tool}`.slice(0, 120),
              contact: contact._id,
              inbound: target._id,
            },
            now,
          ),
      });
    } catch (error) {
      const code = error instanceof AiProviderError ? error.code : 'INTERNAL_ERROR';
      const progress = error.progress ?? {};
      await finishUsage(allowance.log, {
        ok: false,
        errorCode: code,
        durationMs: Date.now() - started,
        providerCalls: progress.providerCalls ?? 0,
        httpAttempts: progress.httpAttempts ?? 0,
        toolCalls: progress.toolLog?.length ?? 0,
      });
      await audit(
        {
          action: 'provider_failure',
          outcome: 'failure',
          reason: code,
          contact: contact._id,
          inbound: target._id,
        },
        now,
      );
      const job = await enqueueReply(
        contact._id,
        target,
        {
          text:
            code === 'AI_DISABLED'
              ? `Flo is not available right now. You can still browse and book on the website: ${linkFor(base, '/equipment')}`
              : "Sorry — I couldn't answer just now. Please try again in a few minutes.",
          kind: 'notice',
        },
        now,
      );
      await closeEarlier();
      await finish([target], { status: 'failed', reason: code, replyJob: job?._id ?? null });
      if (!(error instanceof AiProviderError)) {
        // Unexpected: keep the error visible in logs without content.
        console.error(`[flo-whatsapp] processing failed: ${error?.name ?? 'Error'}`);
      }
      return;
    }

    const isLinked = Boolean(linked);
    const replyText = formatWhatsappReply({
      response: answer.response,
      extras: answer.extras,
      appBaseUrl: base,
      linked: isLinked,
      intro: !contact.introducedAt,
      customerText: answer.cleanText,
    });
    await WhatsappTurn.create([
      {
        contact: contact._id,
        epoch: contact.contextEpoch,
        role: 'user',
        text: answer.cleanText.slice(0, 4000),
        private: isLinked,
      },
      {
        contact: contact._id,
        epoch: contact.contextEpoch,
        role: 'assistant',
        text: replyText.slice(0, 4000),
        digest: answerDigest(answer.response).slice(0, 800),
        private: isLinked,
      },
    ]);
    const summary = await refreshSummary(contact, isLinked);
    await WhatsappContact.updateOne(
      { _id: contact._id },
      { $set: { summary, ...(contact.introducedAt ? {} : { introducedAt: now }) } },
    );
    await finishUsage(allowance.log, {
      ok: !answer.degraded,
      errorCode: answer.degraded ? (answer.reason ?? 'UNVERIFIABLE_RESPONSE') : null,
      model: answer.model,
      durationMs: answer.durationMs,
      toolCalls: answer.toolLog.length,
      providerCalls: answer.providerCalls,
      httpAttempts: answer.httpAttempts,
      ...answer.usage,
    });
    await audit(
      {
        action: 'processed',
        outcome: answer.degraded ? 'info' : 'success',
        reason: answer.degraded ? (answer.reason ?? 'UNVERIFIABLE_RESPONSE') : null,
        contact: contact._id,
        inbound: target._id,
        user: linked?.user?._id ?? null,
        detail: {
          tools: answer.toolLog.slice(0, 12).map((t) => ({ name: t.name, ok: t.ok })),
          coalesced: earlier.length,
          linked: isLinked,
        },
      },
      now,
    );
    if (answer.extras.proposal) {
      await audit(
        {
          action: 'proposal_prepared',
          outcome: 'success',
          contact: contact._id,
          user: linked?.user?._id ?? null,
          inbound: target._id,
          reason: answer.extras.proposal.status,
        },
        now,
      );
    }
    const job = await enqueueReply(
      contact._id,
      target,
      {
        text: replyText,
        kind: 'reply',
        user: linked?.user ?? null,
        link: linked?.link ?? null,
        // Every reply in a linked conversation may reflect account data: it is sent only
        // while the same link is still active.
        isPrivate: isLinked,
      },
      now,
    );
    await closeEarlier();
    await finish([target], {
      status: 'answered',
      replyJob: job?._id ?? null,
      linkedUser: linked?.user?._id ?? null,
    });
  }

  // ---- recovery sweep ----------------------------------------------------------------------

  /**
   * F2's scheduled sweep: re-opens messages whose processing run died (lease expired), gives
   * up after 3 attempts, then processes the oldest waiting senders. Bounded per call.
   */
  async function processPending({ limit = 10 } = {}, now = new Date()) {
    const staleBefore = new Date(now.getTime() - LOCK_MS);
    const stuck = await WhatsappInbound.find(
      { status: 'processing', updatedAt: op({ $lt: staleBefore }) },
      { _id: 1, attempts: 1, contact: 1 },
    )
      .limit(100)
      .lean();
    let reopened = 0;
    let failed = 0;
    for (const item of stuck) {
      const busy = await WhatsappContact.exists({ _id: item.contact, busyUntil: op({ $gt: now }) });
      if (busy) continue;
      if (item.attempts >= MAX_ATTEMPTS) {
        await WhatsappInbound.updateOne(
          { _id: item._id, status: 'processing' },
          {
            $set: { status: 'failed', reason: 'ATTEMPTS_EXHAUSTED', processedAt: now },
            $unset: { body: 1 },
          },
        );
        failed += 1;
      } else {
        await WhatsappInbound.updateOne(
          { _id: item._id, status: 'processing' },
          { $set: { status: 'accepted' } },
        );
        reopened += 1;
      }
    }
    const waiting = await WhatsappInbound.aggregate([
      { $match: { status: 'accepted' } },
      { $sort: { seq: 1 } },
      {
        $group: { _id: '$contact', first: { $first: '$_id' }, receivedAt: { $min: '$receivedAt' } },
      },
      { $sort: { receivedAt: 1 } },
      { $limit: Math.min(Math.max(limit, 1), 25) },
    ]);
    const results = [];
    for (const row of waiting) {
      results.push(await processInbound(row.first, new Date()));
    }
    return {
      reopened,
      failed,
      processed: results.filter((r) => FINAL.has(r.status)).length,
      busy: results.filter((r) => r.status === 'busy').length,
      held: results.filter((r) => r.status === 'held').length,
    };
  }

  return {
    acceptInbound,
    processInbound,
    processPending,
    linking,
  };
}

export { maskedPhone, WhatsappLink };
