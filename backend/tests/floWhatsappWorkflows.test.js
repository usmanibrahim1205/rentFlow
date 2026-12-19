import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CRED, WF } from '../../integrations/n8n/phase2/ids.mjs';

/**
 * Batch E — the generated n8n exports for Flo on WhatsApp (F1 inbound, F2 sweep, F3 replies)
 * and the S1/S3 changes they rely on. Structure only, plus the real Code-node source run in
 * isolation with SIMULATED inputs. Nothing is imported into or activated in n8n.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../integrations/n8n/phase2');
const workflow = (file) =>
  JSON.parse(readFileSync(path.join(ROOT, 'workflows', `${file}.json`), 'utf8'));
const node = (wf, name) => wf.nodes.find((n) => n.name === name);
const NO_DATA = {
  saveDataErrorExecution: 'none',
  saveDataSuccessExecution: 'none',
  saveManualExecutions: false,
  saveExecutionProgress: false,
};

function runCode(wf, name, { json = {}, nodes = {}, input = [], helpers = {} }) {
  const n = node(wf, name);
  const $ = (key) => ({
    item: { json: nodes[key] },
    first: () => ({ json: nodes[key] }),
    all: () => (Array.isArray(nodes[key]) ? nodes[key] : [{ json: nodes[key] }]),
  });
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const fn = new AsyncFunction('$', '$json', '$input', '$execution', n.parameters.jsCode);
  return fn.call({ helpers }, $, json, { all: () => input }, { id: '42' });
}

const F1 = workflow('f1-flo-whatsapp-inbound');
const F2 = workflow('f2-flo-whatsapp-sweep');
const F3 = workflow('f3-flo-whatsapp-replies');

describe('Flo WhatsApp workflows (generated exports)', () => {
  it('are inactive, keep no execution data and report errors to W12', () => {
    for (const wf of [F1, F2, F3]) {
      expect(wf.active).toBe(false);
      expect(wf.settings).toMatchObject({ ...NO_DATA, errorWorkflow: WF.W12 });
      const text = JSON.stringify(wf);
      expect(text).not.toMatch(/\$env|process\.env/);
      // Only credential references (never values).
      for (const n of wf.nodes) {
        for (const ref of Object.values(n.credentials ?? {})) {
          expect(Object.keys(ref).sort()).toEqual(['id', 'name']);
        }
      }
    }
    expect([F1.id, F2.id, F3.id]).toEqual([WF.F1, WF.F2, WF.F3]);
  });

  it('F1 uses its own WAHA webhook token, the raw body, and the conversation scope via S1X', () => {
    const hook = node(F1, 'WAHA message');
    expect(hook.parameters).toMatchObject({
      path: 'waha-messages',
      authentication: 'headerAuth',
      responseMode: 'onReceived',
    });
    expect(hook.parameters.options.rawBody).toBe(true);
    // Batch F regression: n8n drops `rawBody` when `noResponseBody` is set (found by running F1
    // on the real n8n 2.49.6 runtime), so the two must never be combined.
    expect(hook.parameters.options.noResponseBody).toBeUndefined();
    expect(hook.credentials.httpHeaderAuth.id).toBe(CRED.wahaInboundWebhook.id);
    expect(CRED.wahaInboundWebhook.id).not.toBe(CRED.wahaWebhook.id);
    const calls = F1.nodes.filter((n) => n.type === 'n8n-nodes-base.executeWorkflow');
    // Batch F: hand-over, processing and the event-driven reply claim (all S1X), then S5X.
    expect(calls.map((n) => n.parameters.workflowId.value)).toEqual([
      WF.S1X,
      WF.S1X,
      WF.S1X,
      WF.S5X,
    ]);
    for (const name of ['Inbound request', 'Process request']) {
      const scope = node(F1, name).parameters.assignments.assignments.find(
        (a) => a.name === 'scope',
      );
      expect(scope.value).toBe('conversation');
    }
  });

  it('F1 forwards raw bytes and the WAHA HMAC, and drops own/other events before calling RentFlow', async () => {
    const event = {
      event: 'message',
      session: 'default',
      payload: { id: 'false_1@c.us_A', from: '923001234567@c.us', fromMe: false, body: 'Hi' },
    };
    const own = { ...event, payload: { ...event.payload, fromMe: true } };
    const ack = { event: 'message.ack', payload: {} };
    const bytes = [event, own, ack, null].map((e) => Buffer.from(JSON.stringify(e)));
    const hmac = 'a'.repeat(128);
    const out = await runCode(F1, 'Hand over (raw body)', {
      input: bytes.map(() => ({ json: { headers: { 'x-webhook-hmac': hmac } } })),
      helpers: { getBinaryDataBuffer: async (i) => bytes[i] },
    });
    expect(out).toHaveLength(1);
    expect(out[0].json).toEqual({
      event: bytes[0].toString('base64'),
      hmac,
      hmacAlgorithm: 'sha512',
    });
    expect(Buffer.from(out[0].json.event, 'base64').equals(bytes[0])).toBe(true);
    // A malformed header is not forwarded (RentFlow then refuses the unsigned message).
    const noSig = await runCode(F1, 'Hand over (raw body)', {
      input: [{ json: { headers: { 'x-webhook-hmac': 'nope' } } }],
      helpers: { getBinaryDataBuffer: async () => bytes[0] },
    });
    expect(noSig[0].json.hmac).toBeUndefined();
  });

  it('F1 processes only newly accepted messages (duplicates and ignored events stop)', async () => {
    const id = 'a'.repeat(24);
    expect(
      await runCode(F1, 'Accepted?', {
        json: { ok: true, data: { accepted: true, inboundId: id } },
      }),
    ).toEqual({
      process: true,
      inboundId: id,
    });
    for (const data of [
      { accepted: false, duplicate: true, inboundId: id },
      { accepted: false, ignored: true, reason: 'GROUP_MESSAGE' },
    ]) {
      expect((await runCode(F1, 'Accepted?', { json: { ok: true, data } })).process).toBe(false);
    }
    expect(
      (await runCode(F1, 'Accepted?', { json: { ok: false, code: 'WAHA_SIGNATURE_INVALID' } }))
        .process,
    ).toBe(false);
  });

  it('F1 delivers the new replies at once: claim by id (delivery credential via S1X) → S5X', async () => {
    const claim = node(F1, 'Claim reply request').parameters.assignments.assignments;
    expect(claim.find((a) => a.name === 'path').value).toBe('/jobs/claim');
    expect(claim.find((a) => a.name === 'body').value).toContain("origin: 'conversation'");
    expect(claim.find((a) => a.name === 'body').value).toContain('jobId: $json.jobId');
    // The claim is not made with the conversation-only credential.
    expect(claim.find((a) => a.name === 'scope')?.value).not.toBe('conversation');
    expect(node(F1, 'Send reply (S5X)').parameters.workflowId.value).toBe(WF.S5X);
    const ids = ['a'.repeat(24), 'not-an-id', 'b'.repeat(24)];
    const out = await runCode(F1, 'Replies to deliver', {
      input: [{ json: { ok: true, data: { replyJobIds: ids } } }, { json: { ok: false } }],
    });
    expect(out.map((o) => o.json.jobId)).toEqual(['a'.repeat(24), 'b'.repeat(24)]);
    const many = await runCode(F1, 'Replies to deliver', {
      input: [{ json: { ok: true, data: { replyJobIds: Array(9).fill('c'.repeat(24)) } } }],
    });
    expect(many).toHaveLength(5);
  });

  it('S5/S5X precheck: replies ignore quiet hours, notifications do not', async () => {
    for (const file of ['s5-send-whatsapp-waha', 's5x-send-whatsapp-security']) {
      const wf = workflow(file);
      const config = {
        ok: true,
        data: {
          config: {
            quietHours: { endsAt: new Date(Date.now() + 3600_000).toISOString() },
            channels: {
              whatsapp: {
                deliverable: false,
                blockedReason: 'QUIET_HOURS',
                conversation: { deliverable: true, blockedReason: null },
              },
            },
          },
        },
      };
      const job = { jobId: 'j', claimToken: 't', template: 'x', render: { templateVersion: '1' } };
      const reply = await runCode(wf, 'Channel precheck', {
        json: config,
        nodes: { Rendered: { ...job, conversation: true } },
      });
      expect(reply.action).toBe('continue');
      const notice = await runCode(wf, 'Channel precheck', {
        json: config,
        nodes: { Rendered: job },
      });
      expect(notice.action).toBe('defer');
      expect(notice.report.errorCode).toBe('QUIET_HOURS');
      // Paused: neither is sent.
      const paused = structuredClone(config);
      paused.data.config.channels.whatsapp.conversation = {
        deliverable: false,
        blockedReason: 'PAUSED',
      };
      const held = await runCode(wf, 'Channel precheck', {
        json: paused,
        nodes: { Rendered: { ...job, conversation: true } },
      });
      expect(held.action).toBe('defer');
      expect(held.report.errorCode).toBe('PAUSED');
    }
  });

  it('F2 sweeps with the conversation scope; F3 claims only conversation replies and sends through S5X', () => {
    const sweep = node(F2, 'Sweep request').parameters.assignments.assignments;
    expect(sweep.find((a) => a.name === 'path').value).toBe('/whatsapp/process-pending');
    expect(sweep.find((a) => a.name === 'scope').value).toBe('conversation');
    const claim = node(F3, 'Claim reply request').parameters.assignments.assignments;
    expect(claim.find((a) => a.name === 'body').value).toContain("origin: 'conversation'");
    // Batch F: F3 is the recovery sweep (a few per run; the transport gate spaces them).
    expect(claim.find((a) => a.name === 'body').value).toContain('limit: 5');
    expect(claim.find((a) => a.name === 'body').value).not.toContain('jobId');
    expect(node(F3, 'Send reply (S5X)').parameters.workflowId.value).toBe(WF.S5X);
    // The ordinary dispatcher never claims conversation replies.
    const w4 = JSON.stringify(workflow('w4-whatsapp-dispatcher'));
    expect(w4).toContain("origin: 'dispatch'");
  });
});

describe('S1 conversation scope and S3 pass-through', () => {
  for (const file of ['s1-rentflow-api', 's1x-rentflow-api-security']) {
    it(`${file}: the conversation credential may only call POST /whatsapp/*`, async () => {
      const wf = workflow(file);
      const settings = { rentflow_origin: 'http://127.0.0.1:4000' };
      const call = (input) =>
        runCode(wf, 'Prepare request', { json: settings, nodes: { Input: input } });
      for (const input of [
        { method: 'POST', path: '/jobs/claim', scope: 'conversation', body: {} },
        { method: 'GET', path: '/config', scope: 'conversation' },
        { method: 'POST', path: '/whatsapp/inbound/xyz/process', scope: 'conversation', body: {} },
      ]) {
        expect(await call(input)).toMatchObject({ guard: true, code: 'S1_SCOPE_GUARD' });
      }
      expect(
        await call({ method: 'POST', path: '/whatsapp/inbound', scope: 'conversation', body: {} }),
      ).toMatchObject({
        scope: 'conversation',
        signedPath: '/api/v1/integrations/n8n/whatsapp/inbound',
      });
      const route = node(wf, 'Credential scope').parameters.rules.values.map((r) => r.outputKey);
      expect(route).toEqual(['core', 'receipts', 'conversation', 'payments']);
      expect(node(wf, 'Sign (conversation)').credentials.crypto.id).toBe(CRED.conversationHmac.id);
      expect(node(wf, 'Call RentFlow (conversation)').credentials.httpBearerAuth.id).toBe(
        CRED.conversationBearer.id,
      );
    });
  }

  it('S3X passes a Flo reply through only for conversation WhatsApp jobs', async () => {
    const wf = workflow('s3x-render-message-security');
    const definition = JSON.stringify({
      passthrough: 'text',
      maxChars: 1600,
      lines: [],
      userContent: [],
    });
    const render = (job) =>
      runCode(wf, 'Render', {
        json: { template: 'flo_reply', version: '1', definition },
        nodes: { Input: job, Settings: { app_base_url: 'https://rentflow.example' } },
      });
    const job = {
      template: 'flo_reply',
      channel: 'whatsapp',
      conversation: true,
      vars: { text: 'Hello *there*\nLine two\u0007' },
    };
    const ok = await render(job);
    expect(ok.render).toMatchObject({ ok: true, whatsappText: 'Hello *there*\nLine two' });
    expect((await render({ ...job, conversation: undefined })).render).toMatchObject({
      ok: false,
      reason: 'TEMPLATE_NOT_ALLOWED',
    });
    expect((await render({ ...job, channel: 'email' })).render.ok).toBe(false);
    expect((await render({ ...job, vars: { text: '   ' } })).render.reason).toBe('EMPTY_REPLY');
    const long = await render({ ...job, vars: { text: 'x'.repeat(5000) } });
    expect(long.render.whatsappText).toHaveLength(1600);
  });

  it('the template catalogue holds flo_reply as a pass-through, with no Brevo template', () => {
    const t = JSON.parse(readFileSync(path.join(ROOT, 'data', 'message-templates.json'), 'utf8'));
    expect(t.templates.flo_reply).toMatchObject({ passthrough: 'text', brevoTemplateId: null });
  });
});
