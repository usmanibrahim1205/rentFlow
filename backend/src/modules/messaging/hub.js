/**
 * Batch C: in-process fan-out for Server-Sent Event streams.
 *
 * Channels are derived ONLY on the server from the authenticated account:
 *   customer:<userId>   a customer's own conversations
 *   shop:<shopKey>      the shop inbox (every active staff account)
 * A client never names a channel or a conversation to subscribe to, so it cannot listen to
 * anyone else's traffic. Events carry hints only ({conversation, seq, unread…}) — never
 * message text; clients fetch content through the authorized REST endpoints.
 *
 * LIMITATION: this hub lives in one Node process. With several API instances, a message
 * sent through instance A does not push to streams held by instance B; those clients still
 * catch up on their next reconnect or periodic resync (see docs/BATCH-C-REPORT.md §5).
 */
export function createMessagingHub({ maxStreams = 1000, maxStreamsPerUser = 5 } = {}) {
  const channels = new Map(); // channel → Set<client>
  const byUser = new Map(); // userId → client[] (oldest first)
  let total = 0;

  function add(client) {
    if (total >= maxStreams) return { ok: false, reason: 'CAPACITY' };
    const mine = byUser.get(client.userId) ?? [];
    // A user's oldest stream is replaced (tabs that were closed without a clean disconnect).
    while (mine.length >= maxStreamsPerUser) {
      const oldest = mine.shift();
      remove(oldest, { quiet: true });
      oldest.close('replaced');
    }
    mine.push(client);
    byUser.set(client.userId, mine);
    for (const channel of client.channels) {
      const set = channels.get(channel) ?? new Set();
      set.add(client);
      channels.set(channel, set);
    }
    total += 1;
    return { ok: true };
  }

  function remove(client, { quiet = false } = {}) {
    if (client.removed) return;
    client.removed = true;
    for (const channel of client.channels) {
      const set = channels.get(channel);
      if (!set) continue;
      set.delete(client);
      if (set.size === 0) channels.delete(channel);
    }
    const mine = byUser.get(client.userId);
    if (mine && !quiet) {
      const index = mine.indexOf(client);
      if (index >= 0) mine.splice(index, 1);
    }
    if (mine && mine.length === 0) byUser.delete(client.userId);
    total -= 1;
  }

  function publish(channel, type, data) {
    const set = channels.get(channel);
    if (!set) return 0;
    for (const client of set) client.send(type, data);
    return set.size;
  }

  return {
    add,
    remove,
    publish,
    /** Ends every stream of a user (sign-out everywhere, account disabled). */
    closeUser(userId, reason = 'session_ended') {
      for (const client of [...(byUser.get(String(userId)) ?? [])]) {
        remove(client);
        client.close(reason);
      }
    },
    stats: () => ({ streams: total, channels: channels.size }),
  };
}

export const customerChannel = (userId) => `customer:${userId}`;
export const shopChannel = (shopKey) => `shop:${shopKey}`;
