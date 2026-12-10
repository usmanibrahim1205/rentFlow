import { sweepSecurityPayloads } from '../accountSecurity/challenges.js';
import { adoptWaitingJobs, getDeliveryControl, transferDeliveryOwner } from './control.js';
import { AutomationHealth } from './n8n.models.js';
import { repushReadyEvents, returnHandoffEvents } from './handoff.js';
import { runReminders } from './reminders.js';
import { evaluateWaitlist } from './waitlist.js';
import { deliverJobs, processEvents, recoverExpiredJobs, workerId } from './worker.js';

const REMINDER_EVERY_MS = 60_000;
const WAITLIST_EVERY_MS = 5 * 60_000;
/** n8n's scheduler counts as running while its heartbeat is at most this old. */
export const SCHEDULER_STALE_MS = 15 * 60_000;

/**
 * Milestone D — who runs a schedule (reminders, waitlist evaluation) right now.
 *
 * While events are routed by RentFlow, RentFlow runs them. Once routing belongs to n8n, n8n's
 * W3/W5 run them and RentFlow stands back — unless n8n's scheduler has stopped reporting
 * (heartbeat older than 15 minutes), in which case RentFlow runs them as a safety net. Running
 * both at once cannot duplicate anything (deterministic event keys, stale-moment cut-off and
 * delivery-time re-checks), so the fallback only trades tidiness for continuity.
 */
export async function scheduleRunner(control, name, now = new Date()) {
  if (control.eventRouting !== 'n8n') return 'rentflow';
  const beat = await AutomationHealth.findOne({ kind: 'workflow', name }).lean();
  const alive = beat && now - new Date(beat.receivedAt) <= SCHEDULER_STALE_MS;
  return alive ? 'n8n' : 'rentflow-fallback';
}

/**
 * One pass of all automation work. Each step is independently safe to run in
 * several processes (atomic claims, unique keys, conditional updates).
 */
export async function runAutomationCycle({
  env,
  providers,
  worker,
  now = new Date(),
  state = {},
  notifier = null,
}) {
  const result = { recovered: await recoverExpiredJobs(now) };
  // Account-security hygiene: expired challenges are never delivered; sealed payloads are
  // destroyed once their job ends (RentFlow-owned data, whoever the delivery owner is).
  result.securityPayloads = await sweepSecurityPayloads(now);
  // Jobs planned while ownership was changing are never stranded.
  const control = await getDeliveryControl(env);
  result.adoption = await adoptWaitingJobs(control.deliveryOwner, now);
  result.events = await processEvents({ env, worker, notifier });
  if (!state.lastReminders || now - state.lastReminders >= REMINDER_EVERY_MS) {
    state.lastReminders = now;
    const runner = await scheduleRunner(control, 'reminder-scheduler', now);
    if (runner === 'n8n') {
      result.reminders = { skipped: 'N8N_SCHEDULER' };
    } else {
      result.reminders = await runReminders({ now });
      if (runner === 'rentflow-fallback') result.reminders.fallback = true;
      result.events += await processEvents({ env, worker, notifier });
    }
  }
  if (!state.lastWaitlist || now - state.lastWaitlist >= WAITLIST_EVERY_MS) {
    state.lastWaitlist = now;
    // Safety net for availability changes that have no dedicated event.
    const runner = await scheduleRunner(control, 'waitlist-evaluator', now);
    if (runner === 'n8n') {
      result.waitlist = { skipped: 'N8N_SCHEDULER' };
    } else {
      result.waitlist = await evaluateWaitlist({ now });
      if (runner === 'rentflow-fallback') result.waitlist.fallback = true;
      result.events += await processEvents({ env, worker, notifier });
    }
  }
  // n8n handoff: re-push events whose webhook push failed; hand events back to
  // RentFlow's planner if routing returned to RentFlow.
  result.handoff = {
    repushed: (await repushReadyEvents({ notifier, now })).pushed,
    returned: await returnHandoffEvents({ env, now }),
  };
  // Express delivers only while it is the single active owner (checked inside
  // deliverJobs against the persistent delivery control, not this process's env).
  result.delivered = await deliverJobs({ env, providers, worker });
  return result;
}

/**
 * Makes the persistent delivery owner follow this process's DELIVERY_OWNER at
 * start-up (the documented way to change owner is still the environment, or
 * `npm run automation:control -- owner <express|n8n>`). The change itself is
 * safe at any moment: see transferDeliveryOwner.
 */
export async function reconcileDeliveryOwner({ env, logger = console }) {
  const result = await transferDeliveryOwner(env.DELIVERY_OWNER, { env, by: 'startup' });
  if (result.changed) {
    logger.warn(
      `Automation: delivery owner changed to ${result.owner} (epoch ${result.epoch}); ` +
        `${result.adopted} waiting job(s) adopted, ${result.parked} parked for review.`,
    );
  } else if (result.adopted || result.parked) {
    logger.log(
      `Automation: ${result.adopted} waiting job(s) adopted by ${result.owner}, ${result.parked} parked.`,
    );
  }
  return result;
}

/** Periodic worker for the API process. Overlapping ticks are skipped; errors logged. */
export function startAutomationWorker({ env, providers, notifier = null, logger = console }) {
  if (!env.AUTOMATION_WORKER_ENABLED) {
    logger.warn('Automation worker disabled (AUTOMATION_WORKER_ENABLED=false).');
    return () => {};
  }
  const worker = workerId();
  const state = {};
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const r = await runAutomationCycle({ env, providers, worker, state, notifier });
      if (r.delivered || r.recovered) {
        logger.log(`Automation: ${r.delivered} delivered, ${r.recovered} recovered.`);
      }
    } catch (error) {
      logger.error(`Automation cycle failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  reconcileDeliveryOwner({ env, logger })
    .catch((error) => logger.error(`Could not reconcile the delivery owner: ${error.message}`))
    .finally(tick);
  const timer = setInterval(tick, env.AUTOMATION_WORKER_SECONDS * 1000);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
