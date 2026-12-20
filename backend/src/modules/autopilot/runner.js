import { runExtensionAutomation } from './extensions.js';
import { cancelNoShows, escalateOverdue } from './monitoring.js';
import { getLifecyclePolicy } from './policy.js';
import { createPreparationAutomation } from './preparation.js';
import { runSettlementAutomation } from './settlement.js';
import { runPendingAnalyses } from './autoAnalysis.js';

/**
 * The lifecycle autopilot: one bounded, idempotent pass over everything that can advance
 * without a person. Each step is transactional per rental, so concurrent servers and
 * restarts are safe (deterministic keys, conditional updates). `policy.paused` is the
 * emergency stop: nothing here runs while it is set (customer actions, payment
 * verification and staff work continue as normal).
 */
export async function runAutopilot({
  now = new Date(),
  settings = null,
  preparation,
  inspection = null,
} = {}) {
  const policy = await getLifecyclePolicy();
  if (policy.paused) return { paused: true };
  const prep = preparation ?? createPreparationAutomation();
  const step = async (name, fn) => {
    try {
      return await fn();
    } catch (error) {
      return { error: `${name}: ${error.message}` };
    }
  };
  return {
    preparation: await step('preparation', () => prep.run({ now, policy })),
    extensions: await step('extensions', () => runExtensionAutomation({ settings, now })),
    overdueEscalations: await step('overdue', () => escalateOverdue({ now, policy })),
    noShows: await step('no-show', () => cancelNoShows({ now, policy })),
    settlement: await step('settlement', () => runSettlementAutomation({ now, policy })),
    inspectionAnalyses: await step('inspection-analysis', () =>
      runPendingAnalyses({ inspection, now }),
    ),
  };
}

export function startAutopilotSweeper({
  intervalMs,
  settings = null,
  inspection = null,
  logger = console,
}) {
  const preparation = createPreparationAutomation();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const report = await runAutopilot({ settings, preparation, inspection });
      for (const [name, value] of Object.entries(report)) {
        if (value?.error) logger.error(`[autopilot] ${value.error}`);
        else if (name !== 'paused' && value && typeof value === 'object') {
          const moved = Object.entries(value).filter(([, n]) => typeof n === 'number' && n > 0);
          if (moved.length) {
            logger.log(`[autopilot] ${name}: ${moved.map(([k, n]) => `${k}=${n}`).join(', ')}`);
          }
        } else if (typeof value === 'number' && value > 0) {
          logger.log(`[autopilot] ${name}: ${value}`);
        }
      }
    } catch (error) {
      logger.error(`[autopilot] sweep failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
