import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { externalTemplatesFor } from '../src/modules/automation/planner.js';
import { paymentFlags, render } from '../src/modules/automation/templates.js';

/**
 * Payment-based confirmation (Phase 7): the n8n catalogue must word every payment message
 * exactly as RentFlow does, for each payment mode. Runs the generated S3 Render Code node
 * against RentFlow's own renderer with the planner's variables. Nothing touches n8n.
 */
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../integrations/n8n/phase2',
);
const json = (file) => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'));
const catalogue = json('data/message-templates.json');
const routing = json('data/routing-rules.json');
const s3 = json('workflows/s3-render-message.json');
const APP = 'https://rentflow.software';

async function n8nWhatsapp(template, vars) {
  const code = s3.nodes.find((n) => n.name === 'Render').parameters.jsCode;
  const definition = JSON.stringify({
    ...catalogue.templates[template],
    userContent: catalogue.userContent,
  });
  const nodes = {
    Input: { template, channel: 'whatsapp', vars },
    Settings: { app_base_url: APP },
  };
  const $ = (key) => ({ item: { json: nodes[key] }, first: () => ({ json: nodes[key] }) });
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const fn = new AsyncFunction('$', '$json', '$input', '$execution', code);
  const out = await fn.call({ helpers: {} }, $, { template, version: '1', definition }, {}, {});
  expect(out.render.ok).toBe(true);
  return out.render.whatsappText;
}

const base = {
  reference: 'RF-ABC123',
  equipment: '1 × Sony FX3',
  startAt: '2026-12-24T05:00:00.000Z',
  endAt: '2026-12-25T05:00:00.000Z',
};
// What variablesFor() hands both renderers (reservation fields + event data + flags).
const withFlags = (v) => ({ ...v, ...paymentFlags(v) });
const SCENARIOS = [
  [
    'reservation_received',
    { paymentMode: 'prepaid', advancePayable: 5013, holdExpiresAt: '2026-12-20T05:00:00.000Z' },
  ],
  ['reservation_received', { paymentMode: 'prepaid', advancePayable: 5013 }],
  [
    'reservation_received',
    { paymentMode: 'prepaid', advancePayable: 0, confirmedVia: 'zero_deposit' },
  ],
  [
    'reservation_received',
    { paymentMode: 'manual', advancePayable: 800, holdExpiresAt: '2026-12-20T05:00:00.000Z' },
  ],
  [
    'reservation_received',
    { paymentMode: 'manual', advancePayable: 0, holdExpiresAt: '2026-12-20T05:00:00.000Z' },
  ],
  ['reservation_received', { holdExpiresAt: '2026-12-20T05:00:00.000Z' }],
  ['reservation_received', {}],
  [
    'reservation_confirmed',
    { paymentMode: 'prepaid', confirmedVia: 'payment', advancePayable: 5013, amountReceived: 5013 },
  ],
  [
    'reservation_confirmed',
    { paymentMode: 'prepaid', confirmedVia: 'payment', advancePayable: 5013 },
  ],
  ['reservation_confirmed', { paymentMode: 'manual', confirmedVia: 'vendor', advancePayable: 800 }],
  ['reservation_confirmed', {}],
  ['hold_expired', { paymentMode: 'prepaid', advancePayable: 5013 }],
  ['hold_expired', { paymentMode: 'manual' }],
  ['hold_expired', {}],
  [
    'payment_correction_requested',
    { message: 'Please upload the receipt that shows the sender name.' },
  ],
  ['payment_refund_due', { amount: 5013 }],
  ['payment_refunded', { amount: 5013, refundReference: 'NP-REF-77' }],
  // Rental lifecycle automation (online balance / extension payments, settlement, loss).
  ['rental_settled', { paid: 7500 }],
  [
    'unit_lost_recorded',
    {
      kind: 'not_returned',
      kindLabel: 'not returned',
      equipmentName: 'Sony FX3',
      lateFees: 1600,
      charge: 30000,
    },
  ],
  [
    'unit_lost_recorded',
    { kind: 'stolen', kindLabel: 'stolen', equipmentName: 'Sony FX3', lateFees: 0, charge: 0 },
  ],
  ['overdue_escalated', { hours: 30 }],
  [
    'extension_payment_due',
    {
      requestedEndAt: '2026-12-25T09:00:00.000Z',
      amount: 1600,
      holdUntil: '2026-12-24T06:00:00.000Z',
    },
  ],
  ['extension_expired', { reason: 'The payment did not arrive in time.' }],
  ['extension_expired', {}],
  ['balance_payment_verified', { amount: 7463, remaining: 37 }],
  ['balance_payment_verified', { amount: 7500, remaining: 0 }],
  [
    'payment_receipt_missing',
    { amount: 7463, purpose: 'balance', paymentPath: '/account/reservations/RF-ABC123' },
  ],
  [
    'payment_receipt_missing',
    { amount: 5013, purpose: 'advance', paymentPath: '/checkout/RF-ABC123' },
  ],
  [
    'payment_deadline_near',
    {
      amount: 1600,
      purpose: 'extension',
      deadline: '2026-12-24T06:00:00.000Z',
      paymentPath: '/account/reservations/RF-ABC123',
    },
  ],
  ['refund_due', { amount: 20000, deposit: 20000, overpayment: 0 }],
  ['refund_due', { amount: 300, deposit: 0, overpayment: 300 }],
  ['pickup_reminder', {}],
  ['payment_reminder', { balance: 2500 }],
];

describe('payment notifications: RentFlow and n8n say the same thing', () => {
  it.each(SCENARIOS.map(([t, v], i) => [`${t} #${i}`, t, v]))(
    '%s',
    async (_label, template, extra) => {
      const vars = withFlags({ ...base, ...extra });
      const backend = render(template, vars, { appBaseUrl: APP }).whatsapp;
      expect(await n8nWhatsapp(template, vars)).toBe(backend);
    },
  );

  it('prepaid wording never tells the customer the shop must approve', () => {
    const received = render(
      'reservation_received',
      withFlags({ ...base, paymentMode: 'prepaid', advancePayable: 5013 }),
      { appBaseUrl: APP },
    ).message;
    expect(received).toMatch(/confirmed automatically once the payment is verified/);
    expect(received).not.toMatch(/rental team|reviews it|approv/i);
  });

  it('every customer payment event has an n8n route and template', () => {
    for (const type of [
      'reservation.created',
      'reservation.confirmed',
      'reservation.expired',
      'payment.correction_requested',
      'payment.refund_due',
      'payment.refunded',
      'rental.settled',
      'rental.unit_lost',
      'rental.overdue_escalated',
      'extension.payment_due',
      'extension.expired',
      'payment.balance_verified',
      'payment.receipt_missing',
      'payment.deadline_near',
      'refund.due',
    ]) {
      const [template] = externalTemplatesFor(type);
      const rule = routing.rules.find((r) => r.eventType === type);
      expect(rule?.template, type).toBe(template);
      expect(catalogue.templates[template], template).toBeTruthy();
    }
  });

  it('vendor-typed refund references are neutralised like other user content', async () => {
    const text = await n8nWhatsapp(
      'payment_refunded',
      withFlags({ ...base, amount: 100, refundReference: '*bold* https://evil.example/x' }),
    );
    expect(text).toContain('Refund reference: bold [link removed]');
  });
});
