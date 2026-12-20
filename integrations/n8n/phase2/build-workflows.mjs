/**
 * Automation Phase 2 — generates the n8n workflows (version-controlled JSON).
 *
 *   node integrations/n8n/phase2/build-workflows.mjs                 → ./workflows (production profile)
 *   node integrations/n8n/phase2/build-workflows.mjs --profile test --out <dir> --settings <json>
 *
 * Profiles:
 *   production  the committed export. No secrets, no test triggers. Credentials are
 *               referenced by id/name only; their values live in n8n's encrypted store.
 *   test        adds a header-authenticated Webhook trigger to every scheduled workflow
 *               (POST /webhook/rf-test/<slug>, "respond when last node finishes") and the
 *               T1 auth-probe workflow, so the isolated harness can run them on demand.
 *               Never import the test profile into a real instance.
 *
 * Request signing (see docs/AUTOMATION-N8N-PHASE2.md §1): every RentFlow call goes through
 * S1. S1 builds the v2 canonical string with native nodes, generates a fresh nonce with the
 * Crypto node, signs it with the Crypto node's HMAC action whose secret comes from an n8n
 * `crypto` credential, and sends it with the HTTP Request node using an `httpBearerAuth`
 * credential restricted to the RentFlow host. No Code node and no expression ever sees a
 * secret, and N8N_BLOCK_ENV_ACCESS_IN_NODE stays true.
 */
/* global $, $json, $input, $execution, emailCatalogue, hostedEmailIds, testProfile -- references injected into n8n Code nodes */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  brevoEmailContent,
  brevoGuard,
  brevoHealth,
  brevoMessageId,
  brevoReceipts,
  brevoRequestBody,
  classifyBrevoAnswer,
} from './brevo.mjs';
import { brandedEmailLayout, emailText } from './email/layout.mjs';
import { brandedEmailParams, validBrevoTemplateParams } from './email/params.mjs';
import { gmailAfterIntake, gmailGuard, gmailMessageIds, paymentEmailPayload } from './gmail.mjs';
import { CRED, WF } from './ids.mjs';
import {
  classifyWahaAnswer,
  wahaAckStatus,
  wahaChatId,
  wahaEvents,
  wahaGuard,
  wahaHealth,
  wahaMessageId,
  wahaSessionState,
} from './waha.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const [option, value] = process.argv.slice(index, index + 2);
  if (!option.startsWith('--') || !value || value.startsWith('--')) {
    throw new Error(`Expected a value for ${option}`);
  }
  args[option.slice(2)] = value;
}
const PROFILE = args.profile || 'production';
const OUT = path.resolve(args.out || path.join(HERE, 'workflows'));
const ROUTING = JSON.parse(readFileSync(path.join(HERE, 'data', 'routing-rules.json'), 'utf8'));
const TEMPLATES = JSON.parse(
  readFileSync(path.join(HERE, 'data', 'message-templates.json'), 'utf8'),
);
const EMAIL_CATALOGUE = JSON.parse(
  readFileSync(path.join(HERE, 'email', 'catalogue.json'), 'utf8'),
);
const EMAIL_ILLUSTRATIONS = JSON.parse(
  readFileSync(path.join(HERE, 'email', 'hosted-illustrations.json'), 'utf8'),
);
for (const [key, item] of Object.entries(EMAIL_CATALOGUE)) {
  item.illustration = EMAIL_ILLUSTRATIONS[key];
}
const HOSTED_EMAIL_IDS = args['brevo-template-ids']
  ? JSON.parse(readFileSync(args['brevo-template-ids'], 'utf8'))
  : null;
if (args['brevo-template-ids']) {
  const keys = Object.keys(EMAIL_CATALOGUE);
  const ids = Object.values(HOSTED_EMAIL_IDS ?? {});
  if (
    ids.length !== keys.length ||
    new Set(ids).size !== keys.length ||
    !keys.every((key) => Number.isSafeInteger(HOSTED_EMAIL_IDS?.[key]) && HOSTED_EMAIL_IDS[key] > 0)
  ) {
    throw new Error('Hosted Brevo requires one verified, unique numeric ID per catalogue entry');
  }
}
const DEFAULT_SETTINGS = {
  profile: 'default',
  rentflow_origin: 'http://127.0.0.1:5000',
  rentflow_prefix: '/api/v1/integrations/n8n',
  brevo_base_url: 'http://127.0.0.1:4010',
  waha_base_url: 'http://127.0.0.1:4010',
  waha_session: 'default',
  // Legacy key (Phase 2): read by brevoGuard only when email_provider_mode is absent.
  provider_mode: 'simulated',
  // WhatsApp (S5), Milestone B: "simulated" (loopback simulator) or "live" (the operator's own,
  // private WAHA). RentFlow additionally refuses a live send unless N8N_LIVE_WHATSAPP_ENABLED is
  // on and the number is an authorised test recipient. Off by default.
  whatsapp_provider_mode: 'simulated',
  // E-mail (S4), Phase 4: "simulated" (loopback simulator) or "live" (https://api.brevo.com,
  // verified sender). RentFlow additionally refuses a live send unless N8N_LIVE_EMAIL_ENABLED
  // is on and the address is an authorised test recipient.
  email_provider_mode: 'simulated',
  sender_email: 'notifications@rentflow.invalid',
  sender_name: 'RentFlow',
  app_base_url: 'http://127.0.0.1:5173',
  // Workflow 05 (prepaid Phase 4): "simulated" (loopback simulator) or "live" (Google).
  gmail_mode: 'simulated',
  gmail_api_base_url: 'http://127.0.0.1:4010',
  // Only the dedicated label is ever listed; handled mail carries one of the two labels below.
  nayapay_gmail_query:
    'label:rentflow-nayapay -label:rentflow-nayapay-ingested -label:rentflow-nayapay-attention newer_than:14d',
  // Gmail label IDS (not names) of rentflow-nayapay-ingested / rentflow-nayapay-attention.
  nayapay_ingested_label_id: 'Label_RentflowIngested',
  nayapay_attention_label_id: 'Label_RentflowAttention',
  // TEST profile only: an artificial delay (ms) between S5's checkpoint and its WAHA request,
  // to prove the send-window guard (Phase 2B). Never present in the production export.
  ...(PROFILE === 'test' && { test_send_delay_ms: '0' }),
  ...(PROFILE === 'test' && { test_brevo_invoice_pdf: '' }),
};
const SETTINGS = args.settings
  ? { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(args.settings, 'utf8')) }
  : DEFAULT_SETTINGS;

const cred = (key) => ({ [CRED[key].type]: { id: CRED[key].id, name: CRED[key].name } });
/** Code-node source: the Brevo adapter functions (brevo.mjs) followed by a node body. */
const withAdapter = (fns, fn) => `${fns.map((f) => f.toString()).join('\n')}\n${body(fn)}`;

// ---- node helpers ---------------------------------------------------------------------------
let uid = 0;
const id = (prefix) =>
  `${prefix}-${String(++uid).padStart(4, '0')}-0000-4000-8000-000000000000`.slice(0, 36);

/** Extracts the body of a function so Code-node source stays real, lintable JavaScript. */
const body = (fn) => {
  const src = fn.toString();
  return src
    .slice(src.indexOf('{') + 1, src.lastIndexOf('}'))
    .replace(/^\n/, '')
    .replace(/\s+$/, '');
};

const WEBHOOK_ENTRY = {
  // n8n's Webhook node records request headers (incl. the authentication header) in execution
  // data. Entry workflows that receive tokens from RentFlow/providers therefore keep no execution
  // data; failures still reach W12 (error workflow) and RentFlow. n8n still writes the run first
  // and deletes it afterwards: set EXECUTIONS_DATA_HARD_DELETE_BUFFER=0 and
  // EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL=1 (see docs/AUTOMATION-N8N-PHASE2.md, limitations).
  saveDataErrorExecution: 'none',
  saveDataSuccessExecution: 'none',
  saveManualExecutions: false,
  saveExecutionProgress: false,
};

/**
 * Milestone A: while a security copy is being built, `execute()` calls the copies (S1X…) and
 * `workflow()` gives the result its own id and no saved execution data. One-time links and
 * codes therefore never reach n8n's execution history (they live only in memory).
 */
const SECURITY_COPY = { S1: 'S1X', S3: 'S3X', S4: 'S4X', S5: 'S5X' };
let VARIANT = null;
function securityCopy(build) {
  VARIANT = SECURITY_COPY;
  try {
    return build();
  } finally {
    VARIANT = null;
  }
}

function workflow(key, name, nodes, connections, { error = true, extra = {} } = {}) {
  const copy = VARIANT && VARIANT[key];
  return {
    id: WF[copy || key],
    name: copy ? `${name} — account-security copy (no execution data)` : name,
    active: false,
    nodes,
    connections,
    settings: {
      executionOrder: 'v1',
      timezone: 'Asia/Karachi',
      callerPolicy: 'workflowsFromSameOwner',
      ...(error && { errorWorkflow: WF.W12 }),
      ...(VARIANT && WEBHOOK_ENTRY),
      ...extra,
    },
    pinData: {},
    meta: { templateCredsSetupCompleted: true, rentflowPhase: '2', rentflowProfile: PROFILE },
    tags: [],
  };
}
const N = (name, type, typeVersion, position, parameters, more = {}) => ({
  id: id('n'),
  name,
  type,
  typeVersion,
  position,
  parameters,
  ...more,
});
const subTrigger = (pos = [0, 0]) =>
  N('Input', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, pos, { inputSource: 'passthrough' });
const execute = (name, target, pos, { each = true } = {}) =>
  N(name, 'n8n-nodes-base.executeWorkflow', 1.2, pos, {
    source: 'database',
    workflowId: { __rl: true, value: WF[(VARIANT && VARIANT[target]) || target], mode: 'id' },
    mode: each ? 'each' : 'once',
    options: { waitForSubWorkflow: true },
  });
const code = (name, fn, pos, { each = true } = {}) =>
  N(name, 'n8n-nodes-base.code', 2, pos, {
    mode: each ? 'runOnceForEachItem' : 'runOnceForAllItems',
    jsCode: typeof fn === 'string' ? fn : body(fn),
  });
const set = (name, assignments, pos, { keep = true } = {}) =>
  N(name, 'n8n-nodes-base.set', 3.4, pos, {
    mode: 'manual',
    assignments: {
      assignments: Object.entries(assignments).map(([key, [type, value]]) => ({
        id: id('a'),
        name: key,
        value,
        type,
      })),
    },
    includeOtherFields: keep,
    options: {},
  });
const condition = (left, operation, right, type = 'string') => ({
  id: id('c'),
  leftValue: left,
  rightValue: right ?? '',
  operator: {
    type,
    operation,
    ...(['true', 'false', 'exists', 'notExists', 'empty', 'notEmpty'].includes(operation) && {
      singleValue: true,
    }),
  },
});
const conditions = (list, combinator = 'and') => ({
  options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
  conditions: list,
  combinator,
});
const ifNode = (name, list, pos) =>
  N(name, 'n8n-nodes-base.if', 2.2, pos, { conditions: conditions(list), options: {} });
const switchNode = (name, rules, pos) =>
  N(name, 'n8n-nodes-base.switch', 3.2, pos, {
    rules: {
      values: rules.map(([key, list]) => ({
        conditions: conditions(list),
        renameOutput: true,
        outputKey: key,
      })),
    },
    options: {},
  });
const dataTable = (name, table, operation, extra, pos, more = {}) =>
  N(
    name,
    'n8n-nodes-base.dataTable',
    1,
    pos,
    {
      resource: 'row',
      operation,
      dataTableId: { __rl: true, value: table, mode: 'name' },
      ...extra,
    },
    more,
  );
const getRows = (name, table, filters, pos, { limit = 1 } = {}) =>
  dataTable(
    name,
    table,
    'get',
    {
      matchType: 'allConditions',
      filters: {
        conditions: filters.map(([keyName, condition, keyValue]) => ({
          keyName,
          condition,
          ...(keyValue !== undefined && { keyValue }),
        })),
      },
      limit,
    },
    pos,
    { alwaysOutputData: true },
  );
const settingsRow = (pos) =>
  getRows('Settings', 'rf_settings', [['profile', 'eq', 'default']], pos);
const webhook = (
  name,
  pathName,
  credKey,
  pos,
  { respond = 'onReceived', code: status = 200, auth = 'headerAuth' } = {},
) =>
  N(
    name,
    'n8n-nodes-base.webhook',
    2,
    pos,
    {
      httpMethod: 'POST',
      path: pathName,
      authentication: auth,
      responseMode: respond,
      ...(respond === 'lastNode' && { responseData: 'allEntries' }),
      options: {
        // Webhook v2: the response code is an option (a top-level responseCode is ignored).
        ...(respond === 'onReceived' && {
          noResponseBody: true,
          responseCode: { values: { responseCode: status } },
        }),
      },
    },
    { webhookId: id('w').replace(/^w/, 'a'), credentials: cred(credKey) },
  );
const schedule = (name, field, every, pos) =>
  N(name, 'n8n-nodes-base.scheduleTrigger', 1.2, pos, {
    rule: { interval: [{ field, [`${field}Interval`]: every }] },
  });
const testTrigger = (slug, pos) =>
  PROFILE === 'test'
    ? webhook('TEST trigger (harness only)', `rf-test/${slug}`, 'testTrigger', pos, {
        respond: 'lastNode',
      })
    : null;
const connect = (pairs) => {
  const out = {};
  for (const [from, to, fromIndex = 0] of pairs) {
    out[from] ??= { main: [] };
    while (out[from].main.length <= fromIndex) out[from].main.push([]);
    out[from].main[fromIndex].push({ node: to, type: 'main', index: 0 });
  }
  return out;
};
/** A call to S1: the node builds the request item, then Execute Workflow runs S1 with it. */
const apiRequest = (name, { method, pathExpr, bodyExpr = 'null', scope = 'core' }, pos) =>
  set(
    name,
    {
      method: ['string', method],
      path: ['string', pathExpr],
      body: ['object', bodyExpr.startsWith('=') ? bodyExpr : `={{ ${bodyExpr} }}`],
      scope: ['string', scope],
    },
    pos,
    { keep: false },
  );
const heartbeat = (slug, pos) =>
  apiRequest(
    'Heartbeat request',
    {
      method: 'POST',
      pathExpr: '/health',
      bodyExpr: `({ kind: 'workflow', name: '${slug}', state: 'healthy', checkedAt: $now.toISO(), executionId: String($execution.id) })`,
    },
    pos,
  );

