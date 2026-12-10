/**
 * LEGACY (Phase 10B). Superseded by integrations/n8n/phase2 — do not activate these
 * alongside the Phase 2 workflows. Generates the importable n8n workflow JSON files in ./workflows.
 *
 *   node integrations/n8n/build-workflows.mjs
 *
 * The workflows only ORCHESTRATE delivery. RentFlow (Express + MongoDB)
 * decides eligibility, recipients, consent, content, scheduling and
 * deduplication; n8n claims ready-made jobs, calls the provider, and reports
 * the result back. Every call to RentFlow is signed (see docs/AUTOMATION.md).
 *
 * Required n8n environment (see .env.example):
 *   RENTFLOW_API_URL, RENTFLOW_SERVICE_TOKEN, RESEND_API_KEY, EMAIL_FROM,
 *   WAHA_BASE_URL, WAHA_SESSION, WAHA_API_KEY,
 *   NODE_FUNCTION_ALLOW_BUILTIN=crypto, N8N_BLOCK_ENV_ACCESS_IN_NODE=false
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Shared prelude for Code nodes: signed calls to the RentFlow integration API. */
const RENTFLOW_CLIENT = `
const crypto = require('crypto');
const helpers = this.helpers;
const API = String($env.RENTFLOW_API_URL || '').replace(/\\/+$/, '');
const TOKEN = $env.RENTFLOW_SERVICE_TOKEN;
if (!API || !TOKEN) throw new Error('RENTFLOW_API_URL and RENTFLOW_SERVICE_TOKEN must be set');

// POST <API>/integrations/n8n<path> with Bearer token + HMAC-SHA256 signature
// over "<timestamp>.<exact body>". RentFlow rejects anything else.
async function rentflow(pathname, body) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Date.now());
  const signature = crypto.createHmac('sha256', TOKEN).update(timestamp + '.' + raw).digest('hex');
  const text = await helpers.httpRequest({
    method: 'POST',
    url: API + '/integrations/n8n' + pathname,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      'X-RentFlow-Timestamp': timestamp,
      'X-RentFlow-Signature': signature,
      'Content-Type': 'application/json',
    },
    body: raw,
    json: false,
  });
  return typeof text === 'string' ? JSON.parse(text) : text;
}
`.trim();

/** Claims jobs; each claimed job becomes one item. */
const claimCode = (claim) =>
  `${RENTFLOW_CLIENT}

const { items } = await rentflow('/jobs/claim', ${JSON.stringify(claim)});
return items.map((job) => ({ json: job }));`;

/**
 * Classifies the provider HTTP response (fullResponse + neverError) and
 * reports it. Mirrors RentFlow's adapters: Resend retries are safe (same
 * Idempotency-Key); WAHA has no idempotency, so ambiguous outcomes are
 * "uncertain" and never retried automatically.
 */
const REPORT_CODE = `${RENTFLOW_CLIENT}

const results = [];
for (const item of $input.all()) {
  const claimed = item.json.__job || {};
  const res = item.json;
  const status = Number(res.statusCode || 0);
  const body = res.body && typeof res.body === 'object' ? res.body : {};
  let outcome;
  let providerMessageId = null;
  if (status >= 200 && status < 300) {
    providerMessageId =
      (body.id && (body.id._serialized || body.id.id || (typeof body.id === 'string' ? body.id : null))) ||
      (body.key && body.key.id) || null;
    outcome = claimed.channel === 'email' && !providerMessageId ? 'uncertain' : 'delivered';
  } else if (status === 0) {
    outcome = claimed.channel === 'email' ? 'retryable' : 'uncertain';
  } else if (status === 429) {
    outcome = 'retryable';
  } else if (status >= 500) {
    outcome = claimed.channel === 'email' ? 'retryable' : 'uncertain';
  } else if (status === 409 && /concurrent/i.test(String(body.name || ''))) {
    outcome = 'retryable';
  } else if (status === 409 && String(body.name || '') === 'invalid_idempotent_request') {
    // Resend already processed a request with this key: the email may have been sent.
    outcome = 'uncertain';
  } else {
    outcome = 'permanent';
  }
  // Which provider endpoint this run actually called, and what the operator
  // declared it to be. RentFlow never infers "live" just because n8n ran.
  const endpoint = claimed.channel === 'email'
    ? ($env.RESEND_API_URL || 'https://api.resend.com')
    : String($env.WAHA_BASE_URL || '');
  let providerHost = null;
  try { providerHost = new URL(endpoint).hostname; } catch (e) { providerHost = null; }
  const declared = String($env.RENTFLOW_DELIVERY_ENVIRONMENT || 'unverified');
  // Provider Retry-After (seconds or HTTP date) for retryable results.
  const headers = res.headers || {};
  const retryAfter = String(headers['retry-after'] || headers['Retry-After'] || '').trim();
  let retryAfterMs = null;
  if (outcome === 'retryable' && retryAfter) {
    retryAfterMs = /^\\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Math.max(0, (Date.parse(retryAfter) || Date.now()) - Date.now());
    retryAfterMs = Math.min(retryAfterMs, 86400000);
  }
  const report = await rentflow('/jobs/' + claimed.jobId + '/result', {
    claimToken: claimed.claimToken,
    outcome,
    provider: claimed.channel === 'email' ? 'resend' : 'waha',
    environment: ['mock', 'live'].includes(declared) ? declared : 'unverified',
    providerHost,
    providerMessageId: providerMessageId ? String(providerMessageId).slice(0, 200) : null,
    errorCode: outcome === 'delivered' ? null : String(body.name || 'HTTP_' + status).slice(0, 80),
    errorMessage: outcome === 'delivered' ? null : String(body.message || '').slice(0, 300),
    retryAfterMs,
  });
  results.push({ json: { jobId: claimed.jobId, outcome, ...report } });
}
return results;`;

