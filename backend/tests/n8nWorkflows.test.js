import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { confirmTestPhone, connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';
import { book, selection, stockedEquipment } from './reservationHelpers.js';

/**
 * The n8n workflow files are checked structurally, and their Code nodes are
 * EXECUTED here against the real RentFlow API with a minimal stand-in for the
 * n8n runtime ($env, $input, $(), this.helpers.httpRequest). Provider HTTP
 * responses are simulated. This verifies the contract; it is not an n8n run.
 */

const dir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../integrations/n8n/workflows',
);
const require = createRequire(import.meta.url);
const ALLOWED_TYPES = new Set([
  'n8n-nodes-base.scheduleTrigger',
  'n8n-nodes-base.manualTrigger',
  'n8n-nodes-base.code',
  'n8n-nodes-base.if',
  'n8n-nodes-base.httpRequest',
]);
const API_BASE = 'http://rentflow.local/api/v1';

let ctx;
let vendor;
let customer;
let workflows;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp({ DELIVERY_OWNER: 'n8n', WHATSAPP_PROVIDER: 'capture' });
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
  workflows = {};
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.json'))) {
    workflows[file] = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
  }
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

// ---- a tiny stand-in for the n8n Code-node runtime ------------------------------------

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const env = { RENTFLOW_API_URL: API_BASE, RENTFLOW_SERVICE_TOKEN: SERVICE_TOKEN };

async function httpRequest({ method, url, headers, body }) {
  const res = await request(ctx.app)
    [method.toLowerCase()](url.replace('http://rentflow.local', ''))
    .set(headers)
    .send(body);
  if (res.status >= 400) throw new Error(`HTTP ${res.status}: ${res.text}`);
  return res.text;
}

function runCode(workflow, name, { input = [], outputs = {} } = {}) {
  const node = workflow.nodes.find((n) => n.name === name);
  const fn = new AsyncFunction('$env', '$input', '$', 'require', node.parameters.jsCode);
  const $ = (other) => ({
    all: () => outputs[other] ?? [],
    first: () => (outputs[other] ?? [])[0],
  });
  return fn.call({ helpers: { httpRequest } }, env, { all: () => input }, $, require);
}

