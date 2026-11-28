import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import InspectionAiPanel from '../src/features/vendor-ai/InspectionAiPanel.jsx';
import { inspectionDraft } from '../src/features/vendor-ai/vendorAi.api.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeAll(() => {
  // Recharts' ResponsiveContainer needs ResizeObserver, which jsdom lacks.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => resetCsrfToken());

const bodyOf = (call) => JSON.parse(call[1].body);
const RES = 'r00000000000000000000001';
const UNIT = 'u00000000000000000000001';
const allocation = {
  id: 'a1',
  unit: { id: UNIT, assetCode: 'CAM-01' },
  evidence: [
    {
      key: 'before-1.png',
      stage: 'checkout',
      url: '/api/v1/vendor/evidence/before-1.png',
      at: '2026-11-20T05:00:00Z',
    },
    {
      key: 'after-1.png',
      stage: 'return',
      url: '/api/v1/vendor/evidence/after-1.png',
      at: '2026-11-22T05:00:00Z',
    },
  ],
};
const finding = (id, over = {}) => ({
  id,
  original: {
    category: 'surface_scratch',
    area: 'Grip',
    description: 'A possible scratch on the grip.',
    evidence: ['B1', 'A1'],
    basis: 'images',
    newSinceCheckout: 'unknown',
    certainty: 'possible',
    verification: 'Check the grip under good light.',
  },
  review: {
    decision: 'pending',
    category: null,
    area: null,
    description: null,
    note: '',
    at: null,
    version: 0,
  },
  ...over,
});
const analysis = (over = {}) => ({
  id: 'an1',
  status: 'completed',
  source: 'mock',
  model: 'rentflow-vendor-mock-1',
  outdated: false,
  summary: '1 possible point to verify physically.',
  comparisonPossible: true,
  limitations: [],
  checklist: ['Inspect the body', 'Confirm accessories'],
  findings: [finding('f1')],
  evidence: [],
  createdAt: '2026-11-22T06:00:00Z',
  ...over,
});

function renderPanel(onUseDraft = vi.fn()) {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <InspectionAiPanel
            reservation={{ id: RES }}
            allocation={allocation}
            onUseDraft={onUseDraft}
          />
        ),
      },
    ],
    { initialEntries: ['/'] },
  );
  render(<RouterProvider router={router} />);
  return onUseDraft;
}

