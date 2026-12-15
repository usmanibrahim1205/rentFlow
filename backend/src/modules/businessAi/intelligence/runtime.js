/**
 * Batch AI-4 — the configured briefing / inventory services, registered once by the API
 * (same provider as Flo for Business). The scheduled reminder run reaches the briefing
 * through here, so `runReminders()` keeps its signature for n8n W3 and the in-process runner.
 * No static imports: the automation module must not load the AI stack eagerly.
 */
let runtime = null;

export function configureBusinessIntelligence({ env, briefing, inventory }) {
  runtime = { env, briefing, inventory };
  return runtime;
}

export const businessIntelligence = () => runtime;

/** Scheduled daily WhatsApp briefing (0 when not configured, disabled, not due or done). */
export async function runScheduledBriefing(now = new Date()) {
  if (!runtime?.briefing) return 0;
  const { scheduleDailyBriefing } = await import('./delivery.js');
  return scheduleDailyBriefing({ env: runtime.env, briefing: runtime.briefing, now });
}
