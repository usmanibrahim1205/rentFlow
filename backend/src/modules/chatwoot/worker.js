/**
 * Chatwoot background work, in the API process:
 *   every 3 s   deliver the outbox (in order per conversation, with retries)
 *   every 30 s  end handoffs whose pause ran out (Flo returns), pass WhatsApp delivery
 *               and read states to Chatwoot
 * Both are idempotent and safe with more than one process (atomic claims, unique keys).
 * A Chatwoot outage only delays mirroring; nothing else in RentFlow waits for it.
 */
export function startChatwootWorker({ chatwoot, drainMs = 3000, sweepMs = 30_000, log = console }) {
  if (!chatwoot?.enabled) return () => {};
  let stopped = false;
  let draining = false;
  let sweeping = false;
  const drain = async () => {
    if (draining || stopped) return;
    draining = true;
    try {
      await chatwoot.drain({ limit: 25 });
    } catch (error) {
      log.error?.(`[chatwoot] outbox pass failed: ${error?.code ?? error?.message}`);
    } finally {
      draining = false;
    }
  };
  const sweep = async () => {
    if (sweeping || stopped) return;
    sweeping = true;
    try {
      await chatwoot.sweep();
    } catch (error) {
      log.error?.(`[chatwoot] sweep failed: ${error?.code ?? error?.message}`);
    } finally {
      sweeping = false;
    }
  };
  const a = setInterval(drain, drainMs);
  const b = setInterval(sweep, sweepMs);
  a.unref?.();
  b.unref?.();
  return () => {
    stopped = true;
    clearInterval(a);
    clearInterval(b);
  };
}