let idCounter = 0;
const node = (name, type, typeVersion, position, parameters, extra = {}) => ({
  parameters,
  id: `rentflow-${String(++idCounter).padStart(4, '0')}`,
  name,
  type,
  typeVersion,
  position,
  ...extra,
});
const schedule = (name, minutes, position) =>
  node(name, 'n8n-nodes-base.scheduleTrigger', 1.2, position, {
    rule: { interval: [{ field: 'minutes', minutesInterval: minutes }] },
  });
const code = (name, jsCode, position) =>
  node(name, 'n8n-nodes-base.code', 2, position, { mode: 'runOnceForAllItems', jsCode });
const ifChannel = (name, channel, position) =>
  node(name, 'n8n-nodes-base.if', 2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
      conditions: [
        {
          id: `${channel}-condition`,
          leftValue: '={{ $json.channel }}',
          rightValue: channel,
          operator: { type: 'string', operation: 'equals' },
        },
      ],
      combinator: 'and',
    },
    options: {},
  });
const providerOptions = {
  response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
  timeout: 15000,
};
const resendNode = (position) =>
  node(
    'Send with Resend',
    'n8n-nodes-base.httpRequest',
    4.2,
    position,
    {
      method: 'POST',
      // Overridable for local testing against a mock; defaults to the real Resend API.
      url: '={{ ($env.RESEND_API_URL || "https://api.resend.com").replace(/\\/+$/, "") }}/emails',
      sendHeaders: true,
      headerParameters: {
        parameters: [
          { name: 'Authorization', value: '=Bearer {{ $env.RESEND_API_KEY }}' },
          { name: 'Idempotency-Key', value: '={{ $json.idempotencyKey }}' },
        ],
      },
      sendBody: true,
      specifyBody: 'json',
      jsonBody:
        '={{ JSON.stringify({ from: $env.EMAIL_FROM, to: [$json.to], subject: $json.subject, html: $json.html, text: $json.text }) }}',
      options: providerOptions,
    },
    { onError: 'continueRegularOutput' },
  );
const wahaNode = (position) =>
  node(
    'Send with WAHA',
    'n8n-nodes-base.httpRequest',
    4.2,
    position,
    {
      method: 'POST',
      url: '={{ $env.WAHA_BASE_URL.replace(/\\/+$/, "") }}/api/sendText',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'X-Api-Key', value: '={{ $env.WAHA_API_KEY }}' }] },
      sendBody: true,
      specifyBody: 'json',
      jsonBody:
        '={{ JSON.stringify({ session: $env.WAHA_SESSION || "default", chatId: $json.to.replace(/^\\+/, "") + "@c.us", text: $json.text }) }}',
      options: providerOptions,
    },
    { onError: 'continueRegularOutput' },
  );
