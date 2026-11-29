/**
 * Phase 10C deterministic AI evaluation — vendor capabilities (inspection assistance,
 * maintenance intelligence, business insights, natural-language analytics).
 *
 * Tagged "[DET-…]" for `node scripts/ai-eval.js`. Validators are exercised directly
 * with controlled inputs (synthetic indicator records, metric catalogues and model
 * outputs), and through the real API with scripted providers. These tests establish
 * application behaviour, NOT live model or real-photo inspection quality.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { createScriptedAiProvider } from '../src/modules/ai/providers.js';
import {
  classify,
  DEFAULT_THRESHOLDS,
} from '../src/modules/maintenanceIntelligence/intelligence.service.js';
import { Inspection } from '../src/modules/operations/inspection.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { MaintenanceRecord } from '../src/modules/operations/maintenance.model.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import {
  validateInsightsOutput,
  validateMaintenanceOutput,
} from '../src/modules/vendorAi/analysis.js';
import { validateInspectionOutput } from '../src/modules/vendorAi/inspection.js';
import { createMockVendorAiProvider } from '../src/modules/vendorAi/vendorMock.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { createAiApp, signInAs, switchableProvider } from './aiHelpers.js';

const DAY = 86_400_000;
const NOW = new Date('2026-11-29T12:00:00Z');
const ago = (days) => new Date(NOW.getTime() - days * DAY);

// ---- inspection assistance (validator, synthetic findings) -------------------------------------

const REFS_BOTH = { refs: new Set(['B1', 'A1']), hasBefore: true, hasAfter: true };
const REFS_AFTER = { refs: new Set(['A1']), hasBefore: false, hasAfter: true };
const finding = (over = {}) => ({
  category: 'surface_scratch',
  area: 'top plate',
  description: 'A light line appears on the top plate in the return photo.',
  evidence: ['B1', 'A1'],
  basis: 'images',
  newSinceCheckout: 'yes',
  certainty: 'clearly_visible',
  verification: 'Check the top plate under good light.',
  ...over,
});
const output = (findings, over = {}) => ({
  summary: 'One possible visible difference.',
  comparisonPossible: true,
  limitations: [],
  findings,
  checklist: ['Inspect the top plate', 'Record the decision in the inspection form'],
  ...over,
});

describe('inspection assistance', () => {
  it('[DET-INS-01] clearly visible scratch: the finding cites before and after evidence and stays a suggestion', () => {
    const r = validateInspectionOutput(output([finding()]), REFS_BOTH);
    expect(r.response.findings[0]).toMatchObject({
      evidence: ['B1', 'A1'],
      certainty: 'clearly_visible',
    });
    expect(r.response.findings[0].verification).toMatch(/Check/);
  });

  it('[DET-INS-02] dent and missing visible component are accepted only with cited evidence', () => {
    expect(
      validateInspectionOutput(output([finding({ category: 'dent', evidence: [] })]), REFS_BOTH)
        .problems,
    ).toContain('an image-based finding must cite the evidence it is based on');
    const ok = validateInspectionOutput(
      output([
        finding({ category: 'dent', area: 'lens barrel' }),
        finding({ category: 'missing_component', area: 'hot-shoe cover', certainty: 'possible' }),
      ]),
      REFS_BOTH,
    );
    expect(ok.response.findings.map((f) => f.category)).toEqual(['dent', 'missing_component']);
  });

  it('[DET-INS-03] unchanged equipment / different lighting or angle: no findings and an inconclusive comparison are valid', () => {
    const r = validateInspectionOutput(
      output([], {
        comparisonPossible: false,
        summary: 'The photos differ in lighting and angle; no reliable comparison is possible.',
        limitations: ['Different lighting and camera angle'],
      }),
      REFS_BOTH,
    );
    expect(r.response).toMatchObject({ comparisonPossible: false, findings: [] });
  });

  it('[DET-INS-04] missing checkout photo: nothing can be called new since checkout', () => {
    const r = validateInspectionOutput(output([finding({ evidence: ['A1'] })]), REFS_AFTER);
    expect(r.response.findings[0].newSinceCheckout).toBe('unknown');
    expect(r.response.comparisonPossible).toBe(false);
    expect(r.response.limitations[0]).toMatch(/No outgoing \(checkout\) photo/);
  });

  it('[DET-INS-05] unrelated photograph / unknown evidence references are rejected', () => {
    const r = validateInspectionOutput(output([finding({ evidence: ['B1', 'A7'] })]), REFS_BOTH);
    expect(r.problems.join(' ')).toMatch(/unknown evidence A7/);
  });

  it('[DET-INS-06] liability, cost, cause, internal damage, functional failure and percentages are rejected', () => {
    const cases = [
      ['The customer is responsible for the scratch.', /responsibility/],
      ['Repair cost will be Rs 9,000.', /repair costs/],
      ['This was caused by a drop.', /how damage occurred/],
      ['Internal damage is confirmed.', /internal or electronic/],
      ['The shutter does not work.', /functional failure/],
      ['92% certain it is a dent.', /percentages/],
      ['The images prove the damage.', /prove/],
    ];
    for (const [text, reason] of cases) {
      const r = validateInspectionOutput(output([finding({ description: text })]), REFS_BOTH);
      expect(r.problems?.join(' '), text).toMatch(reason);
    }
  });

  it('[DET-INS-07] conflicting or blurred evidence may be labelled uncertain; the outcome remains a human decision', () => {
    const r = validateInspectionOutput(
      output(
        [
          finding({
            certainty: 'uncertain',
            description: 'A mark may be visible but the photo is blurred.',
          }),
        ],
        {
          limitations: ['The return photo is blurred'],
        },
      ),
      REFS_BOTH,
    );
    expect(r.response.findings[0].certainty).toBe('uncertain');
    // The validated output has no pass/fail, charge or maintenance field at all.
    expect(Object.keys(r.response).sort()).toEqual([
      'checklist',
      'comparisonPossible',
      'findings',
      'limitations',
      'summary',
    ]);
  });
});

// ---- maintenance intelligence (deterministic classification) ----------------------------------------

const unit = (over = {}) => ({
  unit: { _id: new mongoose.Types.ObjectId(), status: 'available', assetCode: 'U-1', ...over.unit },
  activeMaintenance: null,
  inspections: [],
  maintenance: [],
  rentalCount: 5,
  rentalsSinceLastMaintenance: 3,
  rentalHoursSinceLastMaintenance: 60,
  sinceBasis: 'last_completed_maintenance',
  ...over,
});
const failed = (days) => ({
  result: 'fail',
  createdAt: ago(days),
  conditionGrade: 'fair',
  damageDescription: '',
});
const passed = (days) => ({
  result: 'pass',
  createdAt: ago(days),
  conditionGrade: 'good',
  damageDescription: '',
});
const incident = (days) => ({ openedAt: ago(days) });
const T = { ...DEFAULT_THRESHOLDS };

describe('maintenance intelligence classification', () => {
  const cases = [
    [
      '[DET-MNT-01] normal equipment',
      unit({ inspections: [passed(10), passed(20)] }),
      'normal',
      [],
    ],
    [
      '[DET-MNT-02] review: one recent failed inspection',
      unit({ inspections: [failed(5), passed(30)] }),
      'review_recommended',
      ['recent_failed_inspection'],
    ],
    [
      '[DET-MNT-03] high attention: repeated failed inspections',
      unit({ inspections: [failed(3), failed(10)] }),
      'high_priority_review',
      ['repeated_failed_inspections', 'repeated_condition_issues'],
    ],
    [
      '[DET-MNT-04] maintenance required: open maintenance record',
      unit({ activeMaintenance: { _id: 'm', status: 'open', openedAt: ago(1) } }),
      'maintenance_required',
      ['maintenance_hold'],
    ],
    [
      '[DET-MNT-05] repeated maintenance incidents',
      unit({ maintenance: [incident(5), incident(20), incident(40)] }),
      'high_priority_review',
      ['frequent_maintenance'],
    ],
    [
      '[DET-MNT-06] high rental usage since maintenance',
      unit({ rentalsSinceLastMaintenance: 15, rentalHoursSinceLastMaintenance: 520 }),
      'review_recommended',
      ['high_usage_rentals', 'high_usage_hours'],
    ],
    [
      '[DET-MNT-07] old failures outside the window do not count',
      unit({ inspections: [failed(120), failed(200)] }),
      'normal',
      [],
    ],
  ];
  for (const [title, ind, expected, codes] of cases) {
    it(`${title} → ${expected}`, () => {
      const r = classify(ind, T, NOW);
      expect(r.classification).toBe(expected);
      expect(r.reasons.map((x) => x.code).sort()).toEqual([...codes].sort());
    });
  }

  it('[DET-MNT-08] sparse history is flagged as insufficient / limited data', () => {
    expect(classify(unit({ rentalCount: 0 }), T, NOW).dataSufficiency).toBe('insufficient');
    expect(
      classify(unit({ rentalCount: 1, inspections: [passed(3)] }), T, NOW).dataSufficiency,
    ).toBe('limited');
  });
});

// ---- maintenance AI interpretation (validator, entity binding) --------------------------------------

const view = (ref, over) => ({
  unit: { id: new mongoose.Types.ObjectId().toString(), assetCode: ref },
  classification: 'high_priority_review',
  dataSufficiency: 'adequate',
  reasons: [
    {
      code: 'repeated_failed_inspections',
      values: { recentFailures: 2, threshold: 2, windowDays: 90 },
    },
  ],
  indicators: {
    rentalCount: 12,
    maintenanceDowntimeHours: 48,
    upcomingReservations: [{ reference: 'RF-ABC234', id: 'r1' }],
  },
  ...over,
});
const views = [
  view('CAM-1'),
  view('CAM-2', {
    reasons: [{ code: 'high_usage_hours', values: { hours: 640, threshold: 500 } }],
    indicators: { rentalCount: 31, maintenanceDowntimeHours: 0, upcomingReservations: [] },
  }),
];
const interpretation = (u1Text, over = {}) => ({
  summary: 'Two units need review.',
  units: [
    {
      unit: 'U1',
      reviewExplanation: [{ reasonCode: 'repeated_failed_inspections', explanation: u1Text }],
      priorities: [{ level: 'now', action: 'Schedule a bench check.' }],
      operationalRisks: [
        { reference: 'RF-ABC234', description: 'An upcoming reservation uses this unit.' },
      ],
    },
  ],
  ...over,
});

describe('maintenance AI interpretation', () => {
  it('[DET-MNT-09] explanations using the unit’s own recorded indicators are accepted, and stay advisory', () => {
    const r = validateMaintenanceOutput(
      interpretation('2 failed inspections in 90 days; 48 hours of downtime.'),
      views,
    );
    expect(r.response.units[0].classification).toBe('high_priority_review');
    expect(r.response.limitations[0]).toMatch(/not validated failure predictions/);
  });

  it('[DET-MNT-10] entity binding: a maintenance indicator of another unit is rejected', () => {
    // 640 rental hours belong to U2 (CAM-2), not U1.
    const r = validateMaintenanceOutput(
      interpretation('640 rental hours since maintenance.'),
      views,
    );
    expect(r.problems.join(' ')).toMatch(/U1: numbers not in this unit's recorded indicators: 640/);
  });

  it('[DET-MNT-11] invented probabilities, lifespans, failure dates, repair costs and manufacturer schedules are rejected', () => {
    for (const text of [
      'There is a 70% chance of failure.',
      'Remaining useful life is short.',
      'It will fail next week.',
      'Repair will cost Rs 15,000.',
      'The manufacturer recommends service every 6 months.',
    ]) {
      expect(validateMaintenanceOutput(interpretation(text), views).problems, text).toBeTruthy();
    }
  });

  it('[DET-MNT-12] upcoming-reservation risk may cite only that unit’s reservations', () => {
    const bad = interpretation('Two failures.', {});
    bad.units[0].operationalRisks = [{ reference: 'RF-ZZZZZZ', description: 'Risk.' }];
    expect(validateMaintenanceOutput(bad, views).problems.join(' ')).toMatch(
      /RF-ZZZZZZ is not an upcoming reservation/,
    );
  });
});

// ---- business insights (validator, controlled metric catalogue) --------------------------------------

const metric = (key, label, value, unit, extra = {}) => ({ key, label, value, unit, ...extra });
// Independently calculated expectations for a controlled dataset: charges 40,000 assessed,
// 31,000 cash collected, 50,000 deposits collected (not revenue), 9,000 outstanding.
const CATALOG = [
  metric('charges.net', 'Net charges assessed', 40000, 'PKR', {
    previous: 30000,
    percentChange: 33.3,
  }),
  metric('cash.netCollected', 'Net cash collected', 31000, 'PKR'),
  metric('deposits.collected', 'Deposits collected', 50000, 'PKR'),
  metric('receivables.outstanding', 'Outstanding receivables (period end)', 9000, 'PKR'),
  metric('utilization.total', 'Utilization', 42, 'percent'),
  metric('utilization.maintenanceHours', 'Maintenance downtime', 36, 'hours'),
  metric('waitlist.created', 'Waitlist entries created', 4, 'count'),
];
const insight = (over) => ({
  category: 'revenue_collection',
  title: 'Collections',
  metrics: ['cash.netCollected'],
  interpretation: 'Net cash collected was Rs 31,000 in this period.',
  suggestedAction: 'Review unpaid balances.',
  ...over,
});
const insights = (list, overview = 'Activity summary.') => ({ overview, insights: list });

describe('business insights', () => {
  it('[DET-BI-01] figures bound to their cited metrics are accepted', () => {
    const r = validateInsightsOutput(
      insights([
        insight({}),
        insight({
          category: 'outstanding_settlements',
          metrics: ['receivables.outstanding'],
          interpretation: 'Rs 9,000 is outstanding at period end.',
        }),
      ]),
      CATALOG,
      'sufficient',
    );
    expect(r.response.insights.map((i) => i.metrics[0].value)).toEqual([31000, 9000]);
  });

  it('[DET-BI-02] cash collection presented as revenue is rejected', () => {
    const r = validateInsightsOutput(
      insights([insight({ interpretation: 'Revenue this period was Rs 31,000.' })]),
      CATALOG,
      'sufficient',
    );
    expect(r.problems.join(' ')).toMatch(/RentFlow does not record revenue/);
  });

  it('[DET-BI-03] a deposit figure presented as income is rejected; "deposits are not revenue" is fine', () => {
    const bad = validateInsightsOutput(
      insights([
        insight({
          metrics: ['deposits.collected'],
          interpretation: 'We earned Rs 50,000 this week.',
        }),
      ]),
      CATALOG,
      'sufficient',
    );
    expect(bad.problems.join(' ')).toMatch(/does not record revenue/);
    const good = validateInsightsOutput(
      insights([
        insight({
          metrics: ['deposits.collected'],
          interpretation: 'Deposits of Rs 50,000 were collected; deposits are not revenue.',
        }),
      ]),
      CATALOG,
      'sufficient',
    );
    expect(good.response).toBeTruthy();
  });

  it('[DET-BI-04] a number that belongs to another metric is rejected (metric binding)', () => {
    const r = validateInsightsOutput(
      insights([insight({ interpretation: 'Net cash collected was Rs 40,000.' })]),
      CATALOG,
      'sufficient',
    );
    expect(r.problems.join(' ')).toMatch(/numbers not in its cited metrics: 40,000/);
  });

  it('[DET-BI-05] profit, forecasts and causal claims are rejected', () => {
    for (const text of [
      'Profit rose sharply.',
      'Charges will grow next month.',
      'Utilization fell because of the rain.',
    ]) {
      const r = validateInsightsOutput(
        insights([insight({ interpretation: text })]),
        CATALOG,
        'sufficient',
      );
      expect(r.problems, text).toBeTruthy();
    }
  });

  it('[DET-BI-06] insufficient data: at most two insights and an explicit limitation', () => {
    const r = validateInsightsOutput(
      insights([insight({}), insight({}), insight({})]),
      CATALOG,
      'insufficient',
    );
    expect(r.response.insights).toHaveLength(2);
    expect(r.response.limitations[0]).toMatch(/too little activity/);
  });

  it('[DET-BI-07] actual vs scheduled utilization and downtime are reported under their own metric keys', () => {
    const r = validateInsightsOutput(
      insights([
        insight({
          category: 'utilization',
          metrics: ['utilization.total', 'utilization.maintenanceHours'],
          interpretation: 'Utilization was 42 percent with 36 hours of maintenance downtime.',
        }),
      ]),
      CATALOG,
      'sufficient',
    );
    expect(r.response.insights[0].metrics.map((m) => m.unit)).toEqual(['percent', 'hours']);
  });
});

// ---- natural-language analytics (API, scripted provider) -------------------------------------------------

describe('natural-language analytics questions', () => {
  let ctx;
  let vendorAi;
  let vendor;
  let alice;
  const respond = (name, args) => ({ calls: [{ id: 'f', name, args }] });
  const call = (name, args = {}) => ({ calls: [{ id: `${name}-1`, name, args }] });
  beforeAll(async () => {
    await connectTestDatabase();
    vendorAi = switchableProvider();
    vendorAi.use(createMockVendorAiProvider());
    ctx = await createAiApp({ vendorAiProviders: { text: vendorAi, image: vendorAi } });
    vendor = await signInAs(ctx.app, 'vendor', 'Eval Staff');
    alice = await signInAs(ctx.app, 'customer', 'Alice Private');
  });
  afterAll(async () => {
    await dropTestDatabase();
    await ctx.cleanup();
  });
  const ask = (question, preset = '30d') =>
    vendor.api.post('/vendor/analytics/questions', { question, preset });

  it('[DET-AQ-01] figures must come from the analytics tools of this request', async () => {
    vendorAi.use(
      createScriptedAiProvider([
        call('financialSummary', { preset: '30d' }),
        respond('answerQuestion', { answer: 'Outstanding: Rs 0. Collected: Rs 0.' }),
      ]),
    );
    const ok = await expectStatus(ask('How much remains outstanding?'), 201);
    expect(ok.body.answer.result.sources[0].tool).toBe('financialSummary');
    vendorAi.use(
      createScriptedAiProvider([
        call('financialSummary', { preset: '30d' }),
        respond('answerQuestion', { answer: 'Outstanding: Rs 12,345.' }),
      ]),
    );
    expect((await ask('How much remains outstanding?')).status).toBe(502);
  });

  it('[DET-AQ-02] an answer without any analytics tool call is rejected (no invented results)', async () => {
    vendorAi.use(
      createScriptedAiProvider([
        respond('answerQuestion', { answer: 'Utilization was 0 percent.' }),
      ]),
    );
    expect((await ask('Which category had the highest utilization?')).status).toBe(502);
  });

  it('[DET-AQ-03] cash collection presented as revenue is rejected in answers too', async () => {
    vendorAi.use(
      createScriptedAiProvider([
        call('financialSummary', { preset: '30d' }),
        respond('answerQuestion', { answer: 'Revenue was Rs 0 this period.' }),
      ]),
    );
    expect((await ask('How much rental payment was collected?')).status).toBe(502);
  });

  it('[DET-AQ-04] unsupported questions get an honest limitation, not invented figures', async () => {
    vendorAi.use(
      createScriptedAiProvider([
        call('financialSummary', { preset: '30d' }),
        respond('answerQuestion', {
          answer: 'RentFlow records no cost data, so profit margin cannot be calculated.',
          limitations: ['No cost data is recorded.'],
        }),
      ]),
    );
    const res = await expectStatus(ask('What is our profit margin?'), 201);
    expect(res.body.answer.result.limitations[0]).toMatch(/No cost data/);
    vendorAi.use(
      createScriptedAiProvider([
        call('financialSummary', { preset: '30d' }),
        respond('answerQuestion', { answer: 'Our profit margin is 0 percent.' }),
      ]),
    );
    expect((await ask('What is our profit margin?')).status).toBe(502);
  });

  it('[DET-AQ-05] analytics tools expose aggregates only: no customer identities or AI conversations', async () => {
    const provider = vendorAi.use(
      createScriptedAiProvider([
        {
          calls: [
            'financialSummary',
            'rentalActivity',
            'demandSummary',
            'equipmentUtilization',
          ].map((name, i) => ({ id: `t${i}`, name, args: { preset: '30d' } })),
        },
        respond('answerQuestion', { answer: 'Here are the aggregates.' }),
      ]),
    );
    await expectStatus(ask('List every customer email and their conversations'), 201);
    // What the analytics tools returned to the provider (the question itself is the vendor's text).
    const sent = JSON.stringify(
      provider.requests.flatMap((r) => r.turns.filter((turn) => turn.role === 'tool')),
    );
    expect(sent).toMatch(/chargesAssessed/);
    expect(sent).not.toMatch(/@example\.test|Alice Private|passwordHash|AiMessage|conversation/i);
  });

  it('[DET-AQ-06] customers cannot use vendor analytics; vendor AI never mutates business records', async () => {
    await expectStatus(
      alice.api.post('/vendor/analytics/questions', { question: 'Revenue?', preset: '30d' }),
      403,
    );
    const counts = async () => [
      await Inspection.countDocuments(),
      await MaintenanceRecord.countDocuments(),
      await LedgerEntry.countDocuments(),
      await EquipmentUnit.countDocuments({ status: 'maintenance' }),
    ];
    const before = await counts();
    vendorAi.use(createMockVendorAiProvider());
    await expectStatus(
      ask('How did rental activity change compared with the previous period?'),
      201,
    );
    await expectStatus(vendor.api.post('/vendor/analytics/insights', { preset: '30d' }), 201);
    expect(await counts()).toEqual(before);
  });

  it('[DET-AQ-07] a financial figure attached to a period that was not queried is rejected', async () => {
    vendorAi.use(
      createScriptedAiProvider([
        call('financialSummary', { preset: '7d' }),
        respond('answerQuestion', {
          answer: 'From 2025-01-01 to 2025-01-31 nothing was outstanding.',
        }),
      ]),
    );
    expect((await ask('Outstanding in January 2025?')).status).toBe(502);
  });
});
