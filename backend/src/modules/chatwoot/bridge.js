import { openPayload, sealPayload } from '../accountSecurity/secrets.js';
import { op } from '../../utils/query.js';
import { ChatwootOutbox, ChatwootThread, FloHandoff } from './chatwoot.models.js';
import { ChatwootError, createChatwootClient } from './client.js';

/**
 * RentFlow → Chatwoot mirroring.
 *
 * Callers `enqueue` after their own write has succeeded; enqueue never throws (a Chatwoot
 * problem must not fail a booking, a message or an AI answer). The worker delivers the
 * outbox in creation order PER STREAM (a later item waits while an earlier one is retried),
 * so a conversation always reads in the right order in Chatwoot. Delivery is at-least-once
 * with a duplicate check: a retried message first looks for its own `source_id` in the
 * conversation, so a crash between "created in Chatwoot" and "marked done" does not post it
 * twice.
 *
 * An agent may delete a conversation in Chatwoot. The next message of that stream then opens
 * a new one (earlier messages stay in RentFlow only); status changes and notes for the
 * deleted one are dropped.
 */

const MAX_ATTEMPTS = 25;
const LEASE_MS = 60_000;
const notFound = (error) => error instanceof ChatwootError && error.status === 404;
const backoffMs = (attempt) => Math.min(5_000 * 2 ** Math.max(0, attempt - 1), 30 * 60_000);

export const INBOX_KEY = Object.freeze({
  wa: 'whatsapp',
  web: 'web',
  msg: 'support',
  issue: 'support',
});