describe('AI inspection assistance', () => {
  it('requires explicit evidence selection and acknowledgement, then shows findings for review', async () => {
    let reviewed = analysis();
    const fetchMock = mockApi({
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: { body: { items: [] } },
      [`POST /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: {
        status: 201,
        body: { analysis: analysis(), replayed: false },
      },
      'POST /vendor/ai/inspection-analyses/an1/review': (init) => {
        const b = JSON.parse(init.body);
        reviewed = analysis({
          findings: [
            finding('f1', {
              review: { ...finding('f1').review, decision: b.decision, version: 1 },
            }),
          ],
        });
        return { body: { analysis: reviewed } };
      },
    });
    const onUseDraft = renderPanel();
    const run = await screen.findByRole('button', { name: 'Analyse with AI' });
    expect(run.disabled).toBe(true); // acknowledgement first
    expect(screen.getByLabelText(/Use Checkout \(before\) photo/).checked).toBe(true);
    fireEvent.click(screen.getByLabelText(/Use Return \(after\) photo/)); // deselect
    fireEvent.click(screen.getByLabelText(/Use Return \(after\) photo/)); // reselect
    fireEvent.click(screen.getByLabelText(/will be sent to the external AI provider/));
    fireEvent.click(run);
    const card = await screen.findByTestId('ai-finding');
    expect(screen.getByText('Mock test analysis — not real AI')).toBeTruthy();
    const call = callsTo(
      fetchMock,
      `POST /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`,
    )[0];
    expect(bodyOf(call)).toEqual({
      before: ['before-1.png'],
      after: ['after-1.png'],
      includeNotes: true,
      acknowledgeExternalProcessing: true,
    });
    expect(call[1].headers['Idempotency-Key']).toMatch(/[0-9a-f-]{36}/);
    expect(within(card).getByText('New since checkout: unknown')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(within(screen.getByTestId('ai-finding')).getByText('Accepted — draft')).toBeTruthy(),
    );
    expect(
      bodyOf(callsTo(fetchMock, 'POST /vendor/ai/inspection-analyses/an1/review')[0]),
    ).toMatchObject({ findingId: 'f1', decision: 'accepted', version: 0 });

    fireEvent.click(
      screen.getByRole('button', { name: /Use 1 accepted finding in the inspection form/ }),
    );
    expect(onUseDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        damageDescription: expect.stringContaining('Surface scratch (Grip)'),
      }),
    );
  });

  it('shows provider errors without blocking the normal inspection', async () => {
    mockApi({
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: { body: { items: [] } },
      [`POST /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: {
        status: 503,
        body: {
          error: {
            code: 'AI_PROVIDER_ERROR',
            message: 'The AI service is unavailable right now.',
            details: [{ retryable: true }],
          },
        },
      },
    });
    renderPanel();
    fireEvent.click(await screen.findByLabelText(/will be sent to the external AI provider/));
    fireEvent.click(screen.getByRole('button', { name: 'Analyse with AI' }));
    expect(
      await screen.findByText(
        /The AI service is unavailable right now\. The normal inspection form below still works\./,
      ),
    ).toBeTruthy();
  });

  it('lists history and flags analyses made before the evidence changed', async () => {
    mockApi({
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: {
        body: {
          items: [
            analysis({ outdated: true }),
            analysis({ id: 'an0', status: 'failed', error: { code: 'TIMEOUT' }, findings: [] }),
          ],
        },
      },
    });
    renderPanel();
    expect(await screen.findByText('Evidence changed since this analysis')).toBeTruthy();
    expect(screen.getByText(/Analysis history \(2\)/)).toBeTruthy();
  });

  it('builds the inspection draft only from accepted or edited findings', () => {
    const draft = inspectionDraft(
      analysis({
        findings: [
          finding('a', {
            review: {
              ...finding('a').review,
              decision: 'edited',
              description: 'Light scuff',
              note: 'Confirmed',
            },
          }),
          finding('b', { review: { ...finding('b').review, decision: 'dismissed' } }),
        ],
      }),
    );
    expect(draft.damageDescription).toBe('Surface scratch (Grip): Light scuff');
    expect(draft.notes).toBe('Confirmed');
    expect(draft.checklist).toEqual([
      { item: 'Inspect the body', passed: false, note: '' },
      { item: 'Confirm accessories', passed: false, note: '' },
    ]);
  });
});

// ---- maintenance intelligence ------------------------------------------------------

const unitView = (over = {}) => ({
  unit: { id: 'u1', assetCode: 'CAM-07', status: 'available' },
  equipment: { id: 'e1', name: 'Sony A7 IV', slug: 'sony-a7-iv' },
  classification: 'high_priority_review',
  dataSufficiency: 'adequate',
  reasons: [
    {
      code: 'repeated_failed_inspections',
      level: 'high_priority_review',
      text: '2 failed inspections in the last 90 days.',
      values: { recentFailures: 2 },
    },
  ],
  indicators: {
    rentalCount: 12,
    recordedRentalHours: 300,
    lastCompletedMaintenanceAt: null,
    daysSinceLastMaintenance: null,
    rentalsSinceLastMaintenance: 12,
    rentalHoursSinceLastMaintenance: 300,
    sinceBasis: 'all_recorded_history',
    inspectionCount: 5,
    failedInspections: 2,
    recentFailedInspections: 2,
    repeatedConditionIssues: 1,
    maintenanceIncidents: 0,
    recentMaintenanceIncidents: 0,
    maintenanceDowntimeHours: 0,
    maintenanceCategories: 'not_recorded',
    outstandingMaintenance: null,
    upcomingReservations: [
      { id: 'r9', reference: 'RF-ABC234', startAt: '2026-12-01T05:00:00Z', status: 'confirmed' },
    ],
  },
  history: { inspections: [], maintenance: [] },
  ...over,
});

describe('maintenance intelligence', () => {
  it('shows classification counts, reasons and indicators, and requests an AI explanation', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/maintenance/intelligence': {
        body: {
          thresholds: { failedInspectionsForHighPriority: 2, recentWindowDays: 90 },
          counts: {
            maintenance_required: 0,
            high_priority_review: 1,
            review_recommended: 0,
            normal: 3,
          },
          units: [unitView()],
          total: 4,
        },
      },
      'GET /vendor/maintenance/intelligence/u1': {
        body: { thresholds: {}, unit: unitView(), analyses: [] },
      },
      'POST /vendor/maintenance/intelligence/u1/analyse': {
        status: 201,
        body: {
          analysis: {
            id: 'm1',
            source: 'mock',
            model: 'm',
            generatedAt: '2026-11-26T05:00:00Z',
            result: {
              summary: '1 unit(s) reviewed from recorded indicators.',
              units: [
                {
                  unit: { id: 'u1' },
                  reviewExplanation: [
                    {
                      reasonCode: 'repeated_failed_inspections',
                      explanation: '2 failed inspections in the last 90 days.',
                    },
                  ],
                  priorities: [{ level: 'soon', action: 'Inspect before the next rental.' }],
                  operationalRisks: [
                    { description: 'Upcoming reservation RF-ABC234 uses this unit.' },
                  ],
                  insufficientData: false,
                },
              ],
              limitations: [
                'Review thresholds are operational rules, not validated failure predictions.',
              ],
            },
          },
        },
      },
    });
    renderApp('/vendor/maintenance?tab=health');
    const counts = await screen.findByRole(
      'list',
      { name: 'Review classification counts' },
      { timeout: 5000 },
    );
    expect(within(counts).getByText('High-priority review')).toBeTruthy();
    const row = screen.getByTestId('health-CAM-07');
    expect(within(row).getByText('2 failed inspections in the last 90 days.')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Indicators' }));
    expect(await screen.findByText('Not recorded (free-text faults)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Explain with AI' }));
    const interpretation = await screen.findByLabelText('AI maintenance interpretation');
    expect(within(interpretation).getByText('Inspect before the next rental.')).toBeTruthy();
    expect(within(interpretation).getByText(/Mock test interpretation — not real AI/)).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /vendor/maintenance/intelligence/u1/analyse')).toHaveLength(1);
  });
});

