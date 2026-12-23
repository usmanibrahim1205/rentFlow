import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AutomationControl, AutomationHealth } from '../src/modules/automation/n8n.models.js';
import { getDeliveryControl } from '../src/modules/automation/control.js';
import { quietHoursState } from '../src/modules/automation/quietHours.js';
import {
  runAutomationCycle,
  scheduleRunner,
  SCHEDULER_STALE_MS,
} from '../src/modules/automation/runner.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createAutomationApp } from './automationHelpers.js';

/**
 * Milestone D — one owner per schedule. While n8n routes events, n8n's W3 (reminders) and W5
 * (waitlist) run the schedules and RentFlow's own cycle stands back; if n8n's scheduler stops
 * reporting, RentFlow takes over as a safety net. (Duplicate-free reminders, stale moments,
 * cancellations and extensions are covered in reminders.test.js.)
 */

let ctx;
beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
});
beforeEach(async () => {
  await AutomationHealth.deleteMany({ kind: 'workflow' });
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const routing = (eventRouting) =>
  AutomationControl.updateOne({ _id: 'delivery' }, { $set: { eventRouting } });
const beat = (name, ageMs) =>
  AutomationHealth.updateOne(
    { kind: 'workflow', name },
    {
      $set: {
        kind: 'workflow',
        name,
        state: 'healthy',
        checkedAt: new Date(Date.now() - ageMs),
        receivedAt: new Date(Date.now() - ageMs),
      },
    },
    { upsert: true },
  );

describe('schedule ownership', () => {
  it('RentFlow runs the schedules while it routes events', async () => {
    await getDeliveryControl(ctx.env);
    await routing('rentflow');
    await beat('reminder-scheduler', 0);
    const control = await getDeliveryControl(ctx.env);
    expect(await scheduleRunner(control, 'reminder-scheduler')).toBe('rentflow');
  });

  it('n8n runs them once it routes events, while its scheduler reports', async () => {
    await routing('n8n');
    const control = await getDeliveryControl(ctx.env);
    await beat('reminder-scheduler', 60_000);
    expect(await scheduleRunner(control, 'reminder-scheduler')).toBe('n8n');
    // No heartbeat yet, or a stale one: RentFlow keeps the schedule running.
    expect(await scheduleRunner(control, 'waitlist-evaluator')).toBe('rentflow-fallback');
    await beat('reminder-scheduler', SCHEDULER_STALE_MS + 60_000);
    expect(await scheduleRunner(control, 'reminder-scheduler')).toBe('rentflow-fallback');
  });

  it("RentFlow's cycle skips the n8n-owned schedules and falls back when n8n is silent", async () => {
    await routing('n8n');
    await beat('reminder-scheduler', 30_000);
    await beat('waitlist-evaluator', 30_000);
    const owned = await runAutomationCycle({
      env: ctx.env,
      providers: ctx.providers,
      worker: 'test-worker',
    });
    expect(owned.reminders).toEqual({ skipped: 'N8N_SCHEDULER' });
    expect(owned.waitlist).toEqual({ skipped: 'N8N_SCHEDULER' });

    await AutomationHealth.deleteMany({ kind: 'workflow' });
    const fallback = await runAutomationCycle({
      env: ctx.env,
      providers: ctx.providers,
      worker: 'test-worker',
    });
    expect(fallback.reminders.fallback).toBe(true);
    expect(fallback.waitlist.fallback).toBe(true);
    await routing('rentflow');
  });
});

describe('time zone', () => {
  const at = (iso) => new Date(iso);
  const quiet = { enabled: true, start: '21:00', end: '09:00', timezone: 'Asia/Karachi' };
  it('quiet hours follow Pakistan time (UTC+5, no daylight saving) across midnight', () => {
    // 20:59 PKT = 15:59Z (allowed); 21:00 PKT = 16:00Z (quiet); 08:59 PKT = 03:59Z (quiet).
    expect(quietHoursState(quiet, at('2026-12-09T15:59:00Z')).active).toBe(false);
    expect(quietHoursState(quiet, at('2026-12-09T16:00:00Z'))).toMatchObject({
      active: true,
      endsAt: at('2026-12-10T04:00:00Z'),
    });
    expect(quietHoursState(quiet, at('2026-12-10T03:59:00Z')).active).toBe(true);
    expect(quietHoursState(quiet, at('2026-12-10T04:00:00Z')).active).toBe(false);
    // Same wall-clock rule in June (Pakistan has no daylight saving time).
    expect(quietHoursState(quiet, at('2026-06-15T16:30:00Z')).active).toBe(true);
  });

  it('the default window closes at midnight and opens at 09:00 Pakistan time', () => {
    const { enabled, start, end, timezone } = new AutomationControl().quietHours;
    const midnight = { enabled, start, end, timezone };
    expect(midnight).toEqual({
      enabled: true,
      start: '00:00',
      end: '09:00',
      timezone: 'Asia/Karachi',
    });
    // 23:59 PKT = 18:59Z (allowed); 00:00 PKT = 19:00Z (quiet); 09:00 PKT = 04:00Z (allowed).
    expect(quietHoursState(midnight, at('2026-12-09T18:59:00Z')).active).toBe(false);
    expect(quietHoursState(midnight, at('2026-12-09T19:00:00Z'))).toMatchObject({
      active: true,
      endsAt: at('2026-12-10T04:00:00Z'),
    });
    expect(quietHoursState(midnight, at('2026-12-10T03:59:00Z')).active).toBe(true);
    expect(quietHoursState(midnight, at('2026-12-10T04:00:00Z')).active).toBe(false);
  });
});