async function planJob() {
  const stock = await stockedEquipment(vendor, { units: 1 });
  await expectStatus(
    book(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
    201,
  );
  await processEvents({ env: ctx.env });
}

// ---- structure -------------------------------------------------------------------------

describe('n8n workflow files', () => {
  it('are four importable, inactive workflows with valid connections and no secrets', () => {
    expect(Object.keys(workflows).sort()).toEqual([
      '01-lifecycle-notifications.json',
      '02-scheduled-reminders.json',
      '03-waitlist-availability.json',
      '04-delivery-failures.json',
    ]);
    for (const [file, wf] of Object.entries(workflows)) {
      expect(wf.active, file).toBe(false);
      expect(wf.settings.executionOrder).toBe('v1');
      const names = wf.nodes.map((n) => n.name);
      expect(new Set(names).size, file).toBe(names.length);
      expect(new Set(wf.nodes.map((n) => n.id)).size).toBe(wf.nodes.length);
      for (const n of wf.nodes) expect(ALLOWED_TYPES.has(n.type), `${file}: ${n.type}`).toBe(true);
      for (const [from, conn] of Object.entries(wf.connections)) {
        expect(names, file).toContain(from);
        for (const branch of conn.main)
          for (const target of branch) expect(names).toContain(target.node);
      }
      expect(wf.nodes.some((n) => n.type === 'n8n-nodes-base.scheduleTrigger')).toBe(true);
      const text = JSON.stringify(wf);
      expect(text).not.toMatch(/re_[A-Za-z0-9]{16,}/); // no Resend key
      expect(text).not.toContain(SERVICE_TOKEN);
      expect(text).not.toMatch(/@gmail|@example\.com|\+92\d{10}/); // no hard-coded recipients
    }
  });

  it('only call the documented integration endpoints and provider APIs', () => {
    const all = JSON.stringify(workflows);
    const paths = [...all.matchAll(/rentflow\('([^']+)'/g)].map((m) => m[1]);
    for (const p of paths) {
      // '/jobs/' is the prefix of '/jobs/<id>/result' (checked below).
      expect([
        '/jobs/claim',
        '/jobs/',
        '/reminders/run',
        '/waitlist/evaluate',
        '/jobs/recover',
      ]).toContain(p);
    }
    expect(all).toContain("'/jobs/' + claimed.jobId + '/result'");
    expect(all).toContain('https://api.resend.com'); // default; RESEND_API_URL overrides for local mocks
    expect(all).toContain('}}/emails');
    expect(all).toContain('/api/sendText');
    expect(all).toContain('Idempotency-Key');
  });
});

// ---- execution of the Code nodes against the real API ----------------------------------

describe('workflow 01: lifecycle notification delivery (simulated provider responses)', () => {
  async function deliverWith(providerResponse) {
    await planJob();
    const wf = workflows['01-lifecycle-notifications.json'];
    const claimed = await runCode(wf, 'Claimed job');
    expect(claimed.length).toBeGreaterThanOrEqual(1);
    const emails = claimed.filter((i) => i.json.channel === 'email');
    // "Send with Resend" (simulated) → "Attach job (email)" → "Report result to RentFlow"
    const responses = emails.map((item) => ({ json: providerResponse(item.json) }));
    const attached = await runCode(wf, 'Attach job (email)', {
      input: responses,
      outputs: { 'Email?': emails },
    });
    const reported = await runCode(wf, 'Report result to RentFlow', { input: attached });
    return { emails, reported };
  }

  it('claims a planned job, delivers it and reports success with the provider id', async () => {
    const { emails, reported } = await deliverWith(() => ({
      statusCode: 200,
      body: { id: 'msg_resend_sim' },
    }));
    expect(emails[0].json).toMatchObject({
      template: 'reservation_received',
      idempotencyKey: expect.stringMatching(/^rentflow-/),
    });
    expect(reported[0].json).toMatchObject({ outcome: 'delivered', accepted: true });
    const job = await NotificationJob.findById(emails[0].json.jobId).lean();
    expect(job).toMatchObject({
      status: 'delivered',
      provider: 'resend',
      providerMessageId: 'msg_resend_sim',
      environment: 'unverified',
      mechanism: 'n8n',
    });
  });

  it('reports a provider outage as retryable and a rejected address as permanent', async () => {
    const outage = await deliverWith(() => ({
      statusCode: 503,
      body: { name: 'internal_server_error', message: 'down' },
    }));
    expect(outage.reported[0].json.outcome).toBe('retryable');
    expect((await NotificationJob.findById(outage.emails[0].json.jobId).lean()).status).toBe(
      'retry',
    );

    const rejected = await deliverWith(() => ({
      statusCode: 422,
      body: { name: 'validation_error', message: 'Invalid `to`' },
    }));
    expect(rejected.reported[0].json.outcome).toBe('permanent');
    expect((await NotificationJob.findById(rejected.emails[0].json.jobId).lean()).status).toBe(
      'failed',
    );
  });

  it('marks an ambiguous WhatsApp failure as uncertain (never resent automatically)', async () => {
    const api = await signedIn(ctx.app, 'customer');
    await expectStatus(
      api.put('/users/me/preferences', {
        phone: '03001234567',
        notificationPreferences: { whatsappOptIn: true },
      }),
      200,
    );
    await confirmTestPhone('+923001234567');
    const stock = await stockedEquipment(vendor, { units: 1 });
    await expectStatus(
      book(api, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
      201,
    );
    await processEvents({ env: ctx.env });
    const wf = workflows['01-lifecycle-notifications.json'];
    const claimed = await runCode(wf, 'Claimed job');
    const wa = claimed.filter((i) => i.json.channel === 'whatsapp');
    expect(wa).toHaveLength(1);
    expect(wa[0].json.to).toBe('+923001234567');
    const attached = await runCode(wf, 'Attach job (WhatsApp)', {
      input: [{ json: { statusCode: 500, body: { message: 'session crashed' } } }],
      outputs: { 'WhatsApp?': wa },
    });
    const reported = await runCode(wf, 'Report result to RentFlow', { input: attached });
    expect(reported[0].json.outcome).toBe('uncertain');
    expect((await NotificationJob.findById(wa[0].json.jobId).lean()).status).toBe('uncertain');
  });
});

describe('workflows 02–04: scheduler, waitlist and recovery triggers', () => {
  it('run RentFlow-side scheduling, evaluation and recovery through signed calls', async () => {
    const reminders = await runCode(
      workflows['02-scheduled-reminders.json'],
      'Run reminder scheduler',
    );
    expect(reminders[0].json.reminders).toMatchObject({ pickup: expect.any(Number) });
    const waitlist = await runCode(workflows['03-waitlist-availability.json'], 'Evaluate waitlist');
    expect(waitlist[0].json).toMatchObject({
      evaluated: expect.any(Number),
      notified: expect.any(Number),
    });
    const recovered = await runCode(
      workflows['04-delivery-failures.json'],
      'Recover abandoned deliveries',
    );
    expect(recovered[0].json).toMatchObject({
      recovered: expect.any(Number),
      failed: expect.any(Number),
    });
    const alert = await runCode(workflows['04-delivery-failures.json'], 'Raise vendor alert', {
      outputs: { 'Recover abandoned deliveries': recovered },
    });
    expect(alert[0].json).toHaveProperty('alerted');
  });

  it('fails closed without the service token', async () => {
    const wf = workflows['02-scheduled-reminders.json'];
    const node = wf.nodes.find((n) => n.name === 'Run reminder scheduler');
    const fn = new AsyncFunction('$env', '$input', '$', 'require', node.parameters.jsCode);
    await expect(
      fn.call(
        { helpers: { httpRequest } },
        { RENTFLOW_API_URL: API_BASE },
        { all: () => [] },
        () => ({}),
        require,
      ),
    ).rejects.toThrow(/RENTFLOW_SERVICE_TOKEN/);
    await expect(
      fn.call(
        { helpers: { httpRequest } },
        { RENTFLOW_API_URL: API_BASE, RENTFLOW_SERVICE_TOKEN: 'w'.repeat(40) },
        { all: () => [] },
        () => ({}),
        require,
      ),
    ).rejects.toThrow(/HTTP 401/);
  });
});
