import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueChallenge } from '../src/modules/accountSecurity/challenges.js';
import { CapturedMessage, NotificationJob } from '../src/modules/automation/automation.models.js';
import {
  getDeliveryControl,
  setEventRouting,
  transferDeliveryOwner,
  updateDeliveryControl,
} from '../src/modules/automation/control.js';
import { AutomationHealth } from '../src/modules/automation/n8n.models.js';
import { scheduleRunner } from '../src/modules/automation/runner.js';
import { deliverJobs } from '../src/modules/automation/worker.js';
import { User } from '../src/modules/users/user.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createAutomationApp } from './automationHelpers.js';

/**
 * Milestone G — legacy retirement readiness, exercised in an isolated test database.
 * The Express sender is NOT removed and the real ownership is NOT switched: these tests
 * prove that moving ownership to n8n and rolling back to Express keeps the guarantees the
 * newer paths (account-security messages, schedule ownership) depend on.
 * General adoption/parking of planned messages is covered in n8nPhase1.test.js and in the
 * real-n8n `ownership-switch` harness scenario.
 */

let ctx;
let n = 0;
const by = () => ({ env: ctx.env, by: 'retirement-test' });

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  await updateDeliveryControl({ quietHours: { enabled: false } }, { env: ctx.env });
});
afterAll(async () => {
  await transferDeliveryOwner('express', by());
  await dropTestDatabase();
  await ctx.cleanup();
});

async function account() {
  n += 1;
  const user = await createUser({
    fullName: 'Retire Test',
    email: `retire.${Date.now()}.${n}@example.test`,
    password: 'retirement test password',
  });
  return User.findById(user._id ?? user.id).lean();
}

const issue = async (user) =>
  issueChallenge({
    env: ctx.env,
    user,
    purpose: 'email_verification',
    target: user.email,
  });

describe('ownership transition and rollback (isolated)', () => {
  it('a security message queued for n8n is adopted by Express on rollback and still delivered once', async () => {
    await transferDeliveryOwner('n8n', by());
    const user = await account();
    await issue(user);
    const queued = await NotificationJob.findOne({ recipient: user._id, origin: 'security' })
      .select('+secret')
      .lean();
    expect(queued).toMatchObject({ owner: 'n8n', status: 'pending' });
    expect(queued.secret).toBeTruthy();

    // While n8n owns delivery, Express sends nothing.
    await deliverJobs({ env: { ...ctx.env, DELIVERY_OWNER: 'express' }, providers: ctx.providers });
    expect(await CapturedMessage.countDocuments({ job: queued._id })).toBe(0);

    const moved = await transferDeliveryOwner('express', by());
    expect(moved).toMatchObject({ changed: true, owner: 'express' });
    expect(moved.adopted).toBeGreaterThanOrEqual(1);
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const done = await NotificationJob.findById(queued._id).select('+secret').lean();
    expect(done).toMatchObject({ owner: 'express', status: 'delivered' });
    expect(done.secret).toBeUndefined();
    expect(await CapturedMessage.countDocuments({ job: queued._id })).toBe(1);
  });

  it('a security message that may already have reached n8n’s provider is parked, not resent', async () => {
    await transferDeliveryOwner('n8n', by());
    const user = await account();
    await issue(user);
    const job = await NotificationJob.findOne({ recipient: user._id, origin: 'security' }).lean();
    await NotificationJob.updateOne(
      { _id: job._id },
      {
        $set: {
          status: 'retry',
          attemptCount: 1,
          attempts: [
            { number: 1, owner: 'n8n', startedAt: new Date(), providerCalledAt: new Date() },
          ],
        },
      },
    );
    const moved = await transferDeliveryOwner('express', by());
    expect(moved.parked).toBeGreaterThanOrEqual(1);
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    expect(await NotificationJob.findById(job._id).lean()).toMatchObject({
      status: 'uncertain',
      lastError: { code: 'OWNER_CHANGED' },
    });
    expect(await CapturedMessage.countDocuments({ job: job._id })).toBe(0);
  });

  it('rollback returns event routing and the schedules to RentFlow; history records each step', async () => {
    await transferDeliveryOwner('n8n', by());
    await setEventRouting('n8n', by());
    await AutomationHealth.updateOne(
      { kind: 'workflow', name: 'reminder-scheduler' },
      {
        $set: {
          kind: 'workflow',
          name: 'reminder-scheduler',
          state: 'healthy',
          checkedAt: new Date(),
          receivedAt: new Date(),
        },
      },
      { upsert: true },
    );
    expect(await scheduleRunner(await getDeliveryControl(ctx.env), 'reminder-scheduler')).toBe(
      'n8n',
    );

    await transferDeliveryOwner('express', by());
    const control = await getDeliveryControl(ctx.env);
    expect(control).toMatchObject({ deliveryOwner: 'express', eventRouting: 'rentflow' });
    // Even with a fresh n8n heartbeat, RentFlow runs the schedules once it routes events.
    expect(await scheduleRunner(control, 'reminder-scheduler')).toBe('rentflow');
    const changes = control.history.map((h) => h.change);
    expect(changes).toEqual(
      expect.arrayContaining([
        'deliveryOwner express→n8n',
        'eventRouting rentflow→n8n',
        'deliveryOwner n8n→express',
      ]),
    );
    expect(control.history.at(-1)).toMatchObject({
      change: 'deliveryOwner n8n→express',
      by: 'retirement-test',
    });
  });
});
