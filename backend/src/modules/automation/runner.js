import { runReminders } from './reminders.js';
import { evaluateWaitlist } from './waitlist.js';
import {
  adoptWaitingJobs,
  deliverJobs,
  processEvents,
  recoverExpiredJobs,
  workerId,
} from './worker.js';

const REMINDER_EVERY_MS = 60_000;
const WAITLIST_EVERY_MS = 5 * 60_000;

/**
 * One pass of all automation work. Each step is independently safe to run in
 * several processes (atomic claims, unique keys, conditional updates).
 */
export async function runAutomationCycle({ env, providers, worker, now = new Date(), state = {} }) {
  const result = { recovered: await recoverExpiredJobs(now) };
  result.events = await processEvents({ env, worker });
  if (!state.lastReminders || now - state.lastReminders >= REMINDER_EVERY_MS) {
    result.reminders = await runReminders({ now });
    state.lastReminders = now;
    result.events += await processEvents({ env, worker });
  }
  if (!state.lastWaitlist || now - state.lastWaitlist >= WAITLIST_EVERY_MS) {
    // Safety net for availability changes that have no dedicated event.
    result.waitlist = await evaluateWaitlist({ now });
    state.lastWaitlist = now;
    result.events += await processEvents({ env, worker });
  }
  // Express delivers only the jobs it owns; with DELIVERY_OWNER=n8n it never
  // touches external delivery, so a job cannot be sent by both.
  result.delivered =
    env.DELIVERY_OWNER === 'express' ? await deliverJobs({ env, providers, worker }) : 0;
  return result;
}

/** Periodic worker for the API process. Overlapping ticks are skipped; errors logged. */
export function startAutomationWorker({ env, providers, logger = console }) {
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
      const r = await runAutomationCycle({ env, providers, worker, state });
      if (r.delivered || r.recovered) {
        logger.log(`Automation: ${r.delivered} delivered, ${r.recovered} recovered.`);
      }
    } catch (error) {
      logger.error(`Automation cycle failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  adoptWaitingJobs(env.DELIVERY_OWNER)
    .then((adopted) => {
      if (adopted)
        logger.log(`Automation: ${adopted} waiting job(s) adopted by ${env.DELIVERY_OWNER}.`);
    })
    .catch((error) => logger.error(`Could not adopt waiting jobs: ${error.message}`))
    .finally(tick);
  const timer = setInterval(tick, env.AUTOMATION_WORKER_SECONDS * 1000);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