// ==== S1 rentflow-api =========================================================================
function s1() {
  const prepare = code(
    'Prepare request',
    function () {
      // Validates the call and serialises the body ONCE: these exact bytes are signed and sent.
      const input = $('Input').item.json;
      const settings = $json;
      const method = String(input.method || '').toUpperCase();
      const path = String(input.path || '');
      const scope = ['receipts', 'conversation', 'payments'].includes(input.scope)
        ? input.scope
        : 'core';
      if (!['GET', 'POST'].includes(method)) throw new Error('S1: unsupported method');
      if (!/^\/[A-Za-z0-9/_-]{1,120}$/.test(path)) throw new Error('S1: invalid path');
      if (scope === 'receipts' && !(method === 'POST' && path === '/receipts')) {
        // The receipts credential may only record receipts (RentFlow enforces this too).
        return {
          ok: false,
          status: 0,
          code: 'S1_SCOPE_GUARD',
          message: 'receipts scope: POST /receipts only',
          attempts: 0,
          guard: true,
        };
      }
      if (
        scope === 'conversation' &&
        !(
          method === 'POST' &&
          /^\/whatsapp\/(inbound|inbound\/[a-f0-9]{24}\/process|process-pending)$/.test(path)
        )
      ) {
        // Batch E: the conversation credential may only hand over and process WhatsApp
        // messages (RentFlow enforces the same scope).
        return {
          ok: false,
          status: 0,
          code: 'S1_SCOPE_GUARD',
          message: 'conversation scope: POST /whatsapp/* only',
          attempts: 0,
          guard: true,
        };
      }
      if (scope === 'payments' && !(method === 'POST' && path === '/payments/nayapay/emails')) {
        // Prepaid Phase 4: the payments credential may only hand over NayaPay emails.
        return {
          ok: false,
          status: 0,
          code: 'S1_SCOPE_GUARD',
          message: 'payments scope: POST /payments/nayapay/emails only',
          attempts: 0,
          guard: true,
        };
      }
      const origin = String(settings.rentflow_origin || '');
      if (
        !/^(https:\/\/[A-Za-z0-9.-]+(:\d+)?|http:\/\/(127\.0\.0\.1|localhost|\[::1\]|rentflow-api|api)(:\d+)?)$/.test(
          origin,
        )
      ) {
        throw new Error('S1: rentflow_origin must be https:// (or a loopback/internal http host)');
      }
      const prefix = String(settings.rentflow_prefix || '/api/v1/integrations/n8n');
      const bodyText = method === 'GET' || input.body == null ? '' : JSON.stringify(input.body);
      return {
        method,
        scope,
        signedPath: prefix + path,
        url: origin + prefix + path,
        bodyText,
        hasBody: bodyText !== '',
        attempt: 1,
        maxAttempts: 3,
      };
    },
    [440, 0],
  );
  const guard = ifNode(
    'Guarded?',
    [condition('={{ $json.guard }}', 'true', undefined, 'boolean')],
    [660, 0],
  );
  const nonce = N('Nonce', 'n8n-nodes-base.crypto', 2, [880, 100], {
    action: 'generate',
    dataPropertyName: 'nonce',
    encodingType: 'hex',
    stringLength: 32,
  });
  const canonical = set(
    'Canonical request',
    {
      timestamp: ['string', '={{ String($now.toMillis()) }}'],
      canonical: [
        'string',
        "={{ ['v2', String($now.toMillis()), $json.nonce, $json.method, $json.signedPath, $json.bodyText].join('\\n') }}",
      ],
    },
    [1100, 100],
  );
  // The timestamp is read once more from the canonical string so both always agree.
  const fixTs = set(
    'Timestamp',
    { timestamp: ['string', "={{ $json.canonical.split('\\n')[1] }}"] },
    [1320, 100],
  );
  const keepRule = uid; // the payments rule must not shift the other exports' ids either
  const paymentsRule = {
    ...condition('={{ $json.scope }}', 'equals', 'payments'),
    id: 'p0500003-0000-4000-8000-000000000000',
  };
  uid = keepRule;
  const byScope = switchNode(
    'Credential scope',
    [
      ['core', [condition('={{ $json.scope }}', 'equals', 'core')]],
      ['receipts', [condition('={{ $json.scope }}', 'equals', 'receipts')]],
      ['conversation', [condition('={{ $json.scope }}', 'equals', 'conversation')]],
      ['payments', [paymentsRule]],
    ],
    [1540, 100],
  );
  const hmac = (name, key, pos) =>
    N(
      name,
      'n8n-nodes-base.crypto',
      2,
      pos,
      {
        action: 'hmac',
        type: 'SHA256',
        value: '={{ $json.canonical }}',
        dataPropertyName: 'signature',
        encoding: 'hex',
      },
      { credentials: cred(key) },
    );
  const http = (name, key, pos) =>
    N(
      name,
      'n8n-nodes-base.httpRequest',
      4.2,
      pos,
      {
        method: '={{ $json.method }}',
        url: '={{ $json.url }}',
        authentication: 'genericCredentialType',
        genericAuthType: 'httpBearerAuth',
        sendHeaders: true,
        headerParameters: {
          parameters: [
            { name: 'X-RentFlow-Timestamp', value: '={{ $json.timestamp }}' },
            { name: 'X-RentFlow-Signature-Version', value: '2' },
            { name: 'X-RentFlow-Nonce', value: '={{ $json.nonce }}' },
            { name: 'X-RentFlow-Signature', value: '={{ $json.signature }}' },
          ],
        },
        // sendBody does not accept expressions (noDataExpression): always on; GET bodies are ''.
        sendBody: true,
        contentType: 'raw',
        // GET: no JSON content type, so the empty body is not parsed (and signs as '').
        rawContentType: "={{ $json.hasBody ? 'application/json' : 'text/plain' }}",
        body: '={{ $json.bodyText }}',
        options: {
          redirect: { redirect: { followRedirects: false } },
          response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
          timeout: 15000,
        },
      },
      { credentials: cred(key), onError: 'continueErrorOutput' },
    );
  const classify = code(
    'Classify response',
    function () {
      // Uniform handling of RentFlow answers. Never returns headers, tokens or request data.
      const req = $('Timestamp').item.json;
      const status = Number($json.statusCode || 0);
      const error = $json.body && $json.body.error ? $json.body.error : null;
      const result = (ok, kind) => ({
        ok,
        kind,
        status,
        code: error ? error.code : ok ? null : status ? `HTTP_${status}` : 'NETWORK_ERROR',
        message: error ? String(error.message || '').slice(0, 200) : null,
        details: error && error.details ? error.details : null,
        data: ok ? $json.body : null,
        attempts: req.attempt,
      });
      if (status >= 200 && status < 300) return result(true, 'ok');
      const transient = status === 0 || status === 429 || status >= 500;
      if (transient && req.attempt < req.maxAttempts) {
        const header = $json.headers ? $json.headers['retry-after'] : null;
        const retryAfter = Number(header);
        const wait =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter, 30)
            : 2 ** req.attempt;
        // A fresh nonce and signature are generated for the next attempt (loop to "Nonce").
        return {
          ...req,
          retry: true,
          waitSeconds: wait,
          attempt: req.attempt + 1,
          nonce: null,
          signature: null,
        };
      }
      if (status === 409) return result(false, 'conflict');
      if (transient) return result(false, 'transient');
      return result(false, 'rejected');
    },
    [2200, 100],
  );
  const retry = ifNode(
    'Retry?',
    [condition('={{ $json.retry }}', 'true', undefined, 'boolean')],
    [2420, 100],
  );
  const wait = N(
    'Back off',
    'n8n-nodes-base.wait',
    1.1,
    [2640, 0],
    { resume: 'timeInterval', amount: '={{ $json.waitSeconds }}', unit: 'seconds' },
    { webhookId: id('w').replace(/^w/, 'b') },
  );
  const strip = set(
    'Result',
    {
      ok: ['boolean', '={{ $json.ok }}'],
      kind: ['string', '={{ $json.kind }}'],
      status: ['number', '={{ $json.status }}'],
      code: ['string', '={{ $json.code }}'],
      message: ['string', '={{ $json.message }}'],
      details: ['object', '={{ $json.details }}'],
      data: ['object', '={{ $json.data }}'],
      attempts: ['number', '={{ $json.attempts }}'],
    },
    [2640, 200],
    { keep: false },
  );
  // Prepaid Phase 4 nodes get fixed ids (and do not advance the id counter), so adding them
  // leaves every other workflow's export unchanged.
  const keep = uid;
  const paymentsSign = hmac('Sign (payments)', 'paymentsHmac', [1760, 600]);
  const paymentsCall = http('Call RentFlow (payments)', 'paymentsBearer', [1980, 600]);
  uid = keep;
  paymentsSign.id = 'p0500001-0000-4000-8000-000000000000';
  paymentsCall.id = 'p0500002-0000-4000-8000-000000000000';
  const nodes = [
    subTrigger(),
    settingsRow([220, 0]),
    prepare,
    guard,
    nonce,
    canonical,
    fixTs,
    byScope,
    hmac('Sign (core)', 'coreHmac', [1760, 0]),
    hmac('Sign (receipts)', 'receiptsHmac', [1760, 200]),
    http('Call RentFlow (core)', 'coreBearer', [1980, 0]),
    http('Call RentFlow (receipts)', 'receiptsBearer', [1980, 200]),
    hmac('Sign (conversation)', 'conversationHmac', [1760, 400]),
    http('Call RentFlow (conversation)', 'conversationBearer', [1980, 400]),
    paymentsSign,
    paymentsCall,
    classify,
    retry,
    wait,
    strip,
  ];
  return workflow(
    'S1',
    'RentFlow S1 · rentflow-api (signed v2 requests)',
    nodes,
    connect([
      ['Input', 'Settings'],
      ['Settings', 'Prepare request'],
      ['Prepare request', 'Guarded?'],
      ['Guarded?', 'Result', 0],
      ['Guarded?', 'Nonce', 1],
      ['Nonce', 'Canonical request'],
      ['Canonical request', 'Timestamp'],
      ['Timestamp', 'Credential scope'],
      ['Credential scope', 'Sign (core)', 0],
      ['Credential scope', 'Sign (receipts)', 1],
      ['Sign (core)', 'Call RentFlow (core)'],
      ['Credential scope', 'Sign (conversation)', 2],
      ['Sign (receipts)', 'Call RentFlow (receipts)'],
      ['Sign (conversation)', 'Call RentFlow (conversation)'],
      ['Credential scope', 'Sign (payments)', 3],
      ['Sign (payments)', 'Call RentFlow (payments)'],
      ['Call RentFlow (payments)', 'Classify response', 0],
      ['Call RentFlow (payments)', 'Classify response', 1],
      ['Call RentFlow (conversation)', 'Classify response', 0],
      ['Call RentFlow (conversation)', 'Classify response', 1],
      ['Call RentFlow (core)', 'Classify response', 0],
      ['Call RentFlow (core)', 'Classify response', 1],
      ['Call RentFlow (receipts)', 'Classify response', 0],
      ['Call RentFlow (receipts)', 'Classify response', 1],
      ['Classify response', 'Retry?'],
      ['Retry?', 'Back off', 0],
      ['Retry?', 'Result', 1],
      ['Back off', 'Nonce'],
    ]),
  );
}