/** A delivery pipeline: claim → split by channel → provider → report. */
function deliveryNodes(claim, origin) {
  const [x, y] = origin;
  const claimNode = code('Claimed job', claimCode(claim), [x + 220, y]);
  const isEmail = ifChannel('Email?', 'email', [x + 440, y]);
  const resend = resendNode([x + 680, y - 100]);
  const isWhatsapp = ifChannel('WhatsApp?', 'whatsapp', [x + 680, y + 120]);
  const waha = wahaNode([x + 900, y + 120]);
  const attachEmail = code('Attach job (email)', pairing('Email?'), [x + 900, y - 100]);
  const attachWa = code('Attach job (WhatsApp)', pairing('WhatsApp?'), [x + 1120, y + 120]);
  const report = code('Report result to RentFlow', REPORT_CODE, [x + 1340, y]);
  return {
    nodes: [claimNode, isEmail, resend, isWhatsapp, waha, attachEmail, attachWa, report],
    connections: {
      'Claimed job': { main: [[{ node: 'Email?', type: 'main', index: 0 }]] },
      'Email?': {
        main: [
          [{ node: 'Send with Resend', type: 'main', index: 0 }],
          [{ node: 'WhatsApp?', type: 'main', index: 0 }],
        ],
      },
      'Send with Resend': { main: [[{ node: 'Attach job (email)', type: 'main', index: 0 }]] },
      'WhatsApp?': { main: [[{ node: 'Send with WAHA', type: 'main', index: 0 }], []] },
      'Send with WAHA': { main: [[{ node: 'Attach job (WhatsApp)', type: 'main', index: 0 }]] },
      'Attach job (email)': {
        main: [[{ node: 'Report result to RentFlow', type: 'main', index: 0 }]],
      },
      'Attach job (WhatsApp)': {
        main: [[{ node: 'Report result to RentFlow', type: 'main', index: 0 }]],
      },
    },
  };
}

/** Provider responses arrive in the same order as the jobs that entered the IF branch. */
function pairing(branchNode) {
  return `// Attach the claimed job (from the "${branchNode}" true branch) to each provider response.
const jobs = $('${branchNode}').all(0, 0);
return $input.all().map((item, index) => ({
  json: { statusCode: item.json.statusCode, body: item.json.body, headers: item.json.headers || {}, __job: jobs[index].json },
}));`;
}

function workflow(name, nodes, connections, notes) {
  // Every workflow can also be started by hand ("Run now" in the editor, or
  // `n8n execute --id <id>` on the CLI); it feeds the same first node as the schedule.
  const scheduleNode = nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger');
  const manual = node('Run now', 'n8n-nodes-base.manualTrigger', 1, [0, 200], {});
  // LEGACY (Phase 10B). These workflows need N8N_BLOCK_ENV_ACCESS_IN_NODE=false and the
  // `planner` job contract; they are incompatible with the Phase 2 n8n workflows
  // (integrations/n8n/phase2). Their schedule is switched off so that activating one by
  // mistake starts nothing; they are kept (not deleted) for reference and for the
  // Phase 10B verification, which runs them by hand ("Run now").
  scheduleNode.disabled = true;
  return {
    name: `LEGACY (Phase 10B, do not activate) – ${name}`,
    nodes: [...nodes, manual],
    connections: { ...connections, 'Run now': connections[scheduleNode.name] },
    active: false, // activate manually after configuring credentials
    settings: {
      executionOrder: 'v1',
      saveDataErrorExecution: 'all',
      saveDataSuccessExecution: 'none',
    },
    meta: {
      templateCredsSetupCompleted: false,
      rentflow: {
        notes,
        legacy: true,
        replacedBy: 'integrations/n8n/phase2 (see docs/AUTOMATION-N8N-PHASE2.md)',
        incompatibleWith: 'Phase 2 workflows; N8N_BLOCK_ENV_ACCESS_IN_NODE=true',
      },
    },
    pinData: {},
    tags: [],
  };
}

const workflows = {};