// ---- analytics ---------------------------------------------------------------------

const zeroCmp = { previous: 0, delta: 0, percent: null };
function overview({ empty = false } = {}) {
  const trend = [
    {
      date: '2026-11-01',
      chargesAssessed: empty ? 0 : 12000,
      cashCollected: empty ? 0 : 8000,
      depositsCollected: empty ? 0 : 20000,
    },
    { date: '2026-11-02', chargesAssessed: 0, cashCollected: 0, depositsCollected: 0 },
  ];
  return {
    period: {
      from: '2026-11-01',
      to: '2026-11-02',
      days: 2,
      previous: { from: '2026-10-30', to: '2026-10-31' },
    },
    kpis: {
      netChargesAssessed: {
        value: empty ? 0 : 12000,
        comparison: empty ? zeroCmp : { previous: 10000, delta: 2000, percent: 20 },
      },
      netCashCollected: { value: empty ? 0 : 8000, comparison: zeroCmp },
      outstandingReceivables: { value: empty ? 0 : 4000, comparison: zeroCmp },
      depositsHeld: { value: empty ? 0 : 20000, comparison: null },
      reservationsCreated: { value: empty ? 0 : 3, comparison: zeroCmp },
      completedRentals: { value: empty ? 0 : 1, comparison: zeroCmp },
      utilizationPercent: { value: empty ? null : 25.5, comparison: null },
      activeWaitlist: { value: 0, comparison: null },
    },
    financial: {
      chargesAssessed: {
        rental: 10000,
        extensions: 2000,
        lateFees: 0,
        damage: 0,
        missingAccessories: 0,
        adjustmentCharges: 0,
        adjustmentCredits: 0,
        net: 12000,
      },
      collections: {
        paymentsReceived: 8000,
        refundsPaid: 0,
        netCashCollected: 8000,
        settledFromDeposits: 0,
      },
      deposits: { collected: 20000, refunded: 0, appliedToCharges: 0 },
      snapshotAtPeriodEnd: {
        outstandingReceivables: 4000,
        reservationsWithBalance: 1,
        customerCreditBalances: 0,
        depositsHeld: 20000,
      },
      comparison: {},
      trend,
    },
    rentals: {
      activity: {
        created: 3,
        confirmed: 2,
        cancelled: 1,
        rejected: 0,
        completed: 1,
        missedPickups: 0,
        extensions: 1,
        averageActualHours: 48,
      },
      comparison: {
        created: zeroCmp,
        confirmed: zeroCmp,
        cancelled: zeroCmp,
        completed: zeroCmp,
        missedPickups: zeroCmp,
        extensions: zeroCmp,
      },
      rates: { cancellationRate: 33.3, extensionRate: 100 },
      createdStatusBreakdown: { completed: 1, cancelled: 1, confirmed: 1 },
      snapshotNow: { pending: 0, upcoming: 1, active: 0, overdue: 0, awaitingInspection: 0 },
      trend: [{ date: '2026-11-01', created: 3 }],
    },
    utilization: {
      methodology: 'Utilization = checked-out hours ÷ in-service hours.',
      capacityNote: 'Estimate.',
      total: { utilizationPercent: 25.5 },
      byCategory: [
        {
          category: { slug: 'cameras', name: 'Cameras' },
          utilizationPercent: 25.5,
          scheduledOccupancyPercent: 10,
        },
      ],
      byEquipment: [
        {
          equipment: { id: 'e1', name: 'Sony A7 IV' },
          units: 2,
          checkouts: 3,
          checkedOutHours: 24,
          availableServiceHours: 94,
          maintenanceDowntimeHours: 0,
          utilizationPercent: 25.5,
        },
      ],
      frequentlyRented: [],
      underutilized: [],
    },
    demand: {
      waitlist: {
        entriesCreated: 0,
        activeNow: 0,
        fulfilled: 0,
        expired: 0,
        byEquipment: [],
        note: 'A waitlist notification is not a rental.',
      },
      mostRequested: [],
      customers: {
        newAccounts: 1,
        rentingCustomers: 2,
        returningRenters: 1,
        customersWithRepeatBookings: 0,
      },
    },
  };
}

