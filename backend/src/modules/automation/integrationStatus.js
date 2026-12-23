import { NotificationJob } from './automation.models.js';
import { HEALTH_STALE_MS, providerHealthByChannel } from './control.js';
import { AutomationHealth } from './n8n.models.js';
import { quietHoursState } from './quietHours.js';

/**
 * The status cards of the vendor Automation page.
 *
 * Email and WhatsApp are described by the ONE active sender. While that is the Express worker,
 * this process's provider adapters answer (EMAIL_PROVIDER / WHATSAPP_PROVIDER). While it is n8n,
 * those adapters send nothing, so the answer comes from the delivery control, the live gates,
 * n8n's own reports and the last message a real provider accepted.
 *
 * "Live" is never claimed from configuration alone: it needs a healthy provider report or a
 * message that a live provider really accepted. No secrets and no personal data.
 */

const PROVIDER_NAMES = { brevo: 'Brevo', waha: 'WAHA', resend: 'Resend' };
const STALE_MINUTES = HEALTH_STALE_MS / 60_000;

/** When a live provider last accepted a message, per channel (acceptance, not arrival). */
async function lastLiveAcceptance() {
  const rows = await NotificationJob.aggregate([
    { $match: { status: 'delivered', environment: 'live' } },
    { $group: { _id: '$channel', at: { $max: '$deliveredAt' } } },
  ]);
  return Object.fromEntries(rows.map((row) => [row._id, row.at]));
}

function describeN8nChannel(channel, { env, control, engine, health, lastAcceptedAt, now }) {
  const settings = control.channels?.[channel] ?? {};
  const snapshot = health[channel];
  const provider = snapshot?.name ?? 'n8n';
  const name = PROVIDER_NAMES[snapshot?.name] ?? 'its provider';
  const reported = snapshot && !snapshot.stale ? snapshot.state : 'unknown';
  const liveEnabled =
    channel === 'email' ? env.N8N_LIVE_EMAIL_ENABLED : env.N8N_LIVE_WHATSAPP_ENABLED;
  const answer = (state, detail) => ({ provider, state, detail, lastAcceptedAt });

  if (!env.N8N_SERVICE_TOKEN)
    return answer('misconfigured', 'n8n is the sender, but N8N_SERVICE_TOKEN is not set.');
  if (settings.enabled === false)
    return answer('disabled', 'This channel is switched off in the delivery controls.');
  if (control.pause?.all || settings.paused) {
    const reason = control.pause?.all ? control.pause.reason : settings.pausedReason;
    return answer('paused', `Messages wait until delivery resumes.${reason ? ` ${reason}` : ''}`);
  }
  if (!liveEnabled)
    return answer('mock', 'Live sending through n8n is off; messages only reach a simulator.');
  if (!engine.reporting)
    return answer('silent', 'n8n sends these messages but is not reporting to RentFlow.');
  if (reported === 'unavailable')
    return answer('unavailable', `n8n reports that ${name} is unavailable. Messages wait.`);
  if (reported === 'degraded') return answer('degraded', `n8n reports problems with ${name}.`);

  const quiet = channel === 'whatsapp' ? quietHoursState(control.quietHours, now) : null;
  const waiting = quiet?.active
    ? ` Quiet hours until ${control.quietHours.end}: notifications wait.`
    : '';
  if (env.N8N_LIVE_RECIPIENT_MODE !== 'public' || (settings.audience ?? 'allowlist') !== 'verified')
    return answer(
      'limited',
      `n8n sends through ${name}, but only to approved recipients.${waiting}`,
    );
  if (reported === 'healthy') return answer('live', `n8n sends through ${name}.${waiting}`);
  return answer(
    lastAcceptedAt ? 'live_unchecked' : 'configured',
    `n8n sends through ${name}. The provider’s health could not be checked.${waiting}`,
  );
}

function describeEngine({ env, control, engine }) {
  const { lastReportAt } = engine;
  if (!env.N8N_SERVICE_TOKEN)
    return {
      state: 'disabled',
      detail: 'N8N_SERVICE_TOKEN is not set; integration endpoints are off.',
      lastReportAt,
    };
  const role =
    control.deliveryOwner === 'n8n'
      ? 'n8n delivers email/WhatsApp jobs'
      : 'the RentFlow worker delivers jobs';
  if (!lastReportAt)
    return {
      state: 'configured',
      detail: `Integration endpoints enabled; ${role}. n8n has not reported to RentFlow yet.`,
      lastReportAt,
    };
  if (!engine.reporting)
    return {
      state: 'silent',
      detail: `No report from n8n for over ${STALE_MINUTES} minutes; ${role}.`,
      lastReportAt,
    };
  if (engine.problems.length)
    return {
      state: 'degraded',
      detail: `n8n is running but reports problems in: ${engine.problems.join(', ')}.`,
      lastReportAt,
    };
  return { state: 'running', detail: `n8n is reporting to RentFlow; ${role}.`, lastReportAt };
}

/** { providers: { email, whatsapp, inApp }, n8n } for GET /vendor/automation/status. */
export async function integrationStatus({ env, providers, control, now = new Date() }) {
  const viaN8n = control.deliveryOwner === 'n8n';
  const [reports, health, accepted] = await Promise.all([
    AutomationHealth.find({}, { kind: 1, name: 1, state: 1, receivedAt: 1 })
      .sort({ receivedAt: -1 })
      .lean(),
    viaN8n ? providerHealthByChannel(now) : null,
    viaN8n ? lastLiveAcceptance() : null,
  ]);
  const fresh = reports.filter((r) => now - r.receivedAt <= HEALTH_STALE_MS);
  const engine = {
    lastReportAt: reports[0]?.receivedAt ?? null,
    reporting: fresh.length > 0,
    problems: fresh
      .filter((r) => r.kind === 'workflow' && ['degraded', 'unavailable'].includes(r.state))
      .map((r) => r.name),
  };
  const channel = (name) =>
    viaN8n
      ? describeN8nChannel(name, {
          env,
          control,
          engine,
          health,
          lastAcceptedAt: accepted[name] ?? null,
          now,
        })
      : providers[name].describe();
  return {
    providers: {
      email: channel('email'),
      whatsapp: channel('whatsapp'),
      inApp: {
        provider: 'rentflow',
        state: 'active',
        detail: 'Stored in RentFlow and shown in the app.',
      },
    },
    n8n: describeEngine({ env, control, engine }),
  };
}
