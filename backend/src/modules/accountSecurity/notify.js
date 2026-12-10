import { signEventPush } from '../automation/integrationAuth.js';

/**
 * RentFlow → n8n "an account-security message is waiting" wake-up (W13).
 *
 * The request carries no data at all — no user, address, token or job id: n8n answers it
 * by claiming due security messages through its authenticated RentFlow credential, so a
 * captured or replayed wake-up can only make n8n look for work earlier. It is signed like
 * the event push (60-second HS256 JWT, verified natively by n8n's Webhook node). Best
 * effort, never awaited by the request that created the message: W13's one-minute sweep
 * delivers anyway if the push is lost.
 */
export function createSecurityNotifier(env, { fetchImpl = globalThis.fetch } = {}) {
  if (!env.N8N_SECURITY_WEBHOOK_URL || !env.N8N_EVENT_WEBHOOK_TOKEN) return null;
  return {
    async wake() {
      try {
        const response = await fetchImpl(env.N8N_SECURITY_WEBHOOK_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'RentFlow-automation/1.0',
            authorization: `Bearer ${signEventPush(env.N8N_EVENT_WEBHOOK_TOKEN, {
              eventId: 'security-wake',
              type: 'security.wake',
            })}`,
          },
          body: '{"wake":true}',
          redirect: 'error',
          signal: AbortSignal.timeout(env.N8N_EVENT_WEBHOOK_TIMEOUT_MS),
        });
        await response.body?.cancel?.().catch(() => {});
        return { ok: response.ok };
      } catch {
        return { ok: false };
      }
    },
  };
}