describe('analytics area', () => {
  it('renders labelled financial metrics, charts with data tables, and keeps deposits out of revenue', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/analytics/overview': { body: overview() },
      'GET /vendor/analytics/insights': { body: { items: [] } },
      'GET /catalog/categories': { body: { items: [{ slug: 'cameras', name: 'Cameras' }] } },
    });
    renderApp('/vendor/analytics');
    expect(
      (await screen.findByTestId('kpi-Net charges assessed', {}, { timeout: 5000 })).textContent,
    ).toMatch(/12,000/);
    expect(screen.getByTestId('kpi-Deposits held').textContent).toMatch(/20,000/);
    expect(screen.getByText('Refundable — never revenue.')).toBeTruthy();
    expect(screen.getByText(/\+.*2,000 vs previous/)).toBeTruthy();
    // Phase 9E: sections are tabs; the daily chart lives under Financials.
    fireEvent.click(screen.getByRole('tab', { name: 'Financials' }));
    expect(await screen.findByLabelText('Security deposits')).toBeTruthy();
    const figure = screen.getByRole('figure', {
      name: 'Charges assessed and cash collected per day',
    });
    // The data alternative exists before it is shown (for screen readers) …
    expect(within(figure).getByRole('table', { hidden: true })).toBeTruthy();
    fireEvent.click(within(figure).getByRole('button', { name: 'Show data table' }));
    expect(
      within(figure).getByRole('table', { name: 'Charges assessed and cash collected per day' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Utilization' }));
    expect((await screen.findAllByText('Utilization by category')).length).toBeGreaterThan(0);
  });

  it('changes the reporting period, including a custom range', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/analytics/overview': { body: overview() },
      'GET /vendor/analytics/insights': { body: { items: [] } },
    });
    const { router } = renderApp('/vendor/analytics');
    await screen.findByTestId('kpi-Net charges assessed', {}, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Reporting period'), {
      target: { value: 'custom' },
    });
    expect(await screen.findByText('Choose both dates for a custom range.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-10-31' } });
    await waitFor(() => {
      const last = new URL(callsTo(fetchMock, 'GET /vendor/analytics/overview').at(-1)[0])
        .searchParams;
      expect(Object.fromEntries(last)).toMatchObject({
        preset: 'custom',
        from: '2026-10-01',
        to: '2026-10-31',
      });
    });
    expect(router.state.location.search).toContain('from=2026-10-01');
  });

  it('shows empty states instead of decorative charts', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/analytics/overview': { body: overview({ empty: true }) },
      'GET /vendor/analytics/insights': { body: { items: [] } },
    });
    renderApp('/vendor/analytics');
    expect(
      await screen.findByText('No activity in this period.', {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.getByTestId('kpi-Utilization').textContent).toBe('—');
  });

  it('generates AI insights, labels them, and marks historical snapshots', async () => {
    let items = [];
    const insight = (outdated) => ({
      id: 'i1',
      type: 'business_insights',
      period: { from: '2026-10-28', to: '2026-11-26', preset: '30d' },
      source: 'mock',
      model: 'm',
      generatedAt: '2026-11-26T05:00:00Z',
      outdated,
      result: {
        overview: 'Net charges assessed in this period were Rs 12,000.',
        dataSufficiency: 'insufficient',
        limitations: ['There is too little activity in this period for meaningful conclusions.'],
        insights: [
          {
            title: 'Outstanding balances to follow up',
            metrics: [
              {
                key: 'receivables.outstanding',
                label: 'Outstanding receivables (period end)',
                value: 4000,
                unit: 'PKR',
              },
            ],
            interpretation: 'Rs 4,000 is outstanding.',
            suggestedAction: 'Review the settlement queue.',
            limitations: '',
            action: {
              type: 'settlement_queue',
              label: 'Rentals to settle',
              path: '/vendor/reservations?queue=settlement',
            },
          },
        ],
      },
    });
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/analytics/overview': { body: overview() },
      'GET /vendor/analytics/insights': () => ({ body: { items } }),
      'POST /vendor/analytics/insights': () => {
        items = [insight(true)];
        return { status: 201, body: { insight: insight(false) } };
      },
      'POST /vendor/analytics/questions': {
        status: 201,
        body: {
          answer: {
            source: 'mock',
            result: {
              answer: 'Outstanding receivables: Rs 4,000.',
              limitations: [],
              actions: [],
              sources: [{ tool: 'financialSummary' }],
            },
          },
        },
      },
    });
    renderApp('/vendor/analytics');
    expect(
      await screen.findByText('No insights generated yet.', {}, { timeout: 5000 }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Generate insights for this period' }));
    const article = await screen.findByLabelText('Latest insights');
    expect(
      within(article).getByText('Mock test insights — not real AI', { exact: false }),
    ).toBeTruthy();
    expect(within(article).getByText('Historical snapshot — data has changed since')).toBeTruthy();
    expect(
      within(article).getByRole('link', { name: 'Rentals to settle' }).getAttribute('href'),
    ).toBe('/vendor/reservations?queue=settlement');
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/analytics/insights')[0])).toEqual({
      preset: '30d',
    });

    fireEvent.change(screen.getByLabelText('Ask about this period'), {
      target: { value: 'How much money is outstanding?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const answer = await screen.findByLabelText('Analytics answer');
    expect(within(answer).getByText('Outstanding receivables: Rs 4,000.')).toBeTruthy();
    expect(within(answer).getByText(/Data used: Financial summary/)).toBeTruthy();
  });

  it('AI failure leaves the deterministic analytics visible', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/analytics/overview': { body: overview() },
      'GET /vendor/analytics/insights': { body: { items: [] } },
      'POST /vendor/analytics/insights': {
        status: 503,
        body: {
          error: { code: 'AI_PROVIDER_ERROR', message: 'The AI service is unavailable right now.' },
        },
      },
    });
    renderApp('/vendor/analytics');
    await screen.findByTestId('kpi-Net charges assessed', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Generate insights for this period' }));
    expect(await screen.findByText(/The figures above are unaffected/)).toBeTruthy();
    expect(screen.getByTestId('kpi-Net charges assessed').textContent).toMatch(/12,000/);
  });
});