// ==== S2 route-event ==========================================================================
function s2() {
  const decide = code(
    'Decide route',
    function () {
      const event = $('Input').item.json;
      const rule = $('Routing rule').item.json;
      const template = $json;
      const fail = (reason) => ({
        action: 'misconfigured',
        reason,
        eventId: event.eventId,
        type: event.type,
      });
      if (!/^[a-f0-9]{24}$/.test(String(event.eventId || '')) || !event.claimToken)
        return fail('INVALID_EVENT_ITEM');
      if (!rule || !rule.template) return fail('ROUTING_RULE_MISSING');
      if (!template || template.template !== rule.template) return fail('TEMPLATE_MISSING');
      const channels = String(rule.channels || '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      if (channels.some((c) => !['email', 'whatsapp'].includes(c)))
        return fail('ROUTING_RULE_INVALID');
      return {
        action: 'dispatch',
        eventId: event.eventId,
        method: 'POST',
        path: `/events/${event.eventId}/dispatch`,
        scope: 'core',
        body: {
          claimToken: event.claimToken,
          template: rule.template,
          templateVersion: String(template.version),
          channels,
        },
      };
    },
    [660, 0],
  );
  const misconfigured = apiRequest(
    'Report misconfiguration',
    {
      method: 'POST',
      pathExpr: '/workflow-errors',
      bodyExpr:
        "({ workflow: 'route-event', executionId: String($execution.id), node: 'Decide route', severity: 'error', message: `Event ${$json.eventId} (${$json.type}) not dispatched: ${$json.reason}. It stays claimable and is retried until RentFlow's handoff limit, then marked failed.`, occurredAt: $now.toISO() })",
    },
    [1100, 200],
  );
  const outcome = code(
    'Dispatch outcome',
    function () {
      const res = $json;
      const eventId = $('Decide route').item.json.eventId;
      if (!res.ok) {
        return {
          eventId,
          dispatched: false,
          conflict: res.kind === 'conflict',
          code: res.code,
          claimEmail: false,
          report: res.kind !== 'conflict',
        };
      }
      const messages = res.data.messages || [];
      const emailWaiting = messages.some(
        (m) => m.channel === 'email' && ['pending', 'retry'].includes(m.status),
      );
      return {
        eventId,
        dispatched: true,
        duplicate: res.data.duplicate,
        messages: messages.length,
        skipped: (res.data.skipped || []).map((s) => `${s.channel}:${s.reason}`),
        claimEmail: emailWaiting,
        report: false,
      };
    },
    [1320, 0],
  );
  const claimEmail = ifNode(
    'Email waiting?',
    [condition('={{ $json.claimEmail }}', 'true', undefined, 'boolean')],
    [1540, 0],
  );
  const reportFailure = ifNode(
    'Unexpected answer?',
    [condition('={{ $json.report }}', 'true', undefined, 'boolean')],
    [1540, 200],
  );
  const failureReq = apiRequest(
    'Report dispatch failure',
    {
      method: 'POST',
      pathExpr: '/workflow-errors',
      bodyExpr:
        "({ workflow: 'route-event', executionId: String($execution.id), node: 'Dispatch', severity: 'error', message: `Dispatch of event ${$json.eventId} refused: ${$json.code}`, occurredAt: $now.toISO() })",
    },
    [1760, 200],
  );
  const claimReq = apiRequest(
    'Claim email jobs',
    {
      method: 'POST',
      pathExpr: '/jobs/claim',
      bodyExpr: "({ limit: 5, channels: ['email'], eventId: $json.eventId, origin: 'dispatch' })",
    },
    [1760, 0],
  );
  const split = N('Claimed jobs', 'n8n-nodes-base.splitOut', 1, [2200, 0], {
    fieldToSplitOut: 'data.items',
    options: {},
  });
  return workflow(
    'S2',
    'RentFlow S2 · route-event',
    [
      subTrigger(),
      getRows(
        'Routing rule',
        'rf_routing_rules',
        [
          ['event_type', 'eq', '={{ $json.type }}'],
          ['enabled', 'isTrue'],
        ],
        [220, 0],
      ),
      getRows('Template', 'rf_templates', [['template', 'eq', '={{ $json.template }}']], [440, 0]),
      decide,
      ifNode('Route found?', [condition('={{ $json.action }}', 'equals', 'dispatch')], [880, 0]),
      execute('Dispatch (S1)', 'S1', [1100, 0]),
      misconfigured,
      execute('Report (S1)', 'S1', [1320, 200]),
      outcome,
      claimEmail,
      reportFailure,
      failureReq,
      execute('Report failure (S1)', 'S1', [1980, 200]),
      claimReq,
      execute('Claim (S1)', 'S1', [1980, 0]),
      split,
      execute('Send email (S4)', 'S4', [2420, 0]),
    ],
    connect([
      ['Input', 'Routing rule'],
      ['Routing rule', 'Template'],
      ['Template', 'Decide route'],
      ['Decide route', 'Route found?'],
      ['Route found?', 'Dispatch (S1)', 0],
      ['Route found?', 'Report misconfiguration', 1],
      ['Report misconfiguration', 'Report (S1)'],
      ['Dispatch (S1)', 'Dispatch outcome'],
      ['Dispatch outcome', 'Email waiting?'],
      ['Email waiting?', 'Claim email jobs', 0],
      ['Email waiting?', 'Unexpected answer?', 1],
      ['Unexpected answer?', 'Report dispatch failure', 0],
      ['Report dispatch failure', 'Report failure (S1)'],
      ['Claim email jobs', 'Claim (S1)'],
      ['Claim (S1)', 'Claimed jobs'],
      ['Claimed jobs', 'Send email (S4)'],
    ]),
  );
}

// ==== S3 render-message ======================================================================
function s3() {
  const renderSource = function () {
    // Renders a functional template: PKT times, PKR amounts, neutralised user content.
    const job = $('Input').item.json;
    const row = $json;
    const appBase = String($('Settings').item.json.app_base_url || '');
    if (!row || !row.template || row.template !== job.template) {
      return { ...job, render: { ok: false, reason: 'TEMPLATE_MISSING' } };
    }
    let def;
    try {
      def = JSON.parse(row.definition);
    } catch {
      return { ...job, render: { ok: false, reason: 'TEMPLATE_INVALID' } };
    }
    const ugc = new Set(def.userContent || []);
    const vars = job.vars || {};
    const pkt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
    // eslint-disable-next-line no-control-regex -- strips line breaks and control characters on purpose
    const CONTROL = /[\u0000-\u001f\u007f]+/g;
    const neutral = (value) =>
      String(value ?? '')
        .replace(CONTROL, ' ') // no line breaks or control characters
        .replace(/[*_~`]/g, '') // no WhatsApp formatting injected by users
        .replace(/\{\{|\}\}|\{%|%\}/g, '') // no template-language markers (Brevo)
        .replace(/https?:\/\/\S+/gi, '[link removed]') // no links typed by users
        .slice(0, 200)
        .trim();
    const value = (spec) => {
      const [fn, name] = spec.includes(':') ? spec.split(':') : [null, spec];
      const raw = vars[name];
      if (fn === 'when') return raw ? `${pkt.format(new Date(raw))} PKT` : '—';
      if (fn === 'rs') return `Rs ${pkr.format(Number(raw) || 0)}`;
      if (raw == null) return '';
      return ugc.has(name) ? neutral(raw) : String(raw).slice(0, 200);
    };
    const fill = (text) =>
      String(text).replace(/\{([a-z]+:)?[A-Za-z]+\}/g, (m) => value(m.slice(1, -1)));
    const pick = (entry) => {
      if (entry == null) return '';
      if (typeof entry === 'string') return fill(entry);
      const truthy = entry.if ? Boolean(vars[entry.if]) : Number(vars[entry.gt0]) > 0;
      // then/else may be a nested condition (payment-mode wording); depth is bounded by the catalogue.
      return truthy ? pick(entry.then) : entry.else ? pick(entry.else) : '';
    };
    if (def.passthrough) {
      // Batch E: Flo replies are written and bounded by RentFlow (shared AI engine, grounded,
      // links to the website only). Only a conversation WhatsApp job may use them; the text is
      // passed through without templating (control characters except line breaks removed).
      if (job.channel !== 'whatsapp' || job.conversation !== true)
        return { ...job, render: { ok: false, reason: 'TEMPLATE_NOT_ALLOWED' } };
      const text = String(vars[def.passthrough] ?? '')
        // eslint-disable-next-line no-control-regex -- strips control characters on purpose
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ')
        .slice(0, Number(def.maxChars) || 1600)
        .trim();
      if (!text) return { ...job, render: { ok: false, reason: 'EMPTY_REPLY' } };
      return {
        ...job,
        render: {
          ok: true,
          templateId: job.template,
          templateVersion: String(row.version),
          whatsappText: text,
        },
      };
    }
    const title = pick(def.title);
    const lines = def.lines.map(pick).filter(Boolean);
    const link = fill(def.link || '/');
    const url =
      /^\/(?!\/)[\w\-/.?=&%#]*$/.test(link) && appBase
        ? appBase.replace(/\/$/, '') + link
        : appBase;
    const greeting =
      job.recipient && job.recipient.firstName
        ? `Hello ${neutral(job.recipient.firstName)},`
        : 'Hello,';
    const rendered = { ok: true, templateId: job.template, templateVersion: String(row.version) };
    if (job.channel === 'whatsapp') {
      rendered.whatsappText = [`*${title}*`, ...lines, url].join('\n');
    } else {
      const documentKey = `document_issued.${vars.documentType}`;
      let emailKey =
        job.template === 'document_issued' && Object.hasOwn(emailCatalogue, documentKey)
          ? documentKey
          : job.template;
      if (job.template === 'waitlist_available' && vars.packages) {
        emailKey = 'waitlist_available.package';
      }
      const brand = { ...emailCatalogue[job.template], ...emailCatalogue[emailKey] };
      const presentValues = (fields) =>
        Object.entries(fields ?? {})
          .filter(([spec]) => {
            const raw = vars[spec.split(':').at(-1)];
            return raw != null && raw !== '' && (!spec.startsWith('rs:') || Number.isFinite(raw));
          })
          .map(([spec, label]) => ({
            label,
            value: spec === 'packages' ? neutral(vars.packages) : value(spec),
          }));
      rendered.emailKey = emailKey;
      rendered.email = brevoEmailContent({
        title,
        greeting,
        lines,
        link: url,
        action: def.action,
        brand,
        details: presentValues(brand.details),
        highlight: presentValues(brand.highlight)[0],
      });
    }
    return { ...job, render: rendered };
  };
  const render = code(
    'Render',
    `const emailCatalogue = ${JSON.stringify(EMAIL_CATALOGUE)};\n` +
      withAdapter(
        [brandedEmailLayout, emailText, brandedEmailParams, brevoEmailContent],
        renderSource,
      ),
    [660, 0],
  );
  return workflow(
    'S3',
    'RentFlow S3 · render-message',
    [
      subTrigger(),
      settingsRow([220, 0]),
      getRows(
        'Template',
        'rf_templates',
        [['template', 'eq', "={{ $('Input').item.json.template }}"]],
        [440, 0],
      ),
      render,
    ],
    connect([
      ['Input', 'Settings'],
      ['Settings', 'Template'],
      ['Template', 'Render'],
    ]),
  );
}

// ==== S4 send-email-brevo ====================================================================
// Phase 4: one workflow for both e-mail modes. `email_provider_mode` = "simulated" (loopback
// simulator, Phase 2 behaviour) or "live" (https://api.brevo.com). The Brevo-specific logic is in
// brevo.mjs (unit-tested) and inlined into the Code nodes below.
function s4() {
  const guardSource = function () {
    // Stops before the checkpoint (certainly not sent; RentFlow retries later) unless the
    // provider endpoint matches the mode and the job is a rendered, dispatched e-mail.
    const job = $('Rendered').item.json;
    const s = $json;
    const g = brevoGuard(s);
    const stop = (errorCode, errorMessage) => ({
      action: 'abort',
      report: {
        jobId: job.jobId,
        claimToken: job.claimToken,
        outcome: 'retryable',
        provider: 'brevo',
        errorCode,
        errorMessage,
        retryAfterMs: 900000,
        templateId: job.template,
        templateVersion: job.templateVersion || null,
      },
    });
    if (!g.ok) return stop('PROVIDER_GUARD', g.reason);
    if (!job.render || !job.render.ok)
      return stop(
        job.render ? job.render.reason : 'RENDER_FAILED',
        'Template could not be rendered',
      );
    if (job.channel !== 'email' || !job.checkpointRequired)
      return stop('UNSUPPORTED_JOB', 'Only dispatched e-mail jobs are sent by S4');
    const hostedTemplateId =
      g.mode === 'live' && hostedEmailIds ? hostedEmailIds[job.render.emailKey] : null;
    if (
      g.mode === 'live' &&
      hostedEmailIds &&
      (!hostedTemplateId ||
        !validBrevoTemplateParams(job.render.email.params, job.security ? job.template : null))
    ) {
      return stop(
        'BREVO_TEMPLATE_CONFIG',
        'Mapped Brevo template or required parameters are invalid',
      );
    }
    return {
      action: 'continue',
      mode: g.mode,
      base: g.base,
      sender: { email: s.sender_email, name: s.sender_name },
      environment: g.environment,
      providerHost: g.providerHost,
      hostedTemplateId,
      ...(testProfile &&
        hostedTemplateId &&
        job.render.emailKey === 'document_issued.invoice' &&
        s.test_brevo_invoice_pdf && {
          testAttachment: [
            { name: 'RentFlow-Sample-Invoice.pdf', content: s.test_brevo_invoice_pdf },
          ],
        }),
    };
  };
  const guard = code(
    'Provider guard',
    `const hostedEmailIds = ${JSON.stringify(HOSTED_EMAIL_IDS)};\nconst testProfile = ${PROFILE === 'test'};\n` +
      withAdapter([brevoGuard, validBrevoTemplateParams], guardSource),
    [660, 0],
  );
  const checkpointReq = apiRequest(
    'Checkpoint request',
    {
      method: 'POST',
      pathExpr: "={{ `/jobs/${$('Rendered').item.json.jobId}/sending` }}",
      bodyExpr:
        "({ claimToken: $('Rendered').item.json.claimToken, provider: 'brevo', mode: $('Provider guard').item.json.mode, executionId: String($execution.id) })",
    },
    [1100, 0],
  );
  const decisionSource = function () {
    const job = $('Rendered').item.json;
    const ctx = $('Provider guard').item.json;
    const res = $json;
    if (!res.ok || !res.data || res.data.proceed !== true) {
      // RentFlow already finalised the job (suppressed/deferred/uncertain), or the claim is stale.
      return { action: 'stop', reason: res.ok ? res.data.reason : res.code };
    }
    if (res.data.mode && res.data.mode !== ctx.mode) {
      // RentFlow must have approved exactly this mode (defence in depth).
      return { action: 'stop', reason: 'MODE_MISMATCH' };
    }
    return {
      action: 'send',
      attempt: 1,
      live: ctx.mode === 'live',
      jobId: job.jobId,
      claimToken: job.claimToken,
      template: job.template,
      templateVersion: job.render.templateVersion,
      windowClosesAt: res.data.safetyWindowClosesAt,
      environment: ctx.environment,
      providerHost: ctx.providerHost,
      url: `${ctx.base}/v3/smtp/email`,
      brevoBody: brevoRequestBody({
        sender: ctx.sender,
        recipient: job.recipient,
        content: job.render.email,
        idempotencyKey: res.data.idempotencyKey,
        jobId: job.jobId,
        template: job.template,
        hostedTemplateId: ctx.hostedTemplateId,
        security: job.security === true,
        attachment: ctx.testAttachment,
      }),
    };
  };
  const decision = code(
    'Checkpoint decision',
    withAdapter([brevoRequestBody], decisionSource),
    [1540, 0],
  );
  const send = N(
    'Brevo send',
    'n8n-nodes-base.httpRequest',
    4.2,
    [1980, 0],
    {
      method: 'POST',
      url: '={{ $json.url }}',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'sendInBlueApi',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: '={{ JSON.stringify($json.brevoBody) }}',
      options: {
        redirect: { redirect: { followRedirects: false } },
        response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
        timeout: 8000,
      },
    },
    { credentials: cred('brevoApi'), onError: 'continueErrorOutput' },
  );
  const classifySource = function () {
    const req = $('Send attempt').item.json;
    const c = classifyBrevoAnswer({
      status: Number($json.statusCode || 0),
      body: $json.body,
      headers: $json.headers,
      attempt: req.attempt,
      windowClosesAt: req.windowClosesAt,
      live: req.live === true,
    });
    if (!c.final)
      return { ...req, final: false, waitSeconds: c.waitSeconds, attempt: req.attempt + 1 };
    return {
      final: true,
      providerDown: c.providerDown === true,
      report: {
        jobId: req.jobId,
        claimToken: req.claimToken,
        provider: 'brevo',
        templateId: req.template,
        templateVersion: req.templateVersion,
        environment: req.environment,
        providerHost: req.providerHost,
        ...c.report,
      },
    };
  };
  const classify = code(
    'Classify Brevo answer',
    withAdapter([brevoMessageId, classifyBrevoAnswer], classifySource),
    [2200, 0],
  );
  return workflow(
    'S4',
    'RentFlow S4 · send-email-brevo (simulated or live)',
    [
      subTrigger(),
      execute('Render (S3)', 'S3', [220, 0]),
      set('Rendered', {}, [330, 0]),
      settingsRow([440, 0]),
      guard,
      ifNode('Continue?', [condition('={{ $json.action }}', 'equals', 'continue')], [880, 0]),
      checkpointReq,
      execute('Checkpoint (S1)', 'S1', [1320, 0]),
      decision,
      ifNode('Proceed?', [condition('={{ $json.action }}', 'equals', 'send')], [1760, 0]),
      set('Send attempt', {}, [1870, 0]),
      send,
      classify,
      ifNode(
        'Retry same request?',
        [condition('={{ $json.final }}', 'false', undefined, 'boolean')],
        [2420, 0],
      ),
      N(
        'Back off',
        'n8n-nodes-base.wait',
        1.1,
        [2640, -150],
        { resume: 'timeInterval', amount: '={{ $json.waitSeconds }}', unit: 'seconds' },
        { webhookId: id('w').replace(/^w/, 'c') },
      ),
      set('Outcome', { report: ['object', '={{ $json.report }}'] }, [2640, 100], { keep: false }),
      set('Aborted', { report: ['object', '={{ $json.report }}'] }, [1100, 250], { keep: false }),
      execute('Report result (S6)', 'S6', [2860, 100]),
    ],
    connect([
      ['Input', 'Render (S3)'],
      ['Render (S3)', 'Rendered'],
      ['Rendered', 'Settings'],
      ['Settings', 'Provider guard'],
      ['Provider guard', 'Continue?'],
      ['Continue?', 'Checkpoint request', 0],
      ['Continue?', 'Aborted', 1],
      ['Aborted', 'Report result (S6)'],
      ['Checkpoint request', 'Checkpoint (S1)'],
      ['Checkpoint (S1)', 'Checkpoint decision'],
      ['Checkpoint decision', 'Proceed?'],
      ['Proceed?', 'Send attempt', 0],
      ['Send attempt', 'Brevo send'],
      ['Brevo send', 'Classify Brevo answer', 0],
      ['Brevo send', 'Classify Brevo answer', 1],
      ['Classify Brevo answer', 'Retry same request?'],
      ['Retry same request?', 'Back off', 0],
      ['Retry same request?', 'Outcome', 1],
      ['Back off', 'Send attempt'],
      ['Outcome', 'Report result (S6)'],
    ]),
  );
}

// ==== S5 send-whatsapp-waha ==================================================================
function s5() {
  const guardSource = function () {
    // Stops before the checkpoint (certainly not sent) unless the WAHA endpoint matches the mode
    // and the job is a rendered, dispatched WhatsApp message to a valid number.
    const job = $('Rendered').item.json;
    const g = wahaGuard($json);
    const stop = (outcome, errorCode, errorMessage) => ({
      action: 'abort',
      report: {
        jobId: job.jobId,
        claimToken: job.claimToken,
        outcome,
        provider: 'waha',
        errorCode,
        errorMessage,
        ...(outcome === 'retryable' && { retryAfterMs: 900000 }),
        templateId: job.template,
        templateVersion: job.templateVersion || null,
      },
    });
    if (!g.ok) return stop('retryable', 'PROVIDER_GUARD', g.reason);
    if (!job.render || !job.render.ok)
      return stop(
        'retryable',
        job.render ? job.render.reason : 'RENDER_FAILED',
        'Template could not be rendered',
      );
    if (job.channel !== 'whatsapp' || !job.checkpointRequired)
      return stop('retryable', 'UNSUPPORTED_JOB', 'Only dispatched WhatsApp jobs are sent by S5');
    const chatId = wahaChatId(job.recipient && job.recipient.address);
    if (!chatId) return stop('permanent', 'INVALID_RECIPIENT', 'Not a valid WhatsApp number');
    return {
      action: 'continue',
      mode: g.mode,
      base: g.base,
      session: g.session,
      chatId,
      environment: g.environment,
      providerHost: g.providerHost,
    };
  };
  const guard = code('Provider guard', withAdapter([wahaGuard, wahaChatId], guardSource), [660, 0]);
  const configReq = apiRequest('Config request', { method: 'GET', pathExpr: '/config' }, [1100, 0]);
  const precheck = code(
    'Channel precheck',
    function () {
      // Operational settings come from RentFlow (never hardcoded here): pause, quiet hours, health.
      const job = $('Rendered').item.json;
      const res = $json;
      if (!res.ok) return { action: 'stop', reason: res.code };
      const channel = res.data.config.channels.whatsapp;
      // Batch F: a Flo reply follows the conversational policy (no quiet hours); RentFlow's
      // checkpoint re-decides either way. Older RentFlow versions have no `conversation` view.
      const wa = job.conversation === true && channel.conversation ? channel.conversation : channel;
      // A one-off operator exception for this one message's recipient (RentFlow marks the
      // claim): quiet hours alone do not stop it here; the checkpoint re-decides.
      const excepted =
        job.quietHoursException === true && wa === channel && wa.blockedReason === 'QUIET_HOURS';
      if (!wa.deliverable && !excepted) {
        const until = wa === channel ? res.data.config.quietHours.endsAt : null;
        const retryAfterMs = until
          ? Math.max(60000, new Date(until).getTime() - Date.now())
          : 300000;
        return {
          action: 'defer',
          report: {
            jobId: job.jobId,
            claimToken: job.claimToken,
            outcome: 'deferred',
            provider: 'waha',
            errorCode: wa.blockedReason || 'PAUSED',
            errorMessage: 'WhatsApp not deliverable now',
            retryAfterMs,
            templateId: job.template,
            templateVersion: job.render.templateVersion,
          },
        };
      }
      return { action: 'continue' };
    },
    [1540, 0],
  );
  const sessionCheck = N(
    'WAHA session status',
    'n8n-nodes-base.httpRequest',
    4.2,
    [1980, 0],
    {
      method: 'GET',
      url: "={{ `${$('Provider guard').item.json.base}/api/sessions/${encodeURIComponent($('Provider guard').item.json.session)}` }}",
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: {
        redirect: { redirect: { followRedirects: false } },
        response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
        timeout: 8000,
      },
    },
    { credentials: cred('wahaApi'), onError: 'continueErrorOutput' },
  );
  const sessionSource = function () {
    const job = $('Rendered').item.json;
    const state = wahaSessionState({ status: Number($json.statusCode || 0), body: $json.body });
    if (state === 'WORKING') return { action: 'checkpoint' };
    return {
      action: 'defer',
      sessionState: state,
      report: {
        jobId: job.jobId,
        claimToken: job.claimToken,
        outcome: 'deferred',
        provider: 'waha',
        errorCode: `SESSION_${state}`,
        errorMessage: 'WhatsApp session is not working',
        retryAfterMs: 300000,
        templateId: job.template,
        templateVersion: job.render.templateVersion,
      },
    };
  };
  const sessionDecision = code(
    'Session decision',
    withAdapter([wahaSessionState], sessionSource),
    [2200, 0],
  );
  const checkpointReq = apiRequest(
    'Checkpoint request',
    {
      method: 'POST',
      pathExpr: "={{ `/jobs/${$('Rendered').item.json.jobId}/sending` }}",
      bodyExpr:
        "({ claimToken: $('Rendered').item.json.claimToken, provider: 'waha', mode: $('Provider guard').item.json.mode, executionId: String($execution.id) })",
    },
    [2640, 0],
  );
  const decision = code(
    'Checkpoint decision',
    function () {
      const job = $('Rendered').item.json;
      const ctx = $('Provider guard').item.json;
      const res = $json;
      if (!res.ok || !res.data || res.data.proceed !== true)
        return { action: 'stop', reason: res.ok ? res.data.reason : res.code };
      // RentFlow must have approved exactly this mode (defence in depth).
      if (res.data.mode && res.data.mode !== ctx.mode)
        return { action: 'stop', reason: 'MODE_MISMATCH' };
      // Phase 2B: RentFlow took the pacing slot at this checkpoint; the WAHA request must start
      // within sendWithinMs of this answer, or not at all (checked right before the HTTP node).
      const sendWithinMs = Math.min(Number(res.data.sendWithinMs) || 5000, 5000);
      return {
        action: 'send',
        sendBy: Date.now() + sendWithinMs,
        jobId: job.jobId,
        claimToken: job.claimToken,
        template: job.template,
        templateVersion: job.render.templateVersion,
        environment: ctx.environment,
        providerHost: ctx.providerHost,
        url: `${ctx.base}/api/sendText`,
        wahaBody: { session: ctx.session, chatId: ctx.chatId, text: job.render.whatsappText },
      };
    },
    [3080, 0],
  );
  const windowGuard = code(
    'Send window guard',
    function () {
      // Immediately before the provider request: still inside the checkpoint's send window?
      // If not, nothing is sent (certainly not sent → RentFlow hands the pacing slot back).
      const req = $('Checkpoint decision').item.json;
      const now = Date.now();
      if (!(now <= Number(req.sendBy))) {
        return {
          action: 'late',
          report: {
            jobId: req.jobId,
            claimToken: req.claimToken,
            outcome: 'deferred',
            provider: 'waha',
            errorCode: 'SEND_WINDOW_MISSED',
            errorMessage: 'Provider request not started within the checkpoint window; not sent',
            retryAfterMs: 0,
            templateId: req.template,
            templateVersion: req.templateVersion,
          },
        };
      }
      return { ...req, action: 'send', sendAttemptAt: new Date(now).toISOString() };
    },
    [3410, 0],
  );
  const testDelay =
    PROFILE === 'test'
      ? [
          ifNode(
            'TEST delay? (harness only)',
            [
              condition(
                "={{ Number($('Settings').item.json.test_send_delay_ms || 0) > 0 }}",
                'true',
                undefined,
                'boolean',
              ),
            ],
            [3300, 200],
          ),
          N('TEST delay after checkpoint (harness only)', 'n8n-nodes-base.wait', 1.1, [3300, 400], {
            resume: 'timeInterval',
            amount: "={{ Number($('Settings').item.json.test_send_delay_ms) / 1000 }}",
            unit: 'seconds',
          }),
        ]
      : [];
  const send = N(
    'WAHA send (never retried)',
    'n8n-nodes-base.httpRequest',
    4.2,
    [3520, 0],
    {
      method: 'POST',
      url: '={{ $json.url }}',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: '={{ JSON.stringify($json.wahaBody) }}',
      options: {
        redirect: { redirect: { followRedirects: false } },
        response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
        timeout: 8000,
      },
    },
    { credentials: cred('wahaApi'), onError: 'continueErrorOutput', retryOnFail: false },
  );
  const classifySource = function () {
    // WAHA has no idempotency: after the checkpoint, anything but a definite "not sent" is
    // uncertain and is never retried automatically (waha.mjs classifyWahaAnswer).
    const req = $('Send window guard').item.json;
    const c = classifyWahaAnswer({
      status: Number($json.statusCode || 0),
      body: $json.body,
      headers: $json.headers,
    });
    return {
      ...(c.providerDown && { providerDown: true }),
      report: {
        jobId: req.jobId,
        claimToken: req.claimToken,
        provider: 'waha',
        // When the request really started (RentFlow measures the next pacing slot from it).
        sendAttemptAt: req.sendAttemptAt,
        templateId: req.template,
        templateVersion: req.templateVersion,
        environment: req.environment,
        providerHost: req.providerHost,
        ...c.report,
      },
    };
  };
  const classify = code(
    'Classify WAHA answer',
    withAdapter([wahaMessageId, classifyWahaAnswer], classifySource),
    [3740, 0],
  );
  return workflow(
    'S5',
    'RentFlow S5 · send-whatsapp-waha (simulated or live)',
    [
      subTrigger(),
      execute('Render (S3)', 'S3', [220, 0]),
      set('Rendered', {}, [330, 0]),
      settingsRow([440, 0]),
      guard,
      ifNode('Continue?', [condition('={{ $json.action }}', 'equals', 'continue')], [880, 0]),
      configReq,
      execute('Config (S1)', 'S1', [1320, 0]),
      precheck,
      ifNode('Deliverable?', [condition('={{ $json.action }}', 'equals', 'continue')], [1760, 0]),
      sessionCheck,
      sessionDecision,
      ifNode(
        'Session working?',
        [condition('={{ $json.action }}', 'equals', 'checkpoint')],
        [2420, 0],
      ),
      checkpointReq,
      execute('Checkpoint (S1)', 'S1', [2860, 0]),
      decision,
      ifNode('Proceed?', [condition('={{ $json.action }}', 'equals', 'send')], [3190, 0]),
      ...testDelay,
      windowGuard,
      ifNode(
        'Inside send window?',
        [condition('={{ $json.action }}', 'equals', 'send')],
        [3520, -150],
      ),
      send,
      classify,
      set('Not sent', { report: ['object', '={{ $json.report }}'] }, [2640, 250], { keep: false }),
      execute('Report result (S6)', 'S6', [3960, 100]),
    ],
    connect([
      ['Input', 'Render (S3)'],
      ['Render (S3)', 'Rendered'],
      ['Rendered', 'Settings'],
      ['Settings', 'Provider guard'],
      ['Provider guard', 'Continue?'],
      ['Continue?', 'Config request', 0],
      ['Continue?', 'Not sent', 1],
      ['Config request', 'Config (S1)'],
      ['Config (S1)', 'Channel precheck'],
      ['Channel precheck', 'Deliverable?'],
      ['Deliverable?', 'WAHA session status', 0],
      ['Deliverable?', 'Not sent', 1],
      ['WAHA session status', 'Session decision', 0],
      ['WAHA session status', 'Session decision', 1],
      ['Session decision', 'Session working?'],
      ['Session working?', 'Checkpoint request', 0],
      ['Session working?', 'Not sent', 1],
      ['Checkpoint request', 'Checkpoint (S1)'],
      ['Checkpoint (S1)', 'Checkpoint decision'],
      ['Checkpoint decision', 'Proceed?'],
      ...(PROFILE === 'test'
        ? [
            ['Proceed?', 'TEST delay? (harness only)', 0],
            ['TEST delay? (harness only)', 'TEST delay after checkpoint (harness only)', 0],
            ['TEST delay? (harness only)', 'Send window guard', 1],
            ['TEST delay after checkpoint (harness only)', 'Send window guard'],
          ]
        : [['Proceed?', 'Send window guard', 0]]),
      ['Send window guard', 'Inside send window?'],
      ['Inside send window?', 'WAHA send (never retried)', 0],
      ['Inside send window?', 'Not sent', 1],
      ['WAHA send (never retried)', 'Classify WAHA answer', 0],
      ['WAHA send (never retried)', 'Classify WAHA answer', 1],
      ['Classify WAHA answer', 'Report result (S6)'],
      ['Not sent', 'Report result (S6)'],
    ]),
  );
}

// ==== S6 report-result =======================================================================
function s6() {
  const build = code(
    'Build result',
    function () {
      const r = $json.report || {};
      if (!r.jobId || !r.claimToken || !r.outcome) return { skip: true };
      const body = {
        claimToken: r.claimToken,
        outcome: r.outcome,
        provider: r.provider || 'n8n',
        environment: r.environment || 'mock',
      };
      for (const key of [
        'providerMessageId',
        'errorCode',
        'errorMessage',
        'retryAfterMs',
        'templateId',
        'templateVersion',
        'providerHost',
        'sendAttemptAt',
      ]) {
        if (r[key] != null)
          body[key] = key === 'errorMessage' ? String(r[key]).slice(0, 300) : r[key];
      }
      body.executionId = String($execution.id);
      return { method: 'POST', path: `/jobs/${r.jobId}/result`, scope: 'core', body };
    },
    [220, 0],
  );
  const summary = code(
    'Summary',
    function () {
      const r = $json;
      return {
        reported: r.ok,
        status: r.ok ? r.data.status : null,
        duplicate: r.ok ? r.data.duplicate : null,
        code: r.code,
      };
    },
    [880, 0],
  );
  return workflow(
    'S6',
    'RentFlow S6 · report-result',
    [
      subTrigger(),
      build,
      ifNode(
        'Has result?',
        [condition('={{ $json.skip === true }}', 'false', undefined, 'boolean')],
        [440, 0],
      ),
      execute('Report (S1)', 'S1', [660, 0]),
      summary,
    ],
    connect([
      ['Input', 'Build result'],
      ['Build result', 'Has result?'],
      ['Has result?', 'Report (S1)', 0],
      ['Report (S1)', 'Summary'],
    ]),
  );
}

// ==== W0 config-sync (repeat-safe import of routing rules, templates and default settings) ====
function w0() {
  const columns = {
    rf_settings: Object.keys(DEFAULT_SETTINGS).map((name) => ({ name, type: 'string' })),
    rf_routing_rules: [
      { name: 'event_type', type: 'string' },
      { name: 'template', type: 'string' },
      { name: 'channels', type: 'string' },
      { name: 'enabled', type: 'boolean' },
      { name: 'rules_version', type: 'string' },
    ],
    rf_templates: [
      { name: 'template', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'brevo_template_id', type: 'number' },
      { name: 'definition', type: 'string' },
      { name: 'templates_version', type: 'string' },
    ],
  };
  const create = (table, pos) =>
    N(`Ensure ${table}`, 'n8n-nodes-base.dataTable', 1, pos, {
      resource: 'table',
      operation: 'create',
      tableName: table,
      columns: { column: columns[table] },
      options: { createIfNotExists: true },
    });
  const rules = ROUTING.rules.map((r) => ({
    event_type: r.eventType,
    template: r.template,
    channels: r.channels.join(','),
    enabled: true,
    rules_version: ROUTING.version,
  }));
  const templates = Object.entries(TEMPLATES.templates).map(([name, t]) => ({
    template: name,
    version: t.version,
    brevo_template_id: HOSTED_EMAIL_IDS?.[name] ?? t.brevoTemplateId,
    definition: JSON.stringify({
      title: t.title,
      lines: t.lines,
      link: t.link,
      ...(t.action && { action: t.action }),
      ...(t.security && { security: true }),
      ...(t.passthrough && { passthrough: t.passthrough, maxChars: t.maxChars }),
      userContent: TEMPLATES.userContent,
    }),
    templates_version: TEMPLATES.version,
  }));
  const raw = (name, value, pos) =>
    N(name, 'n8n-nodes-base.set', 3.4, pos, {
      mode: 'raw',
      jsonOutput: JSON.stringify(value),
      options: {},
    });
  const upsert = (name, table, key, fields, pos) =>
    dataTable(
      name,
      table,
      'upsert',
      {
        filters: {
          conditions: [{ keyName: key, condition: 'eq', keyValue: `={{ $json.${key} }}` }],
        },
        columns: {
          mappingMode: 'defineBelow',
          value: Object.fromEntries(fields.map((f) => [f, `={{ $json.${f} }}`])),
          matchingColumns: [],
          schema: [],
        },
        options: {},
      },
      pos,
    );
  const disableStale = (name, table, versionColumn, version, set, pos) =>
    dataTable(
      name,
      table,
      'update',
      {
        matchType: 'allConditions',
        filters: { conditions: [{ keyName: versionColumn, condition: 'neq', keyValue: version }] },
        columns: { mappingMode: 'defineBelow', value: set, matchingColumns: [], schema: [] },
        options: {},
      },
      pos,
      { alwaysOutputData: true, executeOnce: true },
    );
  const trigger = testTrigger('config-sync', [0, 200]);
  // One linear pass (each step runs once): tables → default settings if missing → rules →
  // disable rules no longer in the repository → templates → summary.
  const nodes = [
    N('Run config sync', 'n8n-nodes-base.manualTrigger', 1, [0, 0], {}),
    ...(trigger ? [trigger] : []),
    create('rf_settings', [220, 0]),
    create('rf_routing_rules', [440, 0]),
    create('rf_templates', [660, 0]),
    getRows('Current settings', 'rf_settings', [['profile', 'eq', 'default']], [880, 0]),
    ifNode(
      'Settings present?',
      [condition('={{ $json.profile }}', 'equals', 'default')],
      [1100, 0],
    ),
    raw('Default settings', SETTINGS, [1320, 150]),
    dataTable(
      'Insert default settings',
      'rf_settings',
      'insert',
      {
        columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
        options: {},
      },
      [1540, 150],
    ),
    { ...raw('Routing rules (repository)', { rules }, [1760, 0]), executeOnce: true },
    N('Each rule', 'n8n-nodes-base.splitOut', 1, [1980, 0], {
      fieldToSplitOut: 'rules',
      options: {},
    }),
    upsert(
      'Upsert rule',
      'rf_routing_rules',
      'event_type',
      ['event_type', 'template', 'channels', 'enabled', 'rules_version'],
      [2200, 0],
    ),
    disableStale(
      'Disable rules not in repository',
      'rf_routing_rules',
      'rules_version',
      ROUTING.version,
      { enabled: false },
      [2420, 0],
    ),
    { ...raw('Templates (repository)', { templates }, [2640, 0]), executeOnce: true },
    N('Each template', 'n8n-nodes-base.splitOut', 1, [2860, 0], {
      fieldToSplitOut: 'templates',
      options: {},
    }),
    upsert(
      'Upsert template',
      'rf_templates',
      'template',
      ['template', 'version', 'brevo_template_id', 'definition', 'templates_version'],
      [3080, 0],
    ),
    N(
      'Done',
      'n8n-nodes-base.set',
      3.4,
      [3300, 0],
      {
        mode: 'raw',
        jsonOutput: JSON.stringify({
          synced: true,
          rulesVersion: ROUTING.version,
          templatesVersion: TEMPLATES.version,
          rules: rules.length,
          templates: templates.length,
        }),
        options: {},
      },
      { executeOnce: true },
    ),
  ];
  return workflow(
    'W0',
    'RentFlow W0 · config-sync (routing rules, templates, settings)',
    nodes,
    connect([
      ['Run config sync', 'Ensure rf_settings'],
      ...(trigger ? [['TEST trigger (harness only)', 'Ensure rf_settings']] : []),
      ['Ensure rf_settings', 'Ensure rf_routing_rules'],
      ['Ensure rf_routing_rules', 'Ensure rf_templates'],
      ['Ensure rf_templates', 'Current settings'],
      ['Current settings', 'Settings present?'],
      ['Settings present?', 'Routing rules (repository)', 0],
      ['Settings present?', 'Default settings', 1],
      ['Default settings', 'Insert default settings'],
      ['Insert default settings', 'Routing rules (repository)'],
      ['Routing rules (repository)', 'Each rule'],
      ['Each rule', 'Upsert rule'],
      ['Upsert rule', 'Disable rules not in repository'],
      ['Disable rules not in repository', 'Templates (repository)'],
      ['Templates (repository)', 'Each template'],
      ['Each template', 'Upsert template'],
      ['Upsert template', 'Done'],
    ]),
    { error: false },
  );
}

// ==== W1 event-intake ========================================================================
/**
 * Phase 2B — signed pushes. RentFlow sends `Authorization: Bearer <JWT>` (HS256, 60 s, single-use
 * jti; claims iss/aud/sub/evt/etype/mth/iat/exp). The Webhook node's native "JWT Auth" verifies
 * the signature, algorithm and expiry with an encrypted credential BEFORE any execution starts
 * (403 otherwise). W1 then checks the claims against the body (tampering), and forwards the token
 * to RentFlow, which verifies it again and accepts each jti once (replay → 409). No reusable
 * secret ever appears in the request, the execution data or this export.
 */
function w1() {
  const checkClaims = code(
    'Check push claims',
    function () {
      const p = $json.jwtPayload || {};
      const b = $json.body || {};
      const auth = String(($json.headers || {}).authorization || '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const now = Math.floor(Date.now() / 1000);
      const problems = [];
      if (p.iss !== 'rentflow') problems.push('issuer');
      if (p.aud !== 'rentflow-n8n-event-intake') problems.push('audience');
      if (p.mth !== 'POST') problems.push('method');
      const lifetime = Number(p.exp) - Number(p.iat);
      if (!Number.isInteger(p.iat) || !Number.isInteger(p.exp) || lifetime <= 0 || lifetime > 60)
        problems.push('lifetime');
      if (!(Number(p.exp) > now)) problems.push('expired');
      if (Number(p.iat) > now + 30) problems.push('issued-in-future');
      if (!/^[a-f0-9]{32}$/.test(String(p.jti || ''))) problems.push('jti');
      if (!/^[a-f0-9]{24}$/.test(String(p.evt || '')) || p.sub !== p.evt) problems.push('event');
      // The body must say exactly what was signed: nothing more, nothing different.
      const keys = Object.keys(b).sort().join(',');
      if (keys !== 'eventId,type' || b.eventId !== p.evt || b.type !== p.etype)
        problems.push('body-mismatch');
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) problems.push('token');
      if (problems.length) return { respond: 401, claimed: false, reject: problems.join(',') };
      // Only signed values leave this node.
      return { valid: true, eventId: p.evt, type: p.etype, pushToken: token };
    },
    [220, 0],
  );
  const outcome = code(
    'Push outcome',
    function () {
      const r = $json;
      if (r.ok && r.data && r.data.item) return { respond: 202, claimed: true, item: r.data.item };
      if (r.code === 'PUSH_REPLAYED') return { respond: 409, claimed: false, reject: 'replayed' };
      if (/^PUSH_/.test(String(r.code || '')))
        return { respond: 401, claimed: false, reject: String(r.code).toLowerCase() };
      // A valid push for an event that is already claimed/dispatched/closed: nothing to do.
      if (r.status === 409 || r.status === 404) return { respond: 202, claimed: false };
      // RentFlow unreachable: RentFlow re-pushes later (fresh token), and W2 sweeps.
      return { respond: 503, claimed: false };
    },
    [1100, 0],
  );
  return workflow(
    'W1',
    'RentFlow W1 · event-intake (signed webhook push)',
    [
      webhook('RentFlow event (signed push)', 'rentflow-event', 'eventWebhook', [0, 0], {
        respond: 'responseNode',
        auth: 'jwtAuth',
      }),
      checkClaims,
      ifNode(
        'Valid push?',
        [condition('={{ $json.valid === true }}', 'true', undefined, 'boolean')],
        [440, 0],
      ),
      apiRequest(
        'Claim request',
        {
          method: 'POST',
          pathExpr: '={{ `/events/${$json.eventId}/claim` }}',
          bodyExpr: '({ pushToken: $json.pushToken })',
        },
        [660, 0],
      ),
      execute('Claim event (S1)', 'S1', [880, 0]),
      outcome,
      N('Answer RentFlow', 'n8n-nodes-base.respondToWebhook', 1.1, [1320, 100], {
        respondWith: 'noData',
        options: { responseCode: '={{ $json.respond }}' },
      }),
      ifNode(
        'Claimed?',
        [condition('={{ $json.claimed === true }}', 'true', undefined, 'boolean')],
        [1540, 100],
      ),
      set(
        'Claimed event',
        {
          eventId: ['string', '={{ $json.item.eventId }}'],
          type: ['string', '={{ $json.item.type }}'],
          claimToken: ['string', '={{ $json.item.claimToken }}'],
          source: ['string', 'webhook'],
        },
        [1760, 0],
        { keep: false },
      ),
      execute('Route (S2)', 'S2', [1980, 0]),
      ifNode(
        'Rejected?',
        [condition('={{ $json.reject }}', 'exists', undefined, 'string')],
        [1760, 250],
      ),
      // Reported through W12 (error workflow) → RentFlow /workflow-errors. Never the token.
      N('Reject event push', 'n8n-nodes-base.stopAndError', 1, [1980, 250], {
        errorMessage: "={{ 'Event push rejected: ' + $json.reject }}",
      }),
    ],
    connect([
      ['RentFlow event (signed push)', 'Check push claims'],
      ['Check push claims', 'Valid push?'],
      ['Valid push?', 'Claim request', 0],
      ['Valid push?', 'Answer RentFlow', 1],
      ['Claim request', 'Claim event (S1)'],
      ['Claim event (S1)', 'Push outcome'],
      ['Push outcome', 'Answer RentFlow'],
      ['Answer RentFlow', 'Claimed?'],
      ['Claimed?', 'Claimed event', 0],
      ['Claimed?', 'Rejected?', 1],
      ['Claimed event', 'Route (S2)'],
      ['Rejected?', 'Reject event push', 0],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

// ==== scheduled workflows (W2–W7) ============================================================
function scheduled(key, name, slug, [field, every], chain, extraNodes = [], extraConnections = []) {
  const trigger = testTrigger(slug, [0, 200]);
  const first = chain[0].name;
  const nodes = [
    schedule('Schedule', field, every, [0, 0]),
    ...(trigger ? [trigger] : []),
    ...chain,
    ...extraNodes,
  ];
  const pairs = [['Schedule', first], ...(trigger ? [['TEST trigger (harness only)', first]] : [])];
  for (let i = 0; i < chain.length - 1; i += 1) pairs.push([chain[i].name, chain[i + 1].name]);
  return workflow(key, name, nodes, connect([...pairs, ...extraConnections]));
}

function w2() {
  // Two passes per run: (1) claim ready/abandoned events and route them (missed webhooks),
  // (2) claim dispatched email jobs that are due (new or retry) and send them.
  const trigger = testTrigger('event-sweep', [0, 200]);
  const nodes = [
    schedule('Schedule', 'minutes', 2, [0, 0]),
    ...(trigger ? [trigger] : []),
    heartbeat('event-sweep', [220, -200]),
    execute('Heartbeat (S1)', 'S1', [440, -200]),
    apiRequest(
      'Claim events request',
      { method: 'POST', pathExpr: '/events/claim', bodyExpr: '({ limit: 10 })' },
      [220, 0],
    ),
    execute('Claim events (S1)', 'S1', [440, 0]),
    N('Each event', 'n8n-nodes-base.splitOut', 1, [660, 0], {
      fieldToSplitOut: 'data.items',
      options: {},
    }),
    set('Event', { source: ['string', 'sweep'] }, [880, 0]),
    execute('Route (S2)', 'S2', [1100, 0]),
    // Batch F closure: the e-mail backlog sweep asks for up to 50. RentFlow hands out at most
    // N8N_CLAIM_MAX_BATCH (default 20), oldest first, never more than the channel's remaining
    // hourly/daily budget; Brevo sends stay sequential (S4, one at a time).
    apiRequest(
      'Claim email request',
      {
        method: 'POST',
        pathExpr: '/jobs/claim',
        bodyExpr: "({ limit: 50, channels: ['email'], origin: 'dispatch' })",
      },
      [660, 250],
    ),
    execute('Claim email (S1)', 'S1', [880, 250]),
    N('Each email job', 'n8n-nodes-base.splitOut', 1, [1100, 250], {
      fieldToSplitOut: 'data.items',
      options: {},
    }),
    execute('Send email (S4)', 'S4', [1320, 250]),
  ];
  return workflow(
    'W2',
    'RentFlow W2 · event-sweep (missed handoffs + email retries)',
    nodes,
    connect([
      ['Schedule', 'Heartbeat request'],
      ['Schedule', 'Claim events request'],
      ...(trigger ? [['TEST trigger (harness only)', 'Claim events request']] : []),
      ['Heartbeat request', 'Heartbeat (S1)'],
      ['Claim events request', 'Claim events (S1)'],
      ['Claim events (S1)', 'Each event'],
      ['Each event', 'Event'],
      ['Event', 'Route (S2)'],
      ['Claim events (S1)', 'Claim email request'],
      ['Claim email request', 'Claim email (S1)'],
      ['Claim email (S1)', 'Each email job'],
      ['Each email job', 'Send email (S4)'],
    ]),
  );
}

const simpleOps = (key, name, slug, every, pathName) =>
  scheduled(key, name, slug, every, [
    apiRequest(
      `${slug} request`,
      { method: 'POST', pathExpr: pathName, bodyExpr: '({})' },
      [220, 0],
    ),
    execute('Run (S1)', 'S1', [440, 0]),
    set(
      'Outcome',
      {
        ok: ['boolean', '={{ $json.ok }}'],
        result: ['object', '={{ $json.data }}'],
        code: ['string', '={{ $json.code }}'],
      },
      [660, 0],
      { keep: false },
    ),
    heartbeat(slug, [880, 0]),
    execute('Heartbeat (S1)', 'S1', [1100, 0]),
  ]);

function w4() {
  return scheduled(
    'W4',
    'RentFlow W4 · whatsapp-dispatcher (one message per claim)',
    'whatsapp-dispatcher',
    ['minutes', 1],
    [
      apiRequest(
        'Claim WhatsApp request',
        {
          method: 'POST',
          pathExpr: '/jobs/claim',
          bodyExpr: "({ limit: 1, channels: ['whatsapp'], origin: 'dispatch' })",
        },
        [220, 0],
      ),
      execute('Claim WhatsApp (S1)', 'S1', [440, 0]),
      N('Claimed job', 'n8n-nodes-base.splitOut', 1, [660, 0], {
        fieldToSplitOut: 'data.items',
        options: {},
      }),
      execute('Send WhatsApp (S5)', 'S5', [880, 0]),
    ],
    [heartbeat('whatsapp-dispatcher', [220, -200]), execute('Heartbeat (S1)', 'S1', [440, -200])],
    [
      ['Schedule', 'Heartbeat request'],
      ['Heartbeat request', 'Heartbeat (S1)'],
    ],
  );
}

function w7() {
  const probe = (name, url, credKey, credType, pos) =>
    N(
      name,
      'n8n-nodes-base.httpRequest',
      4.2,
      pos,
      {
        method: 'GET',
        url,
        authentication:
          credType === 'sendInBlueApi' ? 'predefinedCredentialType' : 'genericCredentialType',
        ...(credType === 'sendInBlueApi'
          ? { nodeCredentialType: 'sendInBlueApi' }
          : { genericAuthType: 'httpHeaderAuth' }),
        options: {
          redirect: { redirect: { followRedirects: false } },
          response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
          timeout: 8000,
        },
      },
      { credentials: cred(credKey), onError: 'continueErrorOutput' },
    );
  const snapshot = code(
    'Health snapshots',
    function () {
      // A probe that fails outright (timeout, connection refused) emits on its ERROR output;
      // read either output, so one unreachable provider is reported instead of failing the run.
      const probeJson = (name) => {
        for (const branch of [0, 1]) {
          try {
            const item = $(name).first(branch);
            if (item && item.json) return item.json;
          } catch {
            // no item on this output
          }
        }
        return {};
      };
      const s = $('Settings').first().json;
      const target = $('WAHA target').first().json;
      const brevo = probeJson('Brevo account');
      // Not executed when the WAHA endpoint is outside what the mode allows.
      const waha = target.ok ? probeJson('WAHA session') : null;
      // E-mail health follows the e-mail mode (Phase 4); WhatsApp follows whatsapp_provider_mode.
      const b = brevoHealth({
        status: Number(brevo.statusCode || 0),
        body: brevo.body,
        mode: String(s.email_provider_mode || s.provider_mode || 'simulated'),
      });
      const wStatus = waha ? Number(waha.statusCode || 0) : 0;
      const session = waha ? wahaSessionState({ status: wStatus, body: waha.body }) : null;
      const now = new Date().toISOString();
      const items = [
        {
          kind: 'provider',
          name: 'brevo',
          channel: 'email',
          state: b.state,
          detail: b.detail,
          checkedAt: now,
          ...(b.quota && { quota: b.quota }),
        },
        {
          kind: 'provider',
          name: 'waha',
          channel: 'whatsapp',
          state: !target.ok ? 'unknown' : wahaHealth(session),
          detail: !target.ok
            ? `not checked: ${String(target.reason).slice(0, 120)}`
            : `session ${session} (${target.mode})`,
          checkedAt: now,
        },
        { kind: 'workflow', name: 'provider-health', state: 'healthy', checkedAt: now },
      ];
      return items.map((b) => ({
        json: {
          method: 'POST',
          path: '/health',
          scope: 'core',
          body: { ...b, executionId: String($execution.id) },
        },
      }));
    },
    [880, 0],
    { each: false },
  );
  snapshot.parameters.jsCode = `${[brevoHealth, wahaSessionState, wahaHealth].map((f) => f.toString()).join('\n')}\n${snapshot.parameters.jsCode}`;
  const wahaTarget = code(
    'WAHA target',
    withAdapter([wahaGuard], function () {
      // The WAHA API key is only ever sent to an endpoint the WhatsApp mode allows.
      const g = wahaGuard($('Settings').first().json);
      return [
        {
          json: g.ok
            ? {
                ok: true,
                mode: g.mode,
                url: `${g.base}/api/sessions/${encodeURIComponent(g.session)}`,
              }
            : { ok: false, reason: g.reason },
        },
      ];
    }),
    [660, 150],
    { each: false },
  );
  return scheduled(
    'W7',
    'RentFlow W7 · provider-health and heartbeats',
    'provider-health',
    ['minutes', 2],
    [
      settingsRow([220, 0]),
      probe(
        'Brevo account',
        "={{ $json.brevo_base_url + '/v3/account' }}",
        'brevoApi',
        'sendInBlueApi',
        [440, 0],
      ),
      wahaTarget,
      ifNode(
        'WAHA allowed?',
        [condition('={{ $json.ok }}', 'true', undefined, 'boolean')],
        [770, 0],
      ),
      probe('WAHA session', '={{ $json.url }}', 'wahaApi', 'httpHeaderAuth', [880, -150]),
      snapshot,
      execute('Report health (S1)', 'S1', [1100, 0]),
      set(
        'Reported',
        { ok: ['boolean', '={{ $json.ok }}'], code: ['string', '={{ $json.code }}'] },
        [1320, 0],
        { keep: false },
      ),
    ],
    [],
    [
      ['Brevo account', 'WAHA target', 1],
      ['WAHA allowed?', 'Health snapshots', 1],
      ['WAHA session', 'Health snapshots', 1],
    ],
  );
}

// ==== W8 brevo receipts ======================================================================
function w8() {
  const normaliseSource = function () {
    // Brevo transactional webhook → RentFlow receipts (brevo.mjs `brevoReceipts`): message id,
    // mapped status, event name, event key and time only — no address, subject, IP or reason.
    const out = [];
    for (const item of $input.all()) {
      for (const body of brevoReceipts(item.json.body)) {
        out.push({ json: { method: 'POST', path: '/receipts', scope: 'receipts', body } });
      }
    }
    return out;
  };
  const normalise = code(
    'Normalise Brevo events',
    withAdapter([brevoMessageId, brevoReceipts], normaliseSource),
    [220, 0],
    { each: false },
  );
  return workflow(
    'W8',
    'RentFlow W8 · brevo-receipts (webhook)',
    [
      webhook('Brevo event', 'brevo-events', 'brevoWebhook', [0, 0]),
      normalise,
      execute('Record receipt (S1, receipts scope)', 'S1', [440, 0]),
    ],
    connect([
      ['Brevo event', 'Normalise Brevo events'],
      ['Normalise Brevo events', 'Record receipt (S1, receipts scope)'],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

// ==== W9 waha receipts and session status =====================================================
function w9() {
  const normaliseSource = function () {
    // WAHA webhook → RentFlow calls (waha.mjs `wahaEvents`): message.ack of our own messages →
    // receipts (SERVER → sent, DEVICE → delivered, READ/PLAYED → read, ERROR → failed);
    // session.status → provider health. Events for another session are ignored. Only ids,
    // statuses and times leave this node — never a phone number or message text.
    const session = $('Settings').first().json.waha_session || null;
    const out = [];
    for (const item of $('WAHA event').all()) {
      for (const json of wahaEvents(item.json.body, {
        executionId: $execution.id,
        expectedSession: session,
      })) {
        out.push({ json });
      }
    }
    return out;
  };
  const normalise = code(
    'Normalise WAHA events',
    withAdapter([wahaMessageId, wahaAckStatus, wahaHealth, wahaEvents], normaliseSource),
    [440, 0],
    { each: false },
  );
  return workflow(
    'W9',
    'RentFlow W9 · waha-receipts and session status (webhook)',
    [
      webhook('WAHA event', 'waha-events', 'wahaWebhook', [0, 0]),
      { ...settingsRow([220, 0]), executeOnce: true },
      normalise,
      execute('Record (S1)', 'S1', [660, 0]),
    ],
    connect([
      ['WAHA event', 'Settings'],
      ['Settings', 'Normalise WAHA events'],
      ['Normalise WAHA events', 'Record (S1)'],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

// ==== W12 error handler ======================================================================
function w12() {
  const build = code(
    'Build error report',
    function () {
      const e = $json.execution || {};
      const wf = $json.workflow || {};
      const slug =
        String(wf.name || 'unknown')
          .toLowerCase()
          .replace(/^rentflow\s*/, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 60) || 'unknown';
      const message = String((e.error && e.error.message) || 'Workflow failed').slice(0, 1500);
      return {
        method: 'POST',
        path: '/workflow-errors',
        scope: 'core',
        body: {
          workflow: slug.length >= 2 ? slug : 'unknown',
          ...(e.id && { executionId: String(e.id) }),
          ...(e.lastNodeExecuted && { node: String(e.lastNodeExecuted).slice(0, 100) }),
          severity: 'error',
          message,
          occurredAt: new Date().toISOString(),
        },
      };
    },
    [220, 0],
  );
  return workflow(
    'W12',
    'RentFlow W12 · error-handler',
    [
      N('Workflow failed', 'n8n-nodes-base.errorTrigger', 1, [0, 0], {}),
      build,
      execute('Report error (S1)', 'S1', [440, 0]),
    ],
    connect([
      ['Workflow failed', 'Build error report'],
      ['Build error report', 'Report error (S1)'],
    ]),
    { error: false },
  );
}

// ==== T1 auth probe (test profile only): signing negative tests through real n8n nodes ========
function t1() {
  // Each probe signs with the native Crypto node and sends with the HTTP Request node, exactly
  // like S1, but with a deliberately wrong path / credential / replay to prove RentFlow's checks.
  const prep = (name, label, method, signPath, sendPath, pos) =>
    set(
      name,
      {
        label: ['string', label],
        method: ['string', method],
        signedPath: ['string', `={{ $('Settings').first().json.rentflow_prefix + '${signPath}' }}`],
        url: [
          'string',
          `={{ $('Settings').first().json.rentflow_origin + $('Settings').first().json.rentflow_prefix + '${sendPath}' }}`,
        ],
        bodyText: ['string', method === 'GET' ? '' : '{}'],
        hasBody: ['boolean', method === 'GET' ? 'false' : 'true'],
      },
      pos,
      { keep: false },
    );
  const nonce = (name, pos) =>
    N(name, 'n8n-nodes-base.crypto', 2, pos, {
      action: 'generate',
      dataPropertyName: 'nonce',
      encodingType: 'hex',
      stringLength: 32,
    });
  const canon = (name, pos) =>
    set(
      name,
      {
        timestamp: ['string', '={{ String($now.toMillis()) }}'],
        canonical: [
          'string',
          "={{ ['v2', String($now.toMillis()), $json.nonce, $json.method, $json.signedPath, $json.bodyText].join('\\n') }}",
        ],
      },
      pos,
    );
  const ts = (name, pos) =>
    set(name, { timestamp: ['string', "={{ $json.canonical.split('\\n')[1] }}"] }, pos);
  const sign = (name, key, pos) =>
    N(
      name,
      'n8n-nodes-base.crypto',
      2,
      pos,
      {
        action: 'hmac',
        type: 'SHA256',
        value: '={{ $json.canonical }}',
        dataPropertyName: 'signature',
        encoding: 'hex',
      },
      { credentials: cred(key) },
    );
  const send = (name, key, pos, src = '$json') =>
    N(
      name,
      'n8n-nodes-base.httpRequest',
      4.2,
      pos,
      {
        method: `={{ ${src}.method }}`,
        url: `={{ ${src}.url }}`,
        authentication: 'genericCredentialType',
        genericAuthType: 'httpBearerAuth',
        sendHeaders: true,
        headerParameters: {
          parameters: [
            { name: 'X-RentFlow-Timestamp', value: `={{ ${src}.timestamp }}` },
            { name: 'X-RentFlow-Signature-Version', value: '2' },
            { name: 'X-RentFlow-Nonce', value: `={{ ${src}.nonce }}` },
            { name: 'X-RentFlow-Signature', value: `={{ ${src}.signature }}` },
          ],
        },
        sendBody: true,
        contentType: 'raw',
        rawContentType: `={{ ${src}.hasBody ? 'application/json' : 'text/plain' }}`,
        body: `={{ ${src}.bodyText }}`,
        options: {
          response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } },
          timeout: 10000,
        },
      },
      { credentials: cred(key) },
    );
  const lane = (
    prefix,
    label,
    method,
    signPath,
    sendPath,
    hmacKey,
    bearerKey,
    y,
    { replay = false } = {},
  ) => {
    const nodes = [
      prep(`${prefix} prepare`, label, method, signPath, sendPath, [440, y]),
      nonce(`${prefix} nonce`, [660, y]),
      canon(`${prefix} canonical`, [880, y]),
      ts(`${prefix} timestamp`, [1100, y]),
      sign(`${prefix} sign`, hmacKey, [1320, y]),
      send(`${prefix} send`, bearerKey, [1540, y]),
    ];
    const pairs = [
      ['Settings', `${prefix} prepare`],
      [`${prefix} prepare`, `${prefix} nonce`],
      [`${prefix} nonce`, `${prefix} canonical`],
      [`${prefix} canonical`, `${prefix} timestamp`],
      [`${prefix} timestamp`, `${prefix} sign`],
      [`${prefix} sign`, `${prefix} send`],
    ];
    if (replay) {
      // Sends the identical signed request a second time (same nonce, timestamp, signature).
      nodes.push(send(`${prefix} replay`, bearerKey, [1760, y], `$('${prefix} sign').item.json`));
      pairs.push([`${prefix} send`, `${prefix} replay`]);
    }
    return { nodes, pairs };
  };
  const lanes = [
    lane('A', 'valid core request', 'GET', '/config', '/config', 'coreHmac', 'coreBearer', 0, {
      replay: true,
    }),
    lane(
      'B',
      'receipts credential on an ops endpoint',
      'GET',
      '/config',
      '/config',
      'receiptsHmac',
      'receiptsBearer',
      200,
    ),
    lane('C', 'unknown token', 'GET', '/config', '/config', 'wrongHmac', 'wrongBearer', 400),
    lane(
      'D',
      'signature for another path',
      'POST',
      '/health',
      '/jobs/claim',
      'coreHmac',
      'coreBearer',
      600,
    ),
  ];
  const summary = code(
    'Summary',
    function () {
      const pick = (name) => {
        const r = $(name).first().json;
        return {
          status: r.statusCode,
          code: r.body && r.body.error ? r.body.error.code : null,
          ok: r.statusCode >= 200 && r.statusCode < 300,
        };
      };
      return [
        {
          json: {
            valid: pick('A send'),
            replay: pick('A replay'),
            receiptsScope: pick('B send'),
            unknownToken: pick('C send'),
            wrongPath: pick('D send'),
          },
        },
      ];
    },
    [2000, 300],
    { each: false },
  );
  const merge = N('Wait for all lanes', 'n8n-nodes-base.merge', 3, [1980, 300], {
    numberInputs: 4,
  });
  const nodes = [
    webhook('TEST trigger (harness only)', 'rf-test/auth-probe', 'testTrigger', [0, 300], {
      respond: 'lastNode',
    }),
    settingsRow([220, 300]),
    ...lanes.flatMap((l) => l.nodes),
    merge,
    summary,
  ];
  const pairs = [['TEST trigger (harness only)', 'Settings'], ...lanes.flatMap((l) => l.pairs)];
  const conns = connect(pairs);
  const ends = ['A replay', 'B send', 'C send', 'D send'];
  ends.forEach((end, index) => {
    conns[end] = { main: [[{ node: 'Wait for all lanes', type: 'main', index }]] };
  });
  conns['Wait for all lanes'] = { main: [[{ node: 'Summary', type: 'main', index: 0 }]] };
  summary.position = [2200, 300];
  return workflow('T1', 'TEST ONLY · T1 auth-probe (signing negative tests)', nodes, conns, {
    error: false,
  });
}

// ---- T2 (test profile only): edits one routing rule through the native Data Table node ----------
function t2() {
  return workflow(
    'T2',
    'TEST ONLY · T2 routing-rule toggle (harness)',
    [
      webhook('TEST trigger (harness only)', 'rf-test/rule-toggle', 'testTrigger', [0, 0], {
        respond: 'lastNode',
      }),
      dataTable(
        'Update rule',
        'rf_routing_rules',
        'update',
        {
          matchType: 'allConditions',
          filters: {
            conditions: [
              { keyName: 'event_type', condition: 'eq', keyValue: '={{ $json.body.eventType }}' },
            ],
          },
          columns: {
            mappingMode: 'defineBelow',
            value: { enabled: '={{ $json.body.enabled }}', template: '={{ $json.body.template }}' },
            matchingColumns: [],
            schema: [],
          },
          options: {},
        },
        [220, 0],
        { alwaysOutputData: true },
      ),
    ],
    connect([['TEST trigger (harness only)', 'Update rule']]),
    { error: false },
  );
}

// ---- T3 (test profile only): proves Code nodes cannot read the environment ----------------------
function t3() {
  return workflow(
    'T3',
    'TEST ONLY · T3 environment-access probe',
    [
      webhook('TEST trigger (harness only)', 'rf-test/env-probe', 'testTrigger', [0, 0], {
        respond: 'lastNode',
      }),
      code(
        'Try to read the environment',
        `let viaEnv; let viaProcess;
try { viaEnv = { value: String($env.N8N_ENCRYPTION_KEY ?? $env.PATH ?? 'undefined').slice(0, 4) }; } catch (e) { viaEnv = { blocked: true, message: String(e.message).slice(0, 160) }; }
try { viaProcess = { value: String(process.env.PATH).slice(0, 4) }; } catch (e) { viaProcess = { blocked: true, message: String(e.message).slice(0, 160) }; }
return [{ json: { viaEnv, viaProcess } }];`,
        [220, 0],
        { each: false },
      ),
    ],
    connect([['TEST trigger (harness only)', 'Try to read the environment']]),
    { error: false },
  );
}

// ---- T4 (test profile only): sets one rf_settings value (e.g. the artificial send delay) -------
function t4() {
  return workflow(
    'T4',
    'TEST ONLY · T4 setting set (harness)',
    [
      webhook('TEST trigger (harness only)', 'rf-test/setting-set', 'testTrigger', [0, 0], {
        respond: 'lastNode',
      }),
      dataTable(
        'Update setting',
        'rf_settings',
        'update',
        {
          matchType: 'allConditions',
          filters: { conditions: [{ keyName: 'profile', condition: 'eq', keyValue: 'default' }] },
          columns: {
            mappingMode: 'defineBelow',
            value: { test_send_delay_ms: '={{ String($json.body.test_send_delay_ms ?? "0") }}' },
            matchingColumns: [],
            schema: [],
          },
          options: {},
        },
        [220, 0],
        { alwaysOutputData: true },
      ),
    ],
    connect([['TEST trigger (harness only)', 'Update setting']]),
    { error: false },
  );
}

// ---- write ------------------------------------------------------------------------------------

// ==== W13 security-delivery ==================================================================
/**
 * Milestone A: delivers account-security messages (e-mail verification, password reset, phone
 * codes). RentFlow wakes it with a data-less signed push (same JWT credential as W1) and a
 * one-minute schedule catches anything a lost push missed. It claims ONLY `origin: 'security'`
 * jobs and sends them through the no-execution-data copies S4X/S5X, so a one-time link or code
 * is never stored in n8n. RentFlow re-checks expiry/supersession at the checkpoint.
 */
function w13() {
  const trigger = testTrigger('security-delivery', [0, 400]);
  const checkWake = code(
    'Check wake-up',
    function () {
      // The wake-up carries no data; it can only make n8n look for work earlier. Still, accept
      // only a fresh RentFlow-signed security wake-up (the signature was verified natively).
      const p = $json.jwtPayload || {};
      const b = $json.body || {};
      const now = Math.floor(Date.now() / 1000);
      const lifetime = Number(p.exp) - Number(p.iat);
      const ok =
        p.iss === 'rentflow' &&
        p.aud === 'rentflow-n8n-event-intake' &&
        p.etype === 'security.wake' &&
        lifetime > 0 &&
        lifetime <= 60 &&
        Number(p.exp) > now &&
        Object.keys(b).join(',') === 'wake' &&
        b.wake === true;
      return { wake: ok };
    },
    [220, 200],
  );
  const nodes = [
    schedule('Schedule', 'minutes', 1, [0, 0]),
    webhook('RentFlow wake-up (signed, no data)', 'rentflow-security', 'eventWebhook', [0, 200], {
      code: 202,
      auth: 'jwtAuth',
    }),
    ...(trigger ? [trigger] : []),
    checkWake,
    ifNode(
      'Valid wake-up?',
      [condition('={{ $json.wake === true }}', 'true', undefined, 'boolean')],
      [440, 200],
    ),
    heartbeat('security-delivery', [220, -200]),
    execute('Heartbeat (S1)', 'S1', [440, -200]),
    apiRequest(
      'Claim security request',
      {
        method: 'POST',
        pathExpr: '/jobs/claim',
        bodyExpr: "({ limit: 5, origin: 'security' })",
      },
      [660, 0],
    ),
    execute('Claim security (S1X)', 'S1X', [880, 0], { each: false }),
    N('Each security job', 'n8n-nodes-base.splitOut', 1, [1100, 0], {
      fieldToSplitOut: 'data.items',
      options: {},
    }),
    switchNode(
      'Channel',
      [
        ['email', [condition('={{ $json.channel }}', 'equals', 'email')]],
        ['whatsapp', [condition('={{ $json.channel }}', 'equals', 'whatsapp')]],
      ],
      [1320, 0],
    ),
    execute('Send email (S4X)', 'S4X', [1540, -100]),
    execute('Send WhatsApp (S5X)', 'S5X', [1540, 100]),
  ];
  return workflow(
    'W13',
    'RentFlow W13 · security-delivery (verification links and codes)',
    nodes,
    connect([
      ['Schedule', 'Heartbeat request'],
      ['Schedule', 'Claim security request'],
      ['RentFlow wake-up (signed, no data)', 'Check wake-up'],
      ['Check wake-up', 'Valid wake-up?'],
      ['Valid wake-up?', 'Claim security request', 0],
      ...(trigger ? [['TEST trigger (harness only)', 'Claim security request']] : []),
      ['Claim security request', 'Claim security (S1X)'],
      ['Claim security (S1X)', 'Each security job'],
      ['Each security job', 'Channel'],
      ['Channel', 'Send email (S4X)', 0],
      ['Channel', 'Send WhatsApp (S5X)', 1],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

// ==== Batch E: Flo on WhatsApp ================================================================
// F1 receives WAHA `message` webhooks and hands the RAW body (base64) and WAHA's own
// X-Webhook-Hmac to RentFlow, which verifies the HMAC, normalises, deduplicates, orders and
// stores the message. Then F1 asks RentFlow to process it (shared AI engine). F2 recovers
// messages whose processing stopped. Batch F: F1 then delivers the new replies AT ONCE (claim by
// id), and F3 is the recovery sweep; both use the SAME pipeline as every other WhatsApp message
// (claim → S3X render → S5X checkpoint under the conversational policy + shared transport gate →
// result), using the no-execution-data copies because replies and messages carry text.
// n8n never decides identity, authorization, consent or content.
function f1() {
  const handover = code(
    'Hand over (raw body)',
    async function () {
      // Only WAHA `message` events from someone else are forwarded; everything else stops here
      // (RentFlow re-checks everything — this only avoids needless calls). No text is logged.
      const out = [];
      const items = $input.all();
      for (let i = 0; i < items.length; i += 1) {
        const json = items[i].json || {};
        const headers = json.headers || {};
        let raw;
        try {
          raw = await this.helpers.getBinaryDataBuffer(i, 'data');
        } catch {
          continue;
        }
        if (!raw || raw.length === 0 || raw.length > 64000) continue;
        let event;
        try {
          event = JSON.parse(raw.toString('utf8'));
        } catch {
          continue;
        }
        const p = (event && event.payload) || {};
        if (!event || event.event !== 'message' || p.fromMe === true) continue;
        const hmac = String(headers['x-webhook-hmac'] || '').toLowerCase();
        const algorithm = String(headers['x-webhook-hmac-algorithm'] || 'sha512').toLowerCase();
        out.push({
          json: {
            event: raw.toString('base64'),
            ...(/^[a-f0-9]{128}$/.test(hmac) && { hmac }),
            hmacAlgorithm: algorithm === 'sha512' ? 'sha512' : 'unsupported',
          },
        });
      }
      return out;
    },
    [220, 0],
    { each: false },
  );
  const accepted = code(
    'Accepted?',
    function () {
      // Only a newly accepted message is processed here; duplicates and ignored events stop.
      const res = $json;
      const data = res.ok ? res.data || {} : {};
      return data.accepted === true && /^[a-f0-9]{24}$/.test(String(data.inboundId))
        ? { process: true, inboundId: data.inboundId }
        : { process: false, code: res.ok ? data.reason || 'NOT_ACCEPTED' : res.code };
    },
    [880, 0],
  );
  return workflow(
    'F1',
    'RentFlow F1 · flo-whatsapp-inbound (WAHA message webhook)',
    [
      N(
        'WAHA message',
        'n8n-nodes-base.webhook',
        2,
        [0, 0],
        {
          httpMethod: 'POST',
          path: 'waha-messages',
          authentication: 'headerAuth',
          responseMode: 'onReceived',
          options: {
            // Batch F fix: n8n HIDES (and so drops) `rawBody` whenever `noResponseBody` is set,
            // which made F1 discard every message. A fixed, content-free answer instead.
            responseData: 'ok',
            responseCode: { values: { responseCode: 200 } },
            // The raw bytes are needed: WAHA's HMAC covers the exact body it sent.
            rawBody: true,
          },
        },
        {
          webhookId: id('w').replace(/^w/, 'c'),
          credentials: cred('wahaInboundWebhook'),
        },
      ),
      handover,
      apiRequest(
        'Inbound request',
        {
          method: 'POST',
          pathExpr: '/whatsapp/inbound',
          bodyExpr:
            "({ event: $json.event, hmacAlgorithm: 'sha512', ...($json.hmac ? { hmac: $json.hmac } : {}) })",
          scope: 'conversation',
        },
        [440, 0],
      ),
      execute('Hand over (S1X)', 'S1X', [660, 0]),
      accepted,
      ifNode(
        'Process now?',
        [condition('={{ $json.process }}', 'true', undefined, 'boolean')],
        [1100, 0],
      ),
      apiRequest(
        'Process request',
        {
          method: 'POST',
          pathExpr: '={{ `/whatsapp/inbound/${$json.inboundId}/process` }}',
          bodyExpr: '({})',
          scope: 'conversation',
        },
        [1320, 0],
      ),
      execute('Process (S1X)', 'S1X', [1540, 0]),
      // Batch F: event-driven delivery. The replies RentFlow just queued are claimed by id and
      // sent at once through the single sender (S5X → checkpoint → WAHA); no schedule waits.
      // F3 remains as the recovery sweep for anything not delivered here.
      code(
        'Replies to deliver',
        function () {
          const out = [];
          for (const item of $input.all()) {
            const res = item.json || {};
            const ids =
              res.ok && res.data && Array.isArray(res.data.replyJobIds) ? res.data.replyJobIds : [];
            for (const id of ids.slice(0, 5)) {
              if (/^[a-f0-9]{24}$/.test(String(id))) out.push({ json: { jobId: String(id) } });
            }
          }
          return out;
        },
        [1760, 0],
        { each: false },
      ),
      apiRequest(
        'Claim reply request',
        {
          method: 'POST',
          pathExpr: '/jobs/claim',
          bodyExpr:
            "({ limit: 1, channels: ['whatsapp'], origin: 'conversation', jobId: $json.jobId })",
        },
        [1980, 0],
      ),
      execute('Claim reply (S1X)', 'S1X', [2200, 0]),
      N('Claimed reply', 'n8n-nodes-base.splitOut', 1, [2420, 0], {
        fieldToSplitOut: 'data.items',
        options: {},
      }),
      execute('Send reply (S5X)', 'S5X', [2640, 0]),
    ],
    connect([
      ['WAHA message', 'Hand over (raw body)'],
      ['Hand over (raw body)', 'Inbound request'],
      ['Inbound request', 'Hand over (S1X)'],
      ['Hand over (S1X)', 'Accepted?'],
      ['Accepted?', 'Process now?'],
      ['Process now?', 'Process request', 0],
      ['Process request', 'Process (S1X)'],
      ['Process (S1X)', 'Replies to deliver'],
      ['Replies to deliver', 'Claim reply request'],
      ['Claim reply request', 'Claim reply (S1X)'],
      ['Claim reply (S1X)', 'Claimed reply'],
      ['Claimed reply', 'Send reply (S5X)'],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

function f2() {
  const trigger = testTrigger('flo-whatsapp-sweep', [0, 200]);
  const nodes = [
    schedule('Schedule', 'minutes', 2, [0, 0]),
    ...(trigger ? [trigger] : []),
    apiRequest(
      'Sweep request',
      {
        method: 'POST',
        pathExpr: '/whatsapp/process-pending',
        bodyExpr: '({ limit: 10 })',
        scope: 'conversation',
      },
      [220, 0],
    ),
    execute('Sweep (S1X)', 'S1X', [440, 0]),
    set(
      'Outcome',
      { ok: ['boolean', '={{ $json.ok }}'], code: ['string', '={{ $json.code }}'] },
      [660, 0],
      { keep: false },
    ),
    heartbeat('flo-whatsapp-sweep', [880, 0]),
    execute('Heartbeat (S1)', 'S1', [1100, 0]),
  ];
  return workflow(
    'F2',
    'RentFlow F2 · flo-whatsapp-sweep (recover stopped processing)',
    nodes,
    connect([
      ['Schedule', 'Sweep request'],
      ...(trigger ? [['TEST trigger (harness only)', 'Sweep request']] : []),
      ['Sweep request', 'Sweep (S1X)'],
      ['Sweep (S1X)', 'Outcome'],
      ['Outcome', 'Heartbeat request'],
      ['Heartbeat request', 'Heartbeat (S1)'],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

function f3() {
  const trigger = testTrigger('flo-whatsapp-replies', [0, 200]);
  const nodes = [
    schedule('Schedule', 'minutes', 1, [0, 0]),
    ...(trigger ? [trigger] : []),
    heartbeat('flo-whatsapp-replies', [220, -200]),
    execute('Heartbeat (S1)', 'S1', [440, -200]),
    apiRequest(
      'Claim reply request',
      {
        method: 'POST',
        pathExpr: '/jobs/claim',
        // Batch F: recovery of replies F1 did not deliver (paced, interrupted, held). Replies
        // are not limited by the proactive 30 s slot; the shared transport gate spaces them.
        bodyExpr: "({ limit: 5, channels: ['whatsapp'], origin: 'conversation' })",
      },
      [220, 0],
    ),
    execute('Claim reply (S1X)', 'S1X', [440, 0]),
    N('Claimed reply', 'n8n-nodes-base.splitOut', 1, [660, 0], {
      fieldToSplitOut: 'data.items',
      options: {},
    }),
    execute('Send reply (S5X)', 'S5X', [880, 0]),
  ];
  return workflow(
    'F3',
    'RentFlow F3 · flo-whatsapp-replies (recovery sweep)',
    nodes,
    connect([
      ['Schedule', 'Heartbeat request'],
      ['Schedule', 'Claim reply request'],
      ...(trigger ? [['TEST trigger (harness only)', 'Claim reply request']] : []),
      ['Heartbeat request', 'Heartbeat (S1)'],
      ['Claim reply request', 'Claim reply (S1X)'],
      ['Claim reply (S1X)', 'Claimed reply'],
      ['Claimed reply', 'Send reply (S5X)'],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

// ==== 05 NayaPay payment intake (prepaid Phase 4) ===============================================
// Every minute: list the labelled NayaPay mail not yet handled → fetch each message → forward
// allowlisted headers + its body to RentFlow (payments credential, S1X: no execution data) →
// label it handled. A failed run labels nothing, so the next run retries; RentFlow is idempotent
// per Gmail message and per NayaPay transaction. RentFlow authenticates and parses the email;
// n8n never decides whether money arrived, and nothing here matches or confirms a booking.
function p05() {
  const gmailHttp = (name, pos, parameters) =>
    N(
      name,
      'n8n-nodes-base.httpRequest',
      4.2,
      pos,
      {
        authentication: 'predefinedCredentialType',
        nodeCredentialType: 'gmailOAuth2',
        ...parameters,
        options: { redirect: { redirect: { followRedirects: false } }, timeout: 20000 },
      },
      { credentials: cred('gmailPayments') },
    );
  return workflow(
    'P05',
    'RentFlow 05 · nayapay-payment-intake (Gmail → RentFlow)',
    [
      schedule('Every minute', 'minutes', 1, [0, 0]),
      testTrigger('nayapay-intake', [0, 200]),
      settingsRow([220, 0]),
      code(
        'Gmail guard',
        withAdapter([gmailGuard], function () {
          // Refuses a query that is not confined to the dedicated label, or a non-Google host.
          const g = gmailGuard($json);
          if (!g.ok) throw new Error(`05: ${g.reason}`);
          return { base: g.base, query: g.query };
        }),
        [440, 0],
      ),
      gmailHttp('List NayaPay emails', [660, 0], {
        method: 'GET',
        url: '={{ $json.base }}/gmail/v1/users/me/messages',
        sendQuery: true,
        queryParameters: {
          parameters: [
            { name: 'q', value: '={{ $json.query }}' },
            { name: 'maxResults', value: '10' },
          ],
        },
      }),
      code(
        'Message ids',
        withAdapter([gmailMessageIds], function () {
          const base = $('Gmail guard').first().json.base;
          return gmailMessageIds($input.first().json, 10).map((id) => ({ json: { id, base } }));
        }),
        [880, 0],
        { each: false },
      ),
      gmailHttp('Get email', [1100, 0], {
        method: 'GET',
        url: '={{ $json.base }}/gmail/v1/users/me/messages/{{ $json.id }}',
        sendQuery: true,
        queryParameters: { parameters: [{ name: 'format', value: 'full' }] },
      }),
      code(
        'Payment email',
        withAdapter([paymentEmailPayload], function () {
          return paymentEmailPayload($json, {});
        }),
        [1320, 0],
      ),
      apiRequest(
        'Intake request',
        {
          method: 'POST',
          pathExpr: '/payments/nayapay/emails',
          bodyExpr: '$json',
          scope: 'payments',
        },
        [1540, 0],
      ),
      execute('Hand over (S1X)', 'S1X', [1760, 0]),
      code(
        'After intake',
        withAdapter([gmailAfterIntake], function () {
          const settings = $('Settings').first().json;
          const next = gmailAfterIntake($json, settings);
          return {
            ...next,
            id: $('Payment email').item.json.gmailMessageId,
            base: $('Gmail guard').first().json.base,
            outcome: $json.ok && $json.data ? $json.data.outcome : $json.code,
          };
        }),
        [1980, 0],
      ),
      ifNode(
        'Label it?',
        [condition('={{ $json.modify }}', 'true', undefined, 'boolean')],
        [2200, 0],
      ),
      gmailHttp('Label email', [2420, 0], {
        method: 'POST',
        url: '={{ $json.base }}/gmail/v1/users/me/messages/{{ $json.id }}/modify',
        sendBody: true,
        specifyBody: 'json',
        jsonBody: '={{ JSON.stringify({ addLabelIds: $json.addLabelIds }) }}',
      }),
    ].filter(Boolean),
    connect([
      ['Every minute', 'Settings'],
      ...(PROFILE === 'test' ? [['TEST trigger (harness only)', 'Settings']] : []),
      ['Settings', 'Gmail guard'],
      ['Gmail guard', 'List NayaPay emails'],
      ['List NayaPay emails', 'Message ids'],
      ['Message ids', 'Get email'],
      ['Get email', 'Payment email'],
      ['Payment email', 'Intake request'],
      ['Intake request', 'Hand over (S1X)'],
      ['Hand over (S1X)', 'After intake'],
      ['After intake', 'Label it?'],
      ['Label it?', 'Label email', 0],
    ]),
    { extra: WEBHOOK_ENTRY },
  );
}

const all = [
  s1(),
  s2(),
  s3(),
  s4(),
  s5(),
  s6(),
  w0(),
  w1(),
  w2(),
  scheduled(
    'W3',
    'RentFlow W3 · reminder-scheduler',
    'reminder-scheduler',
    ['minutes', 5],
    [
      apiRequest(
        'Reminders request',
        { method: 'POST', pathExpr: '/reminders/run', bodyExpr: '({})' },
        [220, 0],
      ),
      execute('Run reminders (S1)', 'S1', [440, 0]),
      set(
        'Outcome',
        {
          ok: ['boolean', '={{ $json.ok }}'],
          result: ['object', '={{ $json.data }}'],
          code: ['string', '={{ $json.code }}'],
        },
        [660, 0],
        { keep: false },
      ),
      heartbeat('reminder-scheduler', [880, 0]),
      execute('Heartbeat (S1)', 'S1', [1100, 0]),
    ],
  ),
  w4(),
  simpleOps(
    'W5',
    'RentFlow W5 · waitlist-evaluator',
    'waitlist-evaluator',
    ['minutes', 10],
    '/waitlist/evaluate',
  ),
  simpleOps(
    'W6',
    'RentFlow W6 · delivery-recovery',
    'delivery-recovery',
    ['minutes', 15],
    '/jobs/recover',
  ),
  w7(),
  w8(),
  w9(),
  w12(),
  w13(),
  securityCopy(s1),
  securityCopy(s3),
  securityCopy(s4),
  securityCopy(s5),
  f1(),
  f2(),
  f3(),
  p05(),
  ...(PROFILE === 'test' ? [t1(), t2(), t3(), t4()] : []),
];
const FILE = {
  S1: 's1-rentflow-api',
  S2: 's2-route-event',
  S3: 's3-render-message',
  S4: 's4-send-email-brevo',
  S5: 's5-send-whatsapp-waha',
  S6: 's6-report-result',
  W0: 'w0-config-sync',
  W1: 'w1-event-intake',
  W2: 'w2-event-sweep',
  W3: 'w3-reminder-scheduler',
  W4: 'w4-whatsapp-dispatcher',
  W5: 'w5-waitlist-evaluator',
  W6: 'w6-delivery-recovery',
  W7: 'w7-provider-health',
  W8: 'w8-brevo-receipts',
  W9: 'w9-waha-receipts',
  W12: 'w12-error-handler',
  W13: 'w13-security-delivery',
  S1X: 's1x-rentflow-api-security',
  S3X: 's3x-render-message-security',
  S4X: 's4x-send-email-security',
  S5X: 's5x-send-whatsapp-security',
  F1: 'f1-flo-whatsapp-inbound',
  F2: 'f2-flo-whatsapp-sweep',
  F3: 'f3-flo-whatsapp-replies',
  P05: '05-nayapay-payment-intake',
  T1: 't1-auth-probe',
  T2: 't2-rule-toggle',
  T3: 't3-env-probe',
  T4: 't4-setting-set',
};
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const wf of all) {
  const key = Object.entries(WF).find(([, v]) => v === wf.id)[0];
  const text = `${JSON.stringify(wf, null, 2)}\n`;
  // Guard: nothing in an export may read the environment or embed a credential value.
  // (T3 exists only in the test profile, to prove such access is blocked at runtime.)
  if (key !== 'T3' && /\$env|process\.env/.test(text))
    throw new Error(`${key} reads the environment`);
  writeFileSync(path.join(OUT, `${FILE[key]}.json`), text);
}
console.log(`Wrote ${all.length} workflows (${PROFILE}) to ${OUT}`);