{
  idCounter = 0;
  const trigger = schedule('Every minute', 1, [0, 0]);
  const d = deliveryNodes({ limit: 10 }, [0, 0]);
  workflows['01-lifecycle-notifications.json'] = workflow(
    'RentFlow – lifecycle notification delivery',
    [trigger, ...d.nodes],
    {
      'Every minute': { main: [[{ node: 'Claimed job', type: 'main', index: 0 }]] },
      ...d.connections,
    },
    'Claims email/WhatsApp jobs that RentFlow planned for reservation and rental events (DELIVERY_OWNER=n8n), sends them, and reports each result.',
  );
}
{
  idCounter = 0;
  const trigger = schedule('Every 5 minutes', 5, [0, 0]);
  const run = code(
    'Run reminder scheduler',
    `${RENTFLOW_CLIENT}

// RentFlow decides which reminders are due (pickup, return, overdue,
// missed pickup, settlement), deduplicates them and plans the jobs.
const result = await rentflow('/reminders/run', {});
return [{ json: result }];`,
    [220, 0],
  );
  const d = deliveryNodes(
    {
      limit: 20,
      templates: ['pickup_reminder', 'return_reminder', 'overdue_reminder', 'payment_reminder'],
    },
    [220, 0],
  );
  workflows['02-scheduled-reminders.json'] = workflow(
    'RentFlow – scheduled reminders',
    [trigger, run, ...d.nodes],
    {
      'Every 5 minutes': { main: [[{ node: 'Run reminder scheduler', type: 'main', index: 0 }]] },
      'Run reminder scheduler': { main: [[{ node: 'Claimed job', type: 'main', index: 0 }]] },
      ...d.connections,
    },
    'Asks RentFlow to schedule due reminders, then delivers the reminder jobs it planned.',
  );
}
{
  idCounter = 0;
  const trigger = schedule('Every 10 minutes', 10, [0, 0]);
  const run = code(
    'Evaluate waitlist',
    `${RENTFLOW_CLIENT}

// RentFlow checks waiting customers against the real availability engine
// (creation order, cooldown, no holds) and plans notifications.
const result = await rentflow('/waitlist/evaluate', {});
return [{ json: result }];`,
    [220, 0],
  );
  const d = deliveryNodes({ limit: 20, templates: ['waitlist_available'] }, [220, 0]);
  workflows['03-waitlist-availability.json'] = workflow(
    'RentFlow – waitlist availability notifications',
    [trigger, run, ...d.nodes],
    {
      'Every 10 minutes': { main: [[{ node: 'Evaluate waitlist', type: 'main', index: 0 }]] },
      'Evaluate waitlist': { main: [[{ node: 'Claimed job', type: 'main', index: 0 }]] },
      ...d.connections,
    },
    'Triggers RentFlow waitlist evaluation and delivers the resulting availability notifications.',
  );
}
{
  idCounter = 0;
  const trigger = schedule('Every 15 minutes', 15, [0, 0]);
  const recover = code(
    'Recover abandoned deliveries',
    `${RENTFLOW_CLIENT}

// Expired claims (n8n stopped mid-run) go back to retry — or to "uncertain"
// for WhatsApp, which cannot be resent safely. RentFlow reports the counts.
const summary = await rentflow('/jobs/recover', {});
return [{ json: summary }];`,
    [220, 0],
  );
  const needsAttention = node('Failures need attention?', 'n8n-nodes-base.if', 2, [440, 0], {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
      conditions: [
        {
          id: 'failures',
          leftValue: '={{ $json.failed + $json.uncertain }}',
          rightValue: 0,
          operator: { type: 'number', operation: 'gt' },
        },
      ],
      combinator: 'and',
    },
    options: {},
  });
  const report = code(
    'Raise vendor alert',
    `${RENTFLOW_CLIENT}

// The vendor alert itself is created by RentFlow (once per day, in-app,
// linking to Automation). Running the scheduler makes it happen now.
const result = await rentflow('/reminders/run', {});
return [{ json: { alerted: result.reminders.deliveryFailures, failed: $('Recover abandoned deliveries').first().json.failed, uncertain: $('Recover abandoned deliveries').first().json.uncertain } }];`,
    [680, -80],
  );
  workflows['04-delivery-failures.json'] = workflow(
    'RentFlow – delivery recovery and failure reporting',
    [trigger, recover, needsAttention, report],
    {
      'Every 15 minutes': {
        main: [[{ node: 'Recover abandoned deliveries', type: 'main', index: 0 }]],
      },
      'Recover abandoned deliveries': {
        main: [[{ node: 'Failures need attention?', type: 'main', index: 0 }]],
      },
      'Failures need attention?': {
        main: [[{ node: 'Raise vendor alert', type: 'main', index: 0 }], []],
      },
    },
    'Recovers abandoned claims and makes RentFlow alert vendors when deliveries failed or are uncertain.',
  );
}

mkdirSync(path.join(here, 'workflows'), { recursive: true });
for (const [file, wf] of Object.entries(workflows)) {
  writeFileSync(path.join(here, 'workflows', file), `${JSON.stringify(wf, null, 2)}\n`);
}
export { workflows };
console.log(`Wrote ${Object.keys(workflows).length} workflows.`);
