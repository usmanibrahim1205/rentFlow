import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classifyWahaAnswer,
  wahaAckStatus,
  wahaChatId,
  wahaEvents,
  wahaGuard,
  wahaHealth,
  wahaMessageId,
  wahaSessionState,
} from '../../integrations/n8n/phase2/waha.mjs';

/**
 * Milestone B — the WAHA adapter that n8n runs (S5/S5X/W7/W9). Pure functions, no network: every
 * WAHA answer here is SIMULATED (shapes from the official documentation). The last block runs the
 * Code-node source from the generated production export, so n8n runs exactly the tested logic.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOWS = path.resolve(HERE, '../../integrations/n8n/phase2/workflows');
const workflow = (file) => JSON.parse(readFileSync(path.join(WORKFLOWS, `${file}.json`), 'utf8'));

describe('WAHA guard (where WhatsApp may go)', () => {
  const s = (extra) => ({ waha_session: 'default', ...extra });
  it('simulated mode reaches only the loopback simulator', () => {
    expect(wahaGuard(s({ waha_base_url: 'http://127.0.0.1:4010' }))).toMatchObject({
      ok: true,
      mode: 'simulated',
      environment: 'mock',
    });
    expect(wahaGuard(s({ waha_base_url: 'http://localhost:3000/' })).ok).toBe(true);
    expect(wahaGuard(s({ waha_base_url: 'http://rentflow-waha:3000' })).ok).toBe(false);
    expect(wahaGuard(s({ waha_base_url: 'https://waha.example.com' })).ok).toBe(false);
  });

  it('live mode reaches only a private WAHA (loopback, service name, private IP, https)', () => {
    const live = (url) => wahaGuard(s({ whatsapp_provider_mode: 'live', waha_base_url: url }));
    expect(live('http://localhost:3000')).toMatchObject({ ok: true, environment: 'live' });
    expect(live('http://rentflow-waha:3000').ok).toBe(true);
    expect(live('http://192.168.1.20:3000').ok).toBe(true);
    expect(live('http://10.0.0.5:3000').ok).toBe(true);
    expect(live('http://172.20.0.3:3000').ok).toBe(true);
    expect(live('https://waha.internal.example').ok).toBe(true);
    // Public plain-http hosts, look-alikes and anything with a path or credentials are refused.
    expect(live('http://203.0.113.10:3000').ok).toBe(false);
    expect(live('http://waha.example.com').ok).toBe(false);
    expect(live('http://172.32.0.1:3000').ok).toBe(false);
    expect(live('http://user:pw@localhost:3000').ok).toBe(false);
    expect(live('http://localhost:3000/api').ok).toBe(false);
    expect(live('').ok).toBe(false);
  });

  it('refuses unknown modes and invalid session names', () => {
    expect(
      wahaGuard(s({ whatsapp_provider_mode: 'production', waha_base_url: 'http://127.0.0.1:1' }))
        .ok,
    ).toBe(false);
    expect(wahaGuard({ waha_base_url: 'http://127.0.0.1:1', waha_session: '../x' }).ok).toBe(false);
    expect(wahaGuard({ waha_base_url: 'http://127.0.0.1:1', waha_session: '' }).ok).toBe(false);
    expect(
      wahaGuard({
        waha_base_url: 'http://127.0.0.1:1',
        waha_session: 'session_01m9bdk833vjmprb21dhqej3m7',
      }).ok,
    ).toBe(true);
  });
});

describe('phone numbers and message ids', () => {
  it('turns an E.164 number into a WAHA chat id', () => {
    expect(wahaChatId('+923001234567')).toBe('923001234567@c.us');
    expect(wahaChatId('+92 300-1234567')).toBe('923001234567@c.us');
    expect(wahaChatId('03001234567')).toBeNull(); // national format: ambiguous, refused
    expect(wahaChatId('+12')).toBeNull();
    // Batch F: a privacy-id chat is answered at its LID, never at a guessed number.
    expect(wahaChatId('lid:123456789012345')).toBe('123456789012345@lid');
    expect(wahaChatId('lid:12ab')).toBeNull();
    expect(wahaChatId('123456789012345@lid')).toBeNull();
    expect(wahaChatId('+92300123456789012')).toBeNull();
    expect(wahaChatId('923001234567@c.us')).toBeNull();
    expect(wahaChatId('')).toBeNull();
  });

  it('reads string ids and the WEBJS {_serialized} form', () => {
    expect(wahaMessageId('true_923001234567@c.us_ABC123')).toBe('true_923001234567@c.us_ABC123');
    expect(wahaMessageId({ _serialized: 'true_1@c.us_X' })).toBe('true_1@c.us_X');
    expect(wahaMessageId({})).toBeNull();
    expect(wahaMessageId('<script>')).toBe('script');
  });
});

describe('session state and health', () => {
  it('maps documented session states', () => {
    expect(wahaSessionState({ status: 200, body: { status: 'WORKING' } })).toBe('WORKING');
    expect(wahaSessionState({ status: 200, body: { status: 'SCAN_QR_CODE' } })).toBe(
      'SCAN_QR_CODE',
    );
    expect(wahaSessionState({ status: 401, body: {} })).toBe('AUTH_FAILED');
    expect(wahaSessionState({ status: 404 })).toBe('SESSION_NOT_FOUND');
    expect(wahaSessionState({ status: 0 })).toBe('UNREACHABLE');
    expect(wahaHealth('WORKING')).toBe('healthy');
    expect(wahaHealth('STARTING')).toBe('degraded');
    expect(wahaHealth('FAILED')).toBe('unavailable');
    expect(wahaHealth('PASSKEY_REQUIRED')).toBe('unavailable');
  });
});

describe('classifying one sendText answer (never retried)', () => {
  it('201 with an id → accepted (job "delivered"); without an id → uncertain', () => {
    expect(classifyWahaAnswer({ status: 201, body: { id: 'true_9@c.us_A' } }).report).toEqual({
      outcome: 'delivered',
      providerMessageId: 'true_9@c.us_A',
    });
    expect(
      classifyWahaAnswer({ status: 200, body: { id: { _serialized: 'true_9@c.us_B' } } }).report
        .providerMessageId,
    ).toBe('true_9@c.us_B');
    expect(classifyWahaAnswer({ status: 201, body: {} }).report.outcome).toBe('uncertain');
  });

  it('ambiguous answers are uncertain: 5xx, 408, timeouts, network errors', () => {
    for (const status of [500, 502, 503, 504, 408, 0])
      expect(classifyWahaAnswer({ status, body: null }).report.outcome).toBe('uncertain');
  });

  it('answers that prove "not sent" are retryable/deferred/permanent', () => {
    expect(
      classifyWahaAnswer({ status: 429, body: {}, headers: { 'retry-after': '120' } }).report,
    ).toMatchObject({ outcome: 'retryable', retryAfterMs: 120_000 });
    expect(classifyWahaAnswer({ status: 401 })).toMatchObject({
      providerDown: true,
      report: { outcome: 'deferred', errorCode: 'HTTP_401' },
    });
    expect(classifyWahaAnswer({ status: 404 }).report.errorCode).toBe('SESSION_NOT_FOUND');
    expect(classifyWahaAnswer({ status: 422 }).report.outcome).toBe('deferred');
    expect(
      classifyWahaAnswer({ status: 400, body: { message: 'bad chatId' } }).report.outcome,
    ).toBe('permanent');
  });

  it('documented account limits (463 timelock, 475 capping) stop without a retry', () => {
    const timelock = classifyWahaAnswer({
      status: 500,
      body: { message: 'server returned error 463' },
    });
    expect(timelock).toMatchObject({
      providerDown: true,
      report: { outcome: 'permanent', errorCode: 'WAHA_REACHOUT_TIMELOCK' },
    });
    expect(
      classifyWahaAnswer({
        status: 500,
        body: { exception: { message: 'server returned error 475' } },
      }).report.errorCode,
    ).toBe('WAHA_MESSAGE_CAPPED');
  });
});

describe('webhook events → RentFlow calls', () => {
  const ack = (ack, ackName, extra = {}) => ({
    id: 'evt_01jabcdef',
    timestamp: 1765280000000,
    event: 'message.ack',
    session: 'default',
    payload: { id: 'true_923001234567@c.us_AAA', fromMe: true, ack, ackName, ...extra },
  });

  it('maps acks: SERVER → sent, DEVICE → delivered, READ/PLAYED → read, ERROR → failed', () => {
    expect(wahaAckStatus({ ackName: 'SERVER' })).toBe('sent');
    expect(wahaAckStatus({ ack: 2 })).toBe('delivered');
    expect(wahaAckStatus({ ack: 3, ackName: 'READ' })).toBe('read');
    expect(wahaAckStatus({ ack: 4 })).toBe('read');
    expect(wahaAckStatus({ ack: -1 })).toBe('failed');
    expect(wahaAckStatus({ ack: 0, ackName: 'PENDING' })).toBeNull();
  });

  it('records only ids, status and time — with the provider event id for de-duplication', () => {
    const [call] = wahaEvents(ack(2, 'DEVICE'), { expectedSession: 'default' });
    expect(call).toEqual({
      method: 'POST',
      path: '/receipts',
      scope: 'receipts',
      body: {
        provider: 'waha',
        providerMessageId: 'true_923001234567@c.us_AAA',
        status: 'delivered',
        providerEvent: 'message.ack',
        providerEventId: 'evt_01jabcdef',
        occurredAt: new Date(1765280000000).toISOString(),
      },
    });
    expect(JSON.stringify(call)).not.toContain('body":{"text');
  });

  it('ignores other sessions, incoming messages, PENDING and unknown events', () => {
    expect(wahaEvents(ack(2, 'DEVICE'), { expectedSession: 'other' })).toEqual([]);
    expect(wahaEvents(ack(2, 'DEVICE', { fromMe: false }))).toEqual([]);
    expect(wahaEvents(ack(0, 'PENDING'))).toEqual([]);
    expect(wahaEvents({ event: 'message', payload: { body: 'hi' } })).toEqual([]);
    expect(wahaEvents(null)).toEqual([]);
  });

  it('session.status → provider health', () => {
    const [call] = wahaEvents(
      { event: 'session.status', timestamp: 1765280000000, payload: { status: 'SCAN_QR_CODE' } },
      { executionId: 7 },
    );
    expect(call.path).toBe('/health');
    expect(call.body).toMatchObject({ name: 'waha', state: 'unavailable', executionId: '7' });
  });
});

describe('the generated workflows run this adapter', () => {
  const run = (file, nodeName, { json, nodes = {}, input = [] }) => {
    const node = workflow(file).nodes.find((n) => n.name === nodeName);
    const $ = (name) => ({
      item: { json: nodes[name] },
      first: () => ({ json: nodes[name] }),
      all: () => (Array.isArray(nodes[name]) ? nodes[name] : [{ json: nodes[name] }]),
    });
    const fn = new Function('$', '$json', '$input', '$execution', node.parameters.jsCode);
    return fn($, json, { all: () => input }, { id: '42' });
  };
  const rendered = {
    jobId: 'j1',
    claimToken: 'c'.repeat(24),
    channel: 'whatsapp',
    checkpointRequired: true,
    template: 'reservation_confirmed',
    recipient: { address: '+923001234567' },
    render: { ok: true, templateVersion: '1', whatsappText: 'x' },
  };

  for (const file of ['s5-send-whatsapp-waha', 's5x-send-whatsapp-security']) {
    it(`${file}: guard refuses live WhatsApp to a public host and accepts the private WAHA`, () => {
      const bad = run(file, 'Provider guard', {
        json: {
          whatsapp_provider_mode: 'live',
          waha_base_url: 'http://203.0.113.10:3000',
          waha_session: 'default',
        },
        nodes: { Rendered: rendered },
      });
      expect(bad).toMatchObject({ action: 'abort', report: { errorCode: 'PROVIDER_GUARD' } });
      const good = run(file, 'Provider guard', {
        json: {
          whatsapp_provider_mode: 'live',
          waha_base_url: 'http://localhost:3000',
          waha_session: 'session_01m9bdk833vjmprb21dhqej3m7',
        },
        nodes: { Rendered: rendered },
      });
      expect(good).toMatchObject({
        action: 'continue',
        mode: 'live',
        chatId: '923001234567@c.us',
        environment: 'live',
      });
      const invalid = run(file, 'Provider guard', {
        json: { waha_base_url: 'http://127.0.0.1:4010', waha_session: 'default' },
        nodes: { Rendered: { ...rendered, recipient: { address: '0300' } } },
      });
      expect(invalid.report).toMatchObject({
        outcome: 'permanent',
        errorCode: 'INVALID_RECIPIENT',
      });
    });
  }

  it('S5 sends the mode to the checkpoint and stops on a mode mismatch', () => {
    const wf = workflow('s5-send-whatsapp-waha');
    const req = wf.nodes.find((n) => n.name === 'Checkpoint request');
    expect(JSON.stringify(req.parameters)).toContain("mode: $('Provider guard').item.json.mode");
    const decision = run('s5-send-whatsapp-waha', 'Checkpoint decision', {
      json: { ok: true, data: { proceed: true, mode: 'simulated', sendWithinMs: 5000 } },
      nodes: {
        Rendered: rendered,
        'Provider guard': { mode: 'live', chatId: '923001234567@c.us', session: 's', base: 'b' },
      },
    });
    expect(decision).toEqual({ action: 'stop', reason: 'MODE_MISMATCH' });
    const send = run('s5-send-whatsapp-waha', 'Checkpoint decision', {
      json: { ok: true, data: { proceed: true, mode: 'live', sendWithinMs: 5000 } },
      nodes: {
        Rendered: rendered,
        'Provider guard': {
          mode: 'live',
          chatId: '923001234567@c.us',
          session: 'sess',
          base: 'http://localhost:3000',
        },
      },
    });
    expect(send).toMatchObject({
      action: 'send',
      url: 'http://localhost:3000/api/sendText',
      wahaBody: { session: 'sess', chatId: '923001234567@c.us', text: 'x' },
    });
  });

  it('S5 classifies through the adapter and never retries the send node', () => {
    const wf = workflow('s5-send-whatsapp-waha');
    const sendNode = wf.nodes.find((n) => n.name === 'WAHA send (never retried)');
    expect(sendNode.retryOnFail).toBe(false);
    const out = run('s5-send-whatsapp-waha', 'Classify WAHA answer', {
      json: { statusCode: 502, body: null },
      nodes: { 'Send window guard': { jobId: 'j1', claimToken: 'c', sendAttemptAt: 't' } },
    });
    expect(out.report).toMatchObject({ outcome: 'uncertain', provider: 'waha', jobId: 'j1' });
  });

  it('W9 normalises a real-shaped ack through the adapter', () => {
    const out = run('w9-waha-receipts', 'Normalise WAHA events', {
      json: {},
      nodes: {
        Settings: { waha_session: 'default' },
        'WAHA event': [
          {
            json: {
              body: {
                id: 'evt_1',
                event: 'message.ack',
                session: 'default',
                timestamp: 1765280000000,
                payload: { id: 'true_1@c.us_A', fromMe: true, ack: 1, ackName: 'SERVER' },
              },
            },
          },
        ],
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0].json.body).toMatchObject({ status: 'sent', providerEventId: 'evt_1' });
  });

  it('the production export keeps WhatsApp simulated by default and holds no key', () => {
    const w0 = JSON.stringify(workflow('w0-config-sync'));
    expect(w0).toContain('whatsapp_provider_mode');
    expect(w0).not.toMatch(/whatsapp_provider_mode[^,]*live/);
    for (const f of [
      's5-send-whatsapp-waha',
      's5x-send-whatsapp-security',
      'w7-provider-health',
      'w9-waha-receipts',
    ]) {
      const text = JSON.stringify(workflow(f));
      expect(text).not.toMatch(/x-api-key"\s*:\s*"[^"]+"|\$env|process\.env/i);
    }
  });
});
