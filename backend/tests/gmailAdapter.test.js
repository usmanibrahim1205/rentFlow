import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  gmailAfterIntake,
  gmailGuard,
  gmailMessageIds,
  paymentEmailPayload,
} from '../../integrations/n8n/phase2/gmail.mjs';
import { CRED, WF } from '../../integrations/n8n/phase2/ids.mjs';
import { FORWARDED_HEADERS, nayapayEmailSchema } from '../src/modules/payments/emailIngestion.js';

/** Workflow 05's Gmail adapter, tested in isolation with SANITISED, SYNTHETIC messages. */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const SETTINGS = {
  gmail_mode: 'simulated',
  gmail_api_base_url: 'http://127.0.0.1:4010',
  nayapay_gmail_query: 'label:rentflow-nayapay -label:rentflow-nayapay-ingested newer_than:14d',
  nayapay_ingested_label_id: 'Label_1',
  nayapay_attention_label_id: 'Label_2',
};

const message = (overrides = {}) => ({
  id: '18c2f0a1b2c3d4e5',
  threadId: '18c2f0a1b2c3d4e5',
  internalDate: '1797072362000',
  labelIds: ['Label_9', 'INBOX'],
  payload: {
    mimeType: 'multipart/mixed',
    headers: [
      { name: 'Delivered-To', value: 'box@example.test' },
      { name: 'Received', value: 'from mail.example by mx.google.com' },
      { name: 'Authentication-Results', value: 'mx.google.com; dkim=pass' },
      { name: 'DKIM-Signature', value: 'v=1; a=rsa-sha256; b=abc' },
      { name: 'From', value: 'Sender <no-reply@payments-sender.example>' },
      { name: 'Subject', value: 'You received money' },
      { name: 'Cookie', value: 'never forwarded' },
    ],
    parts: [
      {
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/html',
            body: { data: b64url('<head><style>x</style></head><td style="a">Amount</td>') },
          },
        ],
      },
      { mimeType: 'text/plain', filename: 'statement.txt', body: { attachmentId: 'att1' } },
    ],
  },
  ...overrides,
});

describe('workflow 05 Gmail adapter', () => {
  it('only lists a dedicated label, on Google or a loopback simulator', () => {
    expect(gmailGuard(SETTINGS)).toMatchObject({ ok: true, base: 'http://127.0.0.1:4010' });
    expect(gmailGuard({ ...SETTINGS, nayapay_gmail_query: 'from:anyone' }).ok).toBe(false);
    expect(gmailGuard({ ...SETTINGS, nayapay_gmail_query: 'label:rentflow-nayapay' }).ok).toBe(
      false,
    );
    expect(gmailGuard({ ...SETTINGS, gmail_mode: 'live' }).ok).toBe(false);
    expect(
      gmailGuard({
        ...SETTINGS,
        gmail_mode: 'live',
        gmail_api_base_url: 'https://gmail.googleapis.com',
      }).ok,
    ).toBe(true);
    expect(gmailGuard({ ...SETTINGS, gmail_api_base_url: 'http://10.0.0.5' }).ok).toBe(false);
  });

  it('returns valid ids, oldest first', () => {
    expect(
      gmailMessageIds({ messages: [{ id: 'bbbbbbbb' }, { id: 'a/../x' }, { id: 'aaaaaaaa' }] }),
    ).toEqual(['aaaaaaaa', 'bbbbbbbb']);
    expect(gmailMessageIds({})).toEqual([]);
  });

  it('forwards only allowlisted headers and the email body RentFlow accepts', () => {
    const out = paymentEmailPayload(message(), {});
    expect(out.headers.map((h) => h.name)).toEqual([
      'delivered-to',
      'authentication-results',
      'from',
      'subject',
    ]);
    expect(out.headers.every((h) => FORWARDED_HEADERS.includes(h.name))).toBe(true);
    expect(out.html).toBe('<td>Amount</td>');
    expect(out.text).toBeNull(); // the attachment is skipped
    expect(nayapayEmailSchema.safeParse(out).success).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/Cookie|DKIM-Signature|Received|INBOX/);
  });

  it('caps the body to fit RentFlow’s request limit and says so', () => {
    const big = message({
      payload: {
        mimeType: 'text/html',
        headers: [],
        body: { data: b64url(`<p>${'"x" '.repeat(60000)}</p>`) },
      },
    });
    const out = paymentEmailPayload(big, {});
    expect(out.bodyTruncated).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(95000);
  });

  it('labels handled mail and retries only transient failures', () => {
    expect(gmailAfterIntake({ ok: true }, SETTINGS)).toEqual({
      modify: true,
      addLabelIds: ['Label_1'],
    });
    expect(
      gmailAfterIntake({ ok: false, kind: 'rejected', status: 422 }, SETTINGS).addLabelIds,
    ).toEqual(['Label_2']);
    expect(gmailAfterIntake({ ok: false, kind: 'rejected', status: 401 }, SETTINGS).modify).toBe(
      false,
    );
    expect(gmailAfterIntake({ ok: false, kind: 'transient' }, SETTINGS).modify).toBe(false);
  });

  it('exports workflow 05 with the payments credential and no execution data', () => {
    const wf = JSON.parse(
      readFileSync(
        path.join(HERE, '../../integrations/n8n/phase2/workflows/05-nayapay-payment-intake.json'),
        'utf8',
      ),
    );
    expect(wf.id).toBe(WF.P05);
    expect(wf.active).toBe(false);
    expect(wf.settings).toMatchObject({
      saveDataSuccessExecution: 'none',
      saveDataErrorExecution: 'none',
    });
    const text = JSON.stringify(wf);
    expect(text).toContain(CRED.gmailPayments.id);
    expect(text).toContain('scope');
    expect(text).not.toMatch(/\$env|process\.env/);
    const intake = wf.nodes.find((n) => n.name === 'Intake request');
    expect(JSON.stringify(intake)).toContain('payments');
    expect(wf.nodes.find((n) => n.name === 'Hand over (S1X)').parameters.workflowId.value).toBe(
      WF.S1X,
    );
  });
});
