import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  brevoEmailContent,
  brevoGuard,
  brevoHealth,
  brevoMessageId,
  brevoReceipts,
  brevoRequestBody,
  classifyBrevoAnswer,
} from '../../integrations/n8n/phase2/brevo.mjs';

/**
 * Automation Phase 4 — the Brevo adapter that n8n runs (S3/S4/W7/W8). Pure functions, no network:
 * every provider failure here is SIMULATED. The last block executes the Code-node source from the
 * generated production export, proving n8n runs exactly the tested logic.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOWS = path.resolve(HERE, '../../integrations/n8n/phase2/workflows');
const workflow = (file) => JSON.parse(readFileSync(path.join(WORKFLOWS, `${file}.json`), 'utf8'));

describe('rendered e-mail content', () => {
  it('builds subject, escaped HTML and text from the existing template wording', () => {
    const c = brevoEmailContent({
      title: 'Reservation RF-1 confirmed',
      greeting: 'Hello Bilal,',
      lines: ['Your reservation <b>RF-1</b> is confirmed: "LED" & co.', ''],
      link: 'https://app.example.test/account/reservations/RF-1',
    });
    expect(c.subject).toBe('Reservation RF-1 confirmed');
    expect(c.htmlContent).toContain('&lt;b&gt;RF-1&lt;/b&gt;');
    expect(c.htmlContent).toContain('&quot;LED&quot; &amp; co.');
    expect(c.htmlContent).not.toContain('<b>');
    expect(c.htmlContent).toContain('href="https://app.example.test/account/reservations/RF-1"');
    expect(c.htmlContent).toContain('>Open in RentFlow</a>');
    expect(c.htmlContent).toContain(
      'src="https://rentflow.software/brand/rentflow-logo-inverse.png" alt="RentFlow" width="190"',
    );
    expect(c.textContent).toContain('View: https://app.example.test/account/reservations/RF-1');
    expect(c.textContent).toMatch(/^Hello Bilal,\n/);
  });

  it('builds the Brevo body with sender, recipient, content and correlation metadata', () => {
    const content = brevoEmailContent({ title: 'T', greeting: 'Hello,', lines: ['x'] });
    const body = brevoRequestBody({
      sender: { email: 'sender@verified.example', name: 'RentFlow' },
      recipient: { address: 'person@example.org', firstName: 'Sana' },
      content,
      idempotencyKey: '11111111-2222-5333-8444-555555555555',
      jobId: '64b000000000000000000001',
      template: 'reservation_confirmed',
    });
    expect(body).toEqual({
      sender: { email: 'sender@verified.example', name: 'RentFlow' },
      to: [{ email: 'person@example.org', name: 'Sana' }],
      subject: 'T',
      htmlContent: content.htmlContent,
      textContent: content.textContent,
      tags: ['rentflow', 'reservation_confirmed'],
      headers: {
        IdempotencyKey: '11111111-2222-5333-8444-555555555555',
        'X-Mailin-custom': 'rentflow_job:64b000000000000000000001',
      },
    });
    expect(body).not.toHaveProperty('templateId');
  });

  it('uses only the hosted template and parameters when a verified ID is selected', () => {
    const content = brevoEmailContent({ title: 'Test', lines: ['Test message'] });
    const body = brevoRequestBody({
      recipient: { address: 'person@example.org' },
      content,
      hostedTemplateId: 42,
      jobId: 'sample-job',
      template: 'reservation_confirmed',
    });
    expect(body).toEqual({
      to: [{ email: 'person@example.org' }],
      templateId: 42,
      params: content.params,
      tags: ['rentflow', 'reservation_confirmed'],
      headers: { 'X-Mailin-custom': 'rentflow_job:sample-job' },
    });
  });

  it('requests no per-contact tracking on hosted security messages', () => {
    const body = brevoRequestBody({
      recipient: { address: 'person@example.org' },
      content: { params: {} },
      hostedTemplateId: 43,
      template: 'account_password_reset',
      security: true,
    });
    expect(body.to).toEqual([{ email: 'person@example.org', contactPixelTrackingConsent: false }]);
  });

  it('passes a PDF attachment with a hosted template request', () => {
    const attachment = [{ name: 'RentFlow-Sample-Invoice.pdf', content: 'JVBERi0=' }];
    const body = brevoRequestBody({
      recipient: { address: 'person@example.org' },
      content: { params: { heading: 'Invoice' } },
      hostedTemplateId: 21,
      template: 'document_issued',
      attachment,
    });
    expect(body.attachment).toEqual(attachment);
    expect(body.params).toEqual({ heading: 'Invoice' });
  });
});

describe('provider guard (simulated vs live)', () => {
  it('simulated mode only reaches loopback; live only api.brevo.com with a real sender', () => {
    expect(brevoGuard({ brevo_base_url: 'http://127.0.0.1:4010' })).toMatchObject({
      ok: true,
      mode: 'simulated',
      environment: 'mock',
    });
    expect(brevoGuard({ brevo_base_url: 'https://api.brevo.com' }).ok).toBe(false);
    const live = { email_provider_mode: 'live', sender_email: 'owner@realdomain.com' };
    expect(brevoGuard({ ...live, brevo_base_url: 'https://api.brevo.com/' })).toMatchObject({
      ok: true,
      mode: 'live',
      environment: 'live',
      providerHost: 'api.brevo.com',
    });
    expect(brevoGuard({ ...live, brevo_base_url: 'http://127.0.0.1:4010' }).ok).toBe(false);
    expect(brevoGuard({ ...live, brevo_base_url: 'https://api.brevo.com.evil.test' }).ok).toBe(
      false,
    );
    expect(
      brevoGuard({
        ...live,
        brevo_base_url: 'https://api.brevo.com',
        sender_email: 'notifications@rentflow.invalid',
      }).ok,
    ).toBe(false);
    expect(brevoGuard({ email_provider_mode: 'production' }).ok).toBe(false);
  });

  it('WhatsApp mode is unaffected: the e-mail mode wins only for e-mail', () => {
    expect(
      brevoGuard({
        provider_mode: 'simulated',
        email_provider_mode: 'live',
        brevo_base_url: 'https://api.brevo.com',
        sender_email: 'a@b.co',
      }).mode,
    ).toBe('live');
  });
});

describe('Brevo answers (simulated responses)', () => {
  const window = new Date(Date.now() + 20 * 60_000).toISOString();
  const answer = (status, body = {}, extra = {}) =>
    classifyBrevoAnswer({ status, body, headers: {}, windowClosesAt: window, ...extra });

  it('a message id is acceptance (bare id), never delivery proof', () => {
    const r = answer(201, { messageId: '<201798300811.5787683@relay.domain.com>' }, { live: true });
    expect(r).toEqual({
      final: true,
      report: { outcome: 'delivered', providerMessageId: '201798300811.5787683@relay.domain.com' },
    });
    expect(answer(201, {}, { live: true }).report).toMatchObject({
      outcome: 'delivered',
      providerMessageId: null,
      errorCode: 'BREVO_NO_MESSAGE_ID',
    });
  });

  it('invalid key and unauthorised IP: certainly not sent, provider marked down', () => {
    const key = answer(401, { code: 'unauthorized', message: 'Key not found' }, { live: true });
    expect(key).toMatchObject({
      providerDown: true,
      providerDetail: 'AUTH_FAILED',
      report: { outcome: 'deferred', errorCode: 'HTTP_401' },
    });
    const ip = answer(
      401,
      {
        code: 'unauthorized',
        message: 'We have detected you are using an unrecognised IP address 203.0.113.9.',
      },
      { live: true },
    );
    expect(ip.providerDetail).toBe('IP_NOT_AUTHORIZED');
    expect(ip.report.errorMessage).toMatch(/Authorized IPs/);
    expect(ip.report.errorMessage).not.toContain('203.0.113.9');
    expect(answer(402, { code: 'not_enough_credits' }, { live: true }).report.errorCode).toBe(
      'HTTP_402',
    );
    expect(answer(403, { code: 'permission_denied' }, { live: true }).providerDetail).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('rate limits use x-sib-ratelimit-reset; short waits retry, long ones are handed back', () => {
    const short = classifyBrevoAnswer({
      status: 429,
      headers: { 'x-sib-ratelimit-reset': '5' },
      live: true,
    });
    expect(short).toEqual({ final: false, waitSeconds: 5 });
    const long = classifyBrevoAnswer({
      status: 429,
      headers: { 'x-sib-ratelimit-reset': '45' },
      live: true,
    });
    expect(long.report).toMatchObject({
      outcome: 'retryable',
      errorCode: 'RATE_LIMITED',
      retryAfterMs: 45_000,
    });
    const third = classifyBrevoAnswer({
      status: 429,
      headers: { 'x-sib-ratelimit-reset': '2' },
      attempt: 3,
      live: true,
    });
    expect(third.report.outcome).toBe('retryable');
  });

  it('provider rejection (400 invalid parameter) is permanent', () => {
    expect(answer(400, { code: 'invalid_parameter' }, { live: true }).report).toMatchObject({
      outcome: 'permanent',
      errorCode: 'HTTP_400',
    });
  });

  it('LIVE: network failure, timeout, 5xx and duplicate answers are uncertain, never retried', () => {
    for (const status of [0, 500, 502, 503]) {
      const r = answer(status, {}, { live: true });
      expect(r.final).toBe(true);
      expect(r.report.outcome).toBe('uncertain');
    }
    expect(answer(0, {}, { live: true }).report.errorCode).toBe('TIMEOUT_OR_NETWORK');
    expect(answer(400, { code: 'duplicate_parameter' }, { live: true }).report).toMatchObject({
      outcome: 'uncertain',
      errorCode: 'BREVO_DUPLICATE',
    });
  });

  it('SIMULATED: Phase 2 contract unchanged (same-key retries inside the window)', () => {
    expect(answer(503)).toEqual({ final: false, waitSeconds: 2 });
    expect(answer(503, {}, { attempt: 3 }).report.outcome).toBe('uncertain');
    expect(answer(400, { code: 'duplicate_parameter' }).report).toMatchObject({
      outcome: 'delivered',
      errorCode: 'BREVO_DUPLICATE_KEY',
    });
    const closing = new Date(Date.now() + 60_000).toISOString();
    expect(answer(503, {}, { windowClosesAt: closing }).report.outcome).toBe('uncertain');
  });
});

describe('Brevo webhook events → receipts (simulated payloads in Brevo’s documented shape)', () => {
  const base = {
    email: 'person@example.org',
    id: 123456,
    date: '2026-12-08 10:00:00',
    subject: 'Reservation RF-1 confirmed',
    'X-Mailin-custom': 'rentflow_job:64b000000000000000000001',
    sending_ip: '185.41.28.109',
    tags: ['rentflow'],
  };
  it('maps delivery, deferral, bounces, blocks and complaints; drops opens and clicks', () => {
    const events = [
      'request',
      'delivered',
      'deferred',
      'soft_bounce',
      'hard_bounce',
      'invalid_email',
      'blocked',
      'spam',
      'unsubscribed',
      'error',
      'opened',
      'click',
      'unique_opened',
      'proxy_open',
    ].map((event, i) => ({
      ...base,
      event,
      'message-id': '201798300811.5787683@relay.domain.com',
      ts_event: 1_765_188_000 + i,
      ts_epoch: (1_765_188_000 + i) * 1000 + 123,
    }));
    const out = brevoReceipts(events);
    expect(out.map((r) => r.status)).toEqual([
      'accepted',
      'delivered',
      'deferred',
      'soft_bounce',
      'hard_bounce',
      'invalid',
      'blocked',
      'spam',
      'unsubscribed',
      'failed',
    ]);
    expect(out[1]).toEqual({
      provider: 'brevo',
      providerMessageId: '201798300811.5787683@relay.domain.com',
      status: 'delivered',
      providerEvent: 'delivered',
      providerEventId: 'delivered:201798300811.5787683relay.domain.com:1765188001123',
      occurredAt: new Date(1_765_188_001_123).toISOString(),
    });
    // Redaction: nothing personal or network-related leaves n8n.
    const text = JSON.stringify(out);
    for (const secret of [
      'person@example.org',
      'Reservation RF-1',
      '185.41.28.109',
      'rentflow_job',
    ])
      expect(text).not.toContain(secret);
  });

  it('matches the send answer: bracketed and bare ids normalise to the same value', () => {
    expect(brevoMessageId('<a.b@relay.x>')).toBe('a.b@relay.x');
    const [r] = brevoReceipts({
      ...base,
      event: 'delivered',
      'message-id': '<a.b@relay.x>',
      ts_event: 1,
    });
    expect(r.providerMessageId).toBe('a.b@relay.x');
  });

  it('rejects malformed events (no id, no time, unknown event, non-objects)', () => {
    expect(
      brevoReceipts([
        null,
        'x',
        { ...base, event: 'delivered' },
        { ...base, event: 'delivered', 'message-id': 'm@x' },
        { ...base, event: 'exploded', 'message-id': 'm@x', ts_event: 1 },
      ]),
    ).toEqual([]);
  });
});

describe('provider health (account probe)', () => {
  it('live send-only keys are not reported as an outage; auth failures are', () => {
    expect(brevoHealth({ status: 200, body: {}, mode: 'live' }).state).toBe('healthy');
    expect(brevoHealth({ status: 403, mode: 'live' }).state).toBe('unknown');
    expect(brevoHealth({ status: 401, mode: 'live' }).state).toBe('unavailable');
    expect(brevoHealth({ status: 403, mode: 'simulated' }).state).toBe('unavailable');
    expect(brevoHealth({ status: 200, mode: 'other' }).state).toBe('unknown');
  });
});

describe('generated n8n export runs the tested adapter', () => {
  const run = (file, nodeName, { json, nodes = {}, input = [] }) => {
    const node = workflow(file).nodes.find((n) => n.name === nodeName);
    const $ = (name) => ({ item: { json: nodes[name] }, first: () => ({ json: nodes[name] }) });
    const fn = new Function('$', '$json', '$input', '$execution', node.parameters.jsCode);
    return fn($, json, { all: () => input }, { id: '42' });
  };

  it('S4 classifies a live 201 as accepted with a bare id, and a live timeout as uncertain', () => {
    const sendAttempt = {
      jobId: 'j1',
      claimToken: 'c'.repeat(24),
      template: 'reservation_received',
      templateVersion: '1',
      environment: 'live',
      providerHost: 'api.brevo.com',
      attempt: 1,
      live: true,
    };
    const ok = run('s4-send-email-brevo', 'Classify Brevo answer', {
      json: { statusCode: 201, body: { messageId: '<x@relay>' }, headers: {} },
      nodes: { 'Send attempt': sendAttempt },
    });
    expect(ok.report).toMatchObject({
      outcome: 'delivered',
      providerMessageId: 'x@relay',
      environment: 'live',
      providerHost: 'api.brevo.com',
    });
    const lost = run('s4-send-email-brevo', 'Classify Brevo answer', {
      json: { error: { message: 'timeout' } },
      nodes: { 'Send attempt': sendAttempt },
    });
    expect(lost).toMatchObject({ final: true, report: { outcome: 'uncertain' } });
  });

  it('S4 guard refuses a live mode pointed anywhere but api.brevo.com', () => {
    const rendered = {
      jobId: 'j1',
      claimToken: 'c'.repeat(24),
      channel: 'email',
      checkpointRequired: true,
      template: 't',
      render: { ok: true },
    };
    const bad = run('s4-send-email-brevo', 'Provider guard', {
      json: {
        email_provider_mode: 'live',
        brevo_base_url: 'http://127.0.0.1:4010',
        sender_email: 'a@b.co',
      },
      nodes: { Rendered: rendered },
    });
    expect(bad.action).toBe('abort');
    expect(bad.report.errorCode).toBe('PROVIDER_GUARD');
    const good = run('s4-send-email-brevo', 'Provider guard', {
      json: {
        email_provider_mode: 'live',
        brevo_base_url: 'https://api.brevo.com',
        sender_email: 'a@b.co',
      },
      nodes: { Rendered: rendered },
    });
    expect(good).toMatchObject({ action: 'continue', mode: 'live', environment: 'live' });
  });

  it('the production export contains no credential value and defaults to simulated e-mail', () => {
    const files = [
      's3-render-message',
      's4-send-email-brevo',
      'w0-config-sync',
      'w7-provider-health',
      'w8-brevo-receipts',
    ];
    for (const f of files) {
      const text = JSON.stringify(workflow(f));
      expect(text).not.toMatch(/xkeysib-|api-key"\s*:\s*"[^"]+"|\$env|process\.env/);
    }
    expect(JSON.stringify(workflow('w0-config-sync'))).toContain('email_provider_mode');
    expect(JSON.stringify(workflow('w0-config-sync'))).not.toMatch(/email_provider_mode[^,]*live/);
  });
});
