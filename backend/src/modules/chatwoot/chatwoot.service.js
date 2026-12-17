import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { NotificationJob } from '../automation/automation.models.js';
import { Message } from '../messaging/messaging.models.js';
import { createChatwootBridge } from './bridge.js';
import { ChatwootWebhookEvent, FloHandoff } from './chatwoot.models.js';
import { createHandoffStore, karachiTime } from './handoff.js';

/**
 * The Chatwoot support desk, RentFlow side.
 *
 *   mirror     RentFlow → Chatwoot through the outbox (bridge.js), never blocking callers
 *   handoff    synchronous escalation (the customer is told only after it really happened)
 *   webhook    Chatwoot → RentFlow: a person's reply, or a conversation resolved / handed back
 *   sweep      automatic return of Flo, delivery states of WhatsApp messages
 *
 * Message ownership (loop prevention): a message created by RentFlow carries
 * content_attributes.rentflow and is sent either as the integration user or as the Flo bot;
 * the webhook acts ONLY on public outgoing messages written by a human agent, never on
 * incoming, private, bot or integration-user messages.
 */

const SIGNATURE_WINDOW_S = 300;
const CHANNEL_OF = { wa: 'whatsapp', web: 'web' };

export function verifyChatwootSignature(raw, { signature, timestamp }, secret, now = Date.now()) {
  if (!secret || !signature || !timestamp || !raw) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > SIGNATURE_WINDOW_S) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`;
  const a = Buffer.from(String(signature));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createChatwootService({
  env,
  bridge = createChatwootBridge({ env }),
  log = console,
}) {
  const store = createHandoffStore({ env });
  const enabled = bridge.enabled;
  const client = bridge.client;
  const handlers = {}; // kind → { agentReply, resolved }
  let alertSender = null; // (to, text, { key }) => Promise<NotificationJob|null>
  const alertNumbers =
    env.SUPPORT_ALERT_WHATSAPP_NUMBERS ?? [env.SUPPORT_ALERT_WHATSAPP].filter(Boolean);

  const register = (kind, handler) => {
    handlers[kind] = handler;
  };
  const setAlertSender = (fn) => {
    alertSender = fn;
  };

  // ---- pause ---------------------------------------------------------------------------------

  const onExpired = (h) => announceReturn(h, 'timeout');

  async function announceReturn(handoff, why) {
    const text =
      why === 'timeout'
        ? '🤖 Flo is answering this conversation again (the handoff pause ended with no reply in progress).'
        : '🤖 Flo is answering this conversation again.';
    await bridge.enqueue({
      key: `resume:${handoff._id}:note`,
      stream: handoff.stream,
      op: 'note',
      data: { origin: 'handoff' },
      text,
    });
    if (why === 'timeout') {
      await bridge.enqueue({
        key: `resume:${handoff._id}:status`,
        stream: handoff.stream,
        op: 'status',
        data: { status: 'pending' },
      });
    }
  }

  /** {active, until, humanActive} for a stream (ends an expired pause on the way). */
  async function pauseState(stream, now = new Date()) {
    if (!enabled) return { active: false };
    const h = await store.active(stream, now, { onExpired });
    return h
      ? {
          active: true,
          until: h.until,
          humanActive: Boolean(h.lastHumanReplyAt),
          trigger: h.trigger,
        }
      : { active: false };
  }

  // ---- handoff -------------------------------------------------------------------------------

  /**
   * Escalates a conversation. Returns {ok:true, handoff, until} only when Chatwoot has the
   * conversation open for a person; {ok:true, already:true} when one is active already;
   * {ok:false} otherwise (the customer must not be told it worked).
   */
  async function requestHandoff({ stream, subject, trigger, reason, alert }, now = new Date()) {
    const kind = stream.split(':')[0];
    const channel = CHANNEL_OF[kind];
    if (!enabled || !channel) return { ok: false, reason: 'DISABLED' };
    const existing = await store.active(stream, now, { onExpired });
    if (existing) return { ok: true, already: true, handoff: existing, until: existing.until };

    let thread;
    try {
      thread = await bridge.flushStream(stream, subject);
    } catch (error) {
      log.warn?.(`[chatwoot] handoff: conversation unavailable (${error?.code ?? error?.message})`);
      return { ok: false, reason: 'CHATWOOT_UNAVAILABLE' };
    }
    const started = await store.start(
      {
        stream,
        channel,
        trigger,
        reason,
        customer: subject?.customer ?? null,
        conversationId: thread.conversationId,
      },
      now,
    );
    if (!started.created) {
      return {
        ok: true,
        already: true,
        handoff: started.handoff,
        until: store.effectiveUntil(started.handoff),
      };
    }
    const handoff = started.handoff;
    const until = store.effectiveUntil(handoff);
    const cid = thread.conversationId;
    try {
      await client.toggleStatus(cid, 'open');
      await client.addLabels(cid, ['human-support']);
      if (env.CHATWOOT_HANDOFF_ASSIGNEE_ID) {
        await client.assign(cid, env.CHATWOOT_HANDOFF_ASSIGNEE_ID).catch(() => null);
      }
      await client
        .setCustomAttributes(cid, {
          handoff_reason: String(reason).slice(0, 200),
          handoff_requested_at: now.toISOString(),
          flo_paused_until: until.toISOString(),
        })
        .catch(() => null);
      await client.createMessage(cid, {
        content: [
          `🙋 Human support requested (${trigger.replace('_', ' ')}).`,
          `Reason: ${reason}`,
          `Flo is paused until ${karachiTime(until)}; your replies keep it paused.`,
          'Resolve the conversation (or mark it Pending) to hand it back to Flo.',
        ].join('\n'),
        message_type: 'outgoing',
        private: true,
        content_attributes: { rentflow: { origin: 'handoff' } },
      });
    } catch (error) {
      await store.end(stream, 'failed', now);
      log.warn?.(`[chatwoot] handoff failed: ${error?.message}`);
      return { ok: false, reason: 'CHATWOOT_UNAVAILABLE' };
    }

    // Each staff recipient gets a separate WhatsApp job, independent of the Chatwoot assignee.
    let alertState = 'not_configured';
    const alertJobs = [];
    if (alertNumbers.length && alertSender) {
      const text = [
        '🔔 Human support requested',
        `Customer: ${alert?.customerName || 'Unknown (not signed in / not linked)'}`,
        `Contact: ${alert?.contact || 'not available'}`,
        `Channel: ${channel === 'whatsapp' ? 'WhatsApp' : 'Website (Flo)'}`,
        `Reason: ${reason}`,
        `Requested: ${karachiTime(now)}`,
        `Flo paused until: ${karachiTime(until)}`,
        `Open: ${client.conversationUrl(cid)}`,
      ].join('\n');
      const results = await Promise.allSettled(
        alertNumbers.map((to) => alertSender(to, text, { key: `handoff:${handoff._id}` }, now)),
      );
      for (const result of results) {
        if (result.status === 'fulfilled' && result.value?._id) {
          alertJobs.push(result.value._id);
        } else {
          log.warn?.(`[chatwoot] handoff ${handoff._id}: could not queue a staff alert`);
        }
      }
      alertState =
        alertJobs.length === alertNumbers.length
          ? 'queued'
          : alertJobs.length
            ? 'partial'
            : 'failed';
    }
    await store.setAlert(handoff._id, {
      state: alertState,
      job: alertJobs[0] ?? null,
      jobs: alertJobs,
    });
    return {
      ok: true,
      handoff: { ...handoff, alert: { state: alertState } },
      until,
      conversationId: cid,
    };
  }

  /** Ends the handoff of a stream on request (vendor action or API). */
  async function resume(stream, by = 'handed_back', now = new Date()) {
    const ended = await store.end(stream, by, now);
    if (ended) await announceReturn(ended, by);
    return Boolean(ended);
  }

  // ---- webhook -------------------------------------------------------------------------------

  const secrets = {
    whatsapp: env.CHATWOOT_WEBHOOK_SECRET_WHATSAPP,
    web: env.CHATWOOT_WEBHOOK_SECRET_WEB,
    support: env.CHATWOOT_WEBHOOK_SECRET_SUPPORT,
  };
  const inboxIds = {
    whatsapp: env.CHATWOOT_INBOX_WHATSAPP,
    web: env.CHATWOOT_INBOX_WEB,
    support: env.CHATWOOT_INBOX_SUPPORT,
  };

  async function once(key, event, fn) {
    try {
      await ChatwootWebhookEvent.create({ key, event, receivedAt: new Date() });
    } catch (error) {
      if (error?.code === 11000) return { duplicate: true };
      throw error;
    }
    try {
      const outcome = await fn();
      await ChatwootWebhookEvent.updateOne(
        { key },
        { $set: { outcome: outcome?.outcome ?? 'ok' } },
      );
      return outcome;
    } catch (error) {
      // Let Chatwoot's retry (or a re-send) try again.
      await ChatwootWebhookEvent.deleteOne({ key });
      throw error;
    }
  }

  function agentText(payload) {
    const parts = [String(payload.content ?? '').trim()];
    for (const a of payload.attachments ?? []) {
      if (a?.data_url) parts.push(`📎 ${a.data_url}`);
    }
    return parts.filter(Boolean).join('\n').slice(0, 4000);
  }

  async function handleEvent(inboxKey, payload) {
    const event = payload?.event;
    const inboxId = payload?.inbox?.id ?? payload?.conversation?.inbox_id ?? payload?.inbox_id;
    if (inboxIds[inboxKey] && inboxId && Number(inboxId) !== Number(inboxIds[inboxKey])) {
      return { outcome: 'ignored', reason: 'INBOX_MISMATCH' };
    }
    if (event === 'message_created') {
      const sender = payload.sender ?? {};
      if (payload.message_type !== 'outgoing')
        return { outcome: 'ignored', reason: 'NOT_OUTGOING' };
      if (payload.private) return { outcome: 'ignored', reason: 'PRIVATE_NOTE' };
      if (payload.content_attributes?.rentflow)
        return { outcome: 'ignored', reason: 'OWN_MESSAGE' };
      if (sender.type && sender.type !== 'user')
        return { outcome: 'ignored', reason: 'NOT_A_PERSON' };
      if (env.CHATWOOT_BRIDGE_USER_ID && Number(sender.id) === env.CHATWOOT_BRIDGE_USER_ID) {
        return { outcome: 'ignored', reason: 'OWN_MESSAGE' };
      }
      const conversationId = payload.conversation?.id;
      const thread = conversationId ? await bridge.threadByConversation(conversationId) : null;
      if (!thread) return { outcome: 'ignored', reason: 'UNKNOWN_CONVERSATION' };
      const handler = handlers[thread.kind];
      if (!handler?.agentReply) return { outcome: 'ignored', reason: 'NO_HANDLER' };
      const text = agentText(payload);
      if (!text) return { outcome: 'ignored', reason: 'EMPTY' };
      return once(`msg:${payload.id}`, event, async () => {
        const now = new Date();
        const channel = CHANNEL_OF[thread.kind];
        if (channel) {
          // A reply on a resolved conversation is a sign-off, not a takeover.
          const takeover = payload.conversation?.status !== 'resolved';
          await store.humanReplied(
            { stream: thread.stream, channel, conversationId, takeover },
            now,
          );
        }
        const result = await handler.agentReply({
          thread,
          text,
          chatwootMessageId: payload.id,
          agent: { id: sender.id, name: sender.name ?? null, email: sender.email ?? null },
          now,
        });
        // Stored in RentFlow: the website and the customer inbox show it at once.
        if (result?.delivered) {
          await bridge.enqueue({
            key: `status:${payload.id}:delivered`,
            stream: thread.stream,
            op: 'message_status',
            data: { messageId: payload.id, status: 'delivered' },
          });
        }
        return { outcome: result?.outcome ?? 'delivered' };
      });
    }
    if (event === 'conversation_status_changed') {
      const conversationId = payload.id ?? payload.conversation?.id;
      const thread = conversationId ? await bridge.threadByConversation(conversationId) : null;
      if (!thread) return { outcome: 'ignored', reason: 'UNKNOWN_CONVERSATION' };
      const status = payload.status;
      if (status !== 'resolved' && status !== 'pending')
        return { outcome: 'ignored', reason: 'STATUS' };
      if (CHANNEL_OF[thread.kind]) {
        const ended = await store.end(
          thread.stream,
          status === 'resolved' ? 'resolved' : 'handed_back',
        );
        return { outcome: ended ? 'flo_resumed' : 'no_handoff' };
      }
      await handlers[thread.kind]?.statusChanged?.({ thread, status });
      return { outcome: 'status_applied' };
    }
    return { outcome: 'ignored', reason: 'EVENT' };
  }

  function webhookRoutes() {
    const router = Router();
    router.post('/webhook/:inbox', async (req, res) => {
      const inboxKey = req.params.inbox;
      if (!enabled || !(inboxKey in secrets)) throw ApiError.notFound();
      const ok = verifyChatwootSignature(
        req.rawBody,
        {
          signature: req.get('x-chatwoot-signature'),
          timestamp: req.get('x-chatwoot-timestamp'),
        },
        secrets[inboxKey],
      );
      if (!ok) throw new ApiError(401, 'CHATWOOT_SIGNATURE_INVALID', 'Invalid webhook signature');
      const result = await handleEvent(inboxKey, req.body);
      res.json({
        ok: true,
        ...(result?.duplicate ? { duplicate: true } : {}),
        outcome: result?.outcome ?? null,
      });
    });
    return router;
  }

  // ---- sweep ---------------------------------------------------------------------------------

  const JOB_STATE = (job) => {
    if (job.status === 'suppressed' || job.status === 'failed') return 'failed';
    const p = job.providerStatus?.state;
    if (p === 'read') return 'read';
    if (p === 'delivered' || job.confirmedDeliveredAt) return 'delivered';
    // `delivered` on the job = the provider accepted it (WhatsApp: one tick).
    if (job.status === 'delivered') return 'sent';
    return null;
  };

  async function sweep(now = new Date()) {
    if (!enabled) return { resumed: 0, statuses: 0 };
    let resumed = 0;
    for (const h of await store.expired(now)) {
      const ended = await store.end(h.stream, 'timeout', now);
      if (ended) {
        await announceReturn(ended, 'timeout');
        resumed += 1;
      }
    }
    // WhatsApp delivery and read states of mirrored messages (Flo's and people's replies).
    let statuses = 0;
    const jobs = await NotificationJob.find({
      origin: 'conversation',
      'conversation.chatwootMessageId': op({ $ne: null }),
      updatedAt: op({ $gte: new Date(now.getTime() - 2 * 86_400_000) }),
    })
      .select('status providerStatus confirmedDeliveredAt conversation suppressedReason')
      .limit(200)
      .lean();
    for (const job of jobs) {
      const state = JOB_STATE(job);
      if (!state || job.conversation.chatwootState === state) continue;
      const queued = await bridge.enqueue({
        key: `status:${job._id}:${state}`,
        stream: `wa:${job.conversation.contact}`,
        op: 'message_status',
        data: {
          messageId: job.conversation.chatwootMessageId,
          status: state,
          ...(state === 'failed' && { error: `Not sent (${job.suppressedReason ?? job.status})` }),
        },
      });
      if (queued) {
        await NotificationJob.updateOne(
          { _id: job._id },
          { $set: { 'conversation.chatwootState': state } },
        );
        statuses += 1;
      }
    }
    return { resumed, statuses };
  }

  /** Called by the outbox worker after an item reached Chatwoot. */
  async function onDelivered(item, result) {
    if (item.data?.jobId && result?.messageId) {
      await NotificationJob.updateOne(
        { _id: item.data.jobId },
        { $set: { 'conversation.chatwootMessageId': result.messageId } },
      );
    }
    if (item.data?.localMessageId && result?.messageId) {
      await Message.updateOne(
        { _id: item.data.localMessageId },
        { $set: { chatwootMessageId: result.messageId } },
      );
    }
  }

  return {
    enabled,
    bridge,
    store,
    register,
    setAlertSender,
    pauseState,
    requestHandoff,
    resume,
    handleEvent,
    webhookRoutes,
    sweep,
    drain: (opts) => bridge.drain({ ...opts, onDelivered }),
    activeHandoffs: () => FloHandoff.countDocuments({ status: 'active' }),
    publicUrl: client?.publicUrl ?? null,
    supportInboxUrl:
      client && env.CHATWOOT_INBOX_SUPPORT ? client.inboxUrl(env.CHATWOOT_INBOX_SUPPORT) : null,
  };
}

/** A disabled stand-in (tests, local development without Chatwoot). */
export const DISABLED_CHATWOOT = Object.freeze({
  enabled: false,
  register() {},
  setAlertSender() {},
  pauseState: async () => ({ active: false }),
  requestHandoff: async () => ({ ok: false, reason: 'DISABLED' }),
  resume: async () => false,
  sweep: async () => ({}),
  drain: async () => ({}),
  bridge: { enabled: false, enqueue: async () => false },
  publicUrl: null,
  supportInboxUrl: null,
});