export function createChatwootBridge({ env, client = createChatwootClient(env), log = console }) {
  const enabled = Boolean(client);
  const inboxId = (kind) =>
    ({
      wa: env.CHATWOOT_INBOX_WHATSAPP,
      web: env.CHATWOOT_INBOX_WEB,
      msg: env.CHATWOOT_INBOX_SUPPORT,
      issue: env.CHATWOOT_INBOX_SUPPORT,
    })[kind] ?? null;
  const kindOf = (stream) => String(stream).split(':')[0];

  // ---- enqueue ---------------------------------------------------------------------------------

  /**
   * Queues one item. `text` is sealed at rest. Duplicate keys are ignored (idempotent callers).
   * Returns true when queued (or already queued), false when disabled or on a storage error.
   */
  async function enqueue({ key, stream, op: operation, data = {}, text = null, subject = null }) {
    if (!enabled || !inboxId(kindOf(stream))) return false;
    try {
      await ChatwootOutbox.create({
        key,
        stream,
        op: operation,
        data,
        subject,
        sealed: text == null ? null : sealPayload(env, { text: String(text).slice(0, 8000) }),
      });
      return true;
    } catch (error) {
      if (error?.code === 11000) return true;
      log.error?.(
        `[chatwoot] could not queue ${operation}: ${error?.code ?? error?.name ?? 'Error'}`,
      );
      return false;
    }
  }

  // ---- threads ---------------------------------------------------------------------------------

  async function findOrCreateContact(subject) {
    const found = await client.findContact(subject.identifier).catch((error) => {
      if (notFound(error)) return null;
      throw error;
    });
    if (found) return found;
    const fields = {
      identifier: subject.identifier,
      name: subject.name || 'RentFlow customer',
      ...(subject.email && { email: subject.email }),
      ...(subject.phone && { phone_number: subject.phone }),
      ...(subject.attributes && { custom_attributes: subject.attributes }),
    };
    try {
      return await client.createContact(fields);
    } catch (error) {
      // The e-mail or phone may already belong to a contact Chatwoot created itself (e.g. the
      // customer e-mailed support first): never guess — create the contact without them.
      if (error instanceof ChatwootError && error.status === 422) {
        const { email: _e, phone_number: _p, ...rest } = fields;
        return client.createContact(rest);
      }
      throw error;
    }
  }

  /** Creates the Chatwoot conversation of a stream and records it. Returns the thread. */
  async function openConversation({ stream, inbox, contactId, sourceId, labels }, subject) {
    const kind = kindOf(stream);
    const forFlo = kind === 'wa' || kind === 'web';
    // Only a replaced conversation can have a handoff in progress already.
    const withPerson = forFlo && (await FloHandoff.exists({ stream, status: 'active' }));
    const conversation = await client.createConversation({
      source_id: sourceId,
      inbox_id: inbox,
      contact_id: contactId,
      // AI inboxes: Flo is handling it (pending) until a person is needed.
      status: forFlo && !withPerson ? 'pending' : 'open',
      additional_attributes: subject?.conversationAttributes ?? {},
      custom_attributes: subject?.conversationCustom ?? {},
    });
    await ChatwootThread.updateOne(
      { stream },
      { $set: { conversationId: conversation.id, contactId, sourceId, labels } },
    );
    const shown = withPerson ? [...labels, 'human-support'] : labels;
    if (shown.length) await client.setLabels(conversation.id, shown).catch(() => null);
    return ChatwootThread.findOne({ stream }).lean();
  }

  /** The Chatwoot conversation for a stream, created on first use (race-safe). */
  async function ensureThread(stream, subject) {
    const kind = kindOf(stream);
    const thread = await ChatwootThread.findOne({ stream }).lean();
    if (thread?.conversationId) return thread;
    if (!subject) throw new ChatwootError(0, 'SUBJECT_MISSING');
    const inbox = inboxId(kind);
    const contact = thread?.contactId
      ? { id: thread.contactId }
      : await findOrCreateContact(subject);
    const sourceId = thread?.sourceId ?? `rf-${stream.replace(':', '-')}`;
    if (!thread?.sourceId) {
      await client.createContactInbox(contact.id, inbox, sourceId).catch((error) => {
        // Already linked (a previous attempt got this far).
        if (!(error instanceof ChatwootError && error.status === 422)) throw error;
      });
    }
    await ChatwootThread.updateOne(
      { stream },
      {
        $setOnInsert: {
          stream,
          kind,
          localId: subject.localId,
          inboxId: inbox,
        },
        $set: { contactId: contact.id, sourceId, customer: subject.customer ?? null },
      },
      { upsert: true },
    );
    return openConversation(
      { stream, inbox, contactId: contact.id, sourceId, labels: subject.labels ?? [] },
      subject,
    );
  }

  /** Whether Chatwoot confirms that a conversation no longer exists (throws when unsure). */
  async function conversationDeleted(conversationId) {
    try {
      await client.getConversation(conversationId);
      return false;
    } catch (error) {
      if (notFound(error)) return true;
      throw error;
    }
  }

  /**
   * Points a stream whose conversation was deleted in Chatwoot at a new one. The thread keeps
   * its old id until the new conversation exists, so a failure here is simply retried.
   */
  async function replaceThread(thread, subject) {
    const { stream } = thread;
    const target = {
      stream,
      inbox: thread.inboxId,
      contactId: thread.contactId,
      sourceId: thread.sourceId,
      labels: subject?.labels ?? thread.labels ?? [],
    };
    let replaced;
    try {
      replaced = await openConversation(target, subject);
    } catch (error) {
      if (!notFound(error) || !subject) throw error;
      // The contact was deleted (or merged) as well. Chatwoot may still hold the old source id
      // for the previous contact, so the new one gets its own.
      const contact = await findOrCreateContact(subject);
      const sourceId = `rf-${stream.replace(':', '-')}-${contact.id}`;
      replaced = await openConversation({ ...target, contactId: contact.id, sourceId }, subject);
    }
    log.info?.(
      `[chatwoot] conversation ${thread.conversationId} was deleted; ${stream} continues in ${replaced.conversationId}`,
    );
    return replaced;
  }

  // ---- delivery ----------------------------------------------------------------------------------

  async function alreadyPosted(conversationId, sourceId) {
    // The conversation's latest messages (Chatwoot returns the newest page).
    const r = await fetchMessages(conversationId).catch(() => null);
    const found = r?.find?.((m) => m.source_id === sourceId);
    return found ?? null;
  }
  async function fetchMessages(conversationId) {
    const url = `${env.CHATWOOT_API_URL.replace(/\/$/, '')}/api/v1/accounts/${env.CHATWOOT_ACCOUNT_ID}/conversations/${conversationId}/messages`;
    const r = await fetch(url, {
      headers: { api_access_token: env.CHATWOOT_API_TOKEN, accept: 'application/json' },
      signal: AbortSignal.timeout(env.CHATWOOT_TIMEOUT_MS),
    });
    if (!r.ok) return null;
    return (await r.json())?.payload ?? null;
  }

  async function deliver(item) {
    const thread = await ensureThread(item.stream, item.subject);
    try {
      return await post(item, thread);
    } catch (error) {
      if (!notFound(error)) throw error;
      // The message went with its conversation: there is no state left to show.
      if (item.op === 'message_status') return { skipped: 'MESSAGE_DELETED' };
      if (!(await conversationDeleted(thread.conversationId))) throw error;
      // Only a message is worth a new conversation.
      if (item.op !== 'message') return { skipped: 'CONVERSATION_DELETED' };
      return post(item, await replaceThread(thread, item.subject));
    }
  }

  /** Performs one item's Chatwoot call in the given thread. */
  async function post(item, thread) {
    const cid = thread.conversationId;
    const d = item.data ?? {};
    switch (item.op) {
      case 'message':
      case 'note': {
        const text = openPayload(env, item.sealed)?.text;
        if (!text) return { skipped: 'TEXT_UNAVAILABLE' };
        const sourceId = `rf:${item.key}`.slice(0, 250);
        if (item.attempts > 1) {
          const existing = await alreadyPosted(cid, sourceId);
          if (existing) return { messageId: existing.id, conversationId: cid, replayed: true };
        }
        const isNote = item.op === 'note';
        const message = await client.createMessage(
          cid,
          {
            content: text,
            message_type: isNote
              ? 'outgoing'
              : d.direction === 'incoming'
                ? 'incoming'
                : 'outgoing',
            private: isNote,
            source_id: sourceId,
            content_attributes: { rentflow: { origin: d.origin ?? item.op } },
          },
          !isNote && d.direction !== 'incoming' && d.as === 'bot' ? 'bot' : 'api',
        );
        return { messageId: message?.id ?? null, conversationId: cid };
      }
      case 'labels':
        await client.addLabels(cid, d.labels ?? []);
        return { conversationId: cid };
      case 'status':
        await client.toggleStatus(cid, d.status);
        return { conversationId: cid };
      case 'message_status':
        if (!d.messageId) return { skipped: 'NO_MESSAGE' };
        await client.updateMessageStatus(cid, d.messageId, d.status, d.error);
        return { conversationId: cid };
      case 'contact':
        if (thread.contactId) await client.updateContact(thread.contactId, d.fields ?? {});
        return { conversationId: cid };
      default:
        return { skipped: 'UNKNOWN_OP' };
    }
  }

  /** Runs one claimed item and records the outcome. Returns the result or null. */
  async function run(item, onDelivered) {
    const now = new Date();
    try {
      const result = await deliver(item);
      await ChatwootOutbox.updateOne(
        { _id: item._id },
        {
          $set: {
            status: result?.skipped ? 'skipped' : 'done',
            result,
            doneAt: now,
            leaseUntil: null,
          },
          $unset: { sealed: 1 },
        },
      );
      if (!result?.skipped) await onDelivered?.(item, result);
      return result;
    } catch (error) {
      const retryable = !(error instanceof ChatwootError) || error.retryable;
      const final = !retryable || item.attempts >= MAX_ATTEMPTS;
      await ChatwootOutbox.updateOne(
        { _id: item._id },
        {
          $set: {
            status: final ? 'failed' : 'pending',
            lastError: String(error?.message ?? error).slice(0, 300),
            nextAttemptAt: new Date(now.getTime() + backoffMs(item.attempts)),
            leaseUntil: null,
            ...(final && { doneAt: now }),
          },
          ...(final && { $unset: { sealed: 1 } }),
        },
      );
      if (final)
        log.warn?.(`[chatwoot] gave up on ${item.op} for ${item.stream}: ${error?.message}`);
      return null;
    }
  }

  async function claim(item, now) {
    return ChatwootOutbox.findOneAndUpdate(
      {
        _id: item._id,
        $or: [{ status: 'pending' }, { status: 'processing', leaseUntil: op({ $lt: now }) }],
      },
      {
        $set: { status: 'processing', leaseUntil: new Date(now.getTime() + LEASE_MS) },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' },
    )
      .select('+sealed')
      .lean();
  }

  /** Whether an earlier item of the same stream is still waiting (ordering). */
  const blockedByEarlier = (item) =>
    ChatwootOutbox.exists({
      stream: item.stream,
      status: op({ $in: ['pending', 'processing'] }),
      createdAt: op({ $lt: item.createdAt }),
    });

  /** Worker pass: delivers up to `limit` due items, oldest first, in order per stream. */
  async function drain({ limit = 25, onDelivered } = {}) {
    if (!enabled) return { delivered: 0 };
    const now = new Date();
    const due = await ChatwootOutbox.find({
      $or: [
        { status: 'pending', nextAttemptAt: op({ $lte: now }) },
        { status: 'processing', leaseUntil: op({ $lt: now }) },
      ],
    })
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit * 2)
      .lean();
    const seen = new Set();
    let delivered = 0;
    for (const candidate of due) {
      if (delivered >= limit) break;
      if (seen.has(candidate.stream)) continue; // one at a time per stream, in order
      seen.add(candidate.stream);
      if (await blockedByEarlier(candidate)) continue;
      const item = await claim(candidate, now);
      if (!item) continue;
      if (await run(item, onDelivered)) delivered += 1;
    }
    return { delivered };
  }

  /**
   * Delivers everything queued for one stream now (a handoff needs the conversation and its
   * history in Chatwoot before it can be escalated). Returns the thread, or throws.
   */
  async function flushStream(stream, subject, { onDelivered } = {}) {
    for (let i = 0; i < 40; i += 1) {
      const next = await ChatwootOutbox.findOne({
        stream,
        status: op({ $in: ['pending', 'processing'] }),
      })
        .sort({ createdAt: 1, _id: 1 })
        .lean();
      if (!next) break;
      const item = await claim(next, new Date());
      if (!item) {
        // The worker is delivering it right now: wait for it (never run it twice).
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
      const result = await run(item, onDelivered);
      if (!result) break; // failed: the handoff below still tries to create the thread
    }
    const thread = await ensureThread(stream, subject);
    // With nothing queued, nobody has noticed yet that the conversation was deleted.
    return (await conversationDeleted(thread.conversationId))
      ? replaceThread(thread, subject)
      : thread;
  }

  return {
    enabled,
    client,
    inboxId,
    enqueue,
    ensureThread,
    flushStream,
    drain,
    threadFor: (stream) => ChatwootThread.findOne({ stream }).lean(),
    threadByConversation: (conversationId) => ChatwootThread.findOne({ conversationId }).lean(),
  };
}
