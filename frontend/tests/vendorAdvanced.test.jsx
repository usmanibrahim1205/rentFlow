import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import InspectionAiPanel from '../src/features/vendor-ai/InspectionAiPanel.jsx';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp, renderWithRouter } from './renderApp.jsx';

/** Phase 9E: advanced vendor interfaces — AI authority, honesty of states, analytics, automation. */

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => resetCsrfToken());

const bodyOf = (call) => JSON.parse(call[1].body);
const pagination = (total) => ({ page: 1, limit: 20, total, totalPages: total ? 1 : 0 });
const provider = (state) => ({ provider: state, model: null, state, detail: `${state} detail` });
const vendorStatus = (state) => ({
  body: {
    text: provider(state),
    image: provider(state),
    limits: {
      imagePerMinute: 3,
      imagePerDay: 20,
      textPerMinute: 6,
      textPerDay: 60,
      maxImages: 4,
      maxImageBytes: 1,
      maxPayloadBytes: 1,
    },
  },
});

// ---- AI inspection --------------------------------------------------------------------

const RES = 'r00000000000000000000001';
const UNIT = 'u00000000000000000000001';
const allocation = {
  id: 'a1',
  itemIndex: 0,
  unit: { id: UNIT, assetCode: 'CAM-01' },
  outgoingCondition: { grade: 'good', notes: 'Light scuff on base', accessories: [] },
  returnNotes: 'Returned in bag',
  customerReportedIssues: '',
  missingAccessories: [],
  evidence: [
    {
      key: 'b.png',
      stage: 'checkout',
      url: '/api/v1/vendor/evidence/b.png',
      at: '2026-11-20T05:00:00Z',
    },
    {
      key: 'a.png',
      stage: 'return',
      url: '/api/v1/vendor/evidence/a.png',
      at: '2026-11-22T05:00:00Z',
    },
  ],
};
const reservation = {
  id: RES,
  reference: 'RF-ABC234',
  items: [{ equipment: { name: 'Sony A7 IV' } }],
};
const finding = {
  id: 'f1',
  original: {
    category: 'dent',
    area: 'Top plate',
    description: 'A possible dent on the top plate.',
    evidence: ['B1', 'A1'],
    newSinceCheckout: 'yes',
    certainty: 'possible',
    verification: 'Feel the top plate for a dent.',
  },
  review: { decision: 'pending', note: '', at: null, version: 0 },
};
const analysis = (over = {}) => ({
  id: 'an1',
  status: 'completed',
  source: 'mock',
  model: 'rentflow-vendor-mock-1',
  outdated: false,
  summary: 'One possible difference to verify.',
  comparisonPossible: true,
  limitations: ['Lighting differs between the photos.'],
  checklist: ['Check the top plate'],
  findings: [finding],
  evidence: [
    { ref: 'B1', key: 'b.png', stage: 'checkout', url: '/api/v1/vendor/evidence/b.png' },
    { ref: 'A1', key: 'a.png', stage: 'return', url: '/api/v1/vendor/evidence/a.png' },
  ],
  createdAt: '2026-11-22T06:00:00Z',
  ...over,
});

function renderPanel(onUseDraft = vi.fn()) {
  renderWithRouter(
    <InspectionAiPanel reservation={reservation} allocation={allocation} onUseDraft={onUseDraft} />,
  );
  return onUseDraft;
}

describe('AI inspection assistance (9E)', () => {
  it('shows the context and a before/after comparison, and never analyses on load', async () => {
    const fetchMock = mockApi({
      'GET /vendor/ai/vendor-status': vendorStatus('mock'),
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: { body: { items: [] } },
    });
    renderPanel();
    const panel = await screen.findByRole('region', {
      name: 'AI inspection assistance for CAM-01',
    });
    expect(within(panel).getByText(/RF-ABC234 · Sony A7 IV · Unit CAM-01/)).toBeTruthy();
    const comparison = within(panel).getByRole('group', { name: 'Evidence comparison' });
    expect(within(comparison).getByText('Before — at checkout')).toBeTruthy();
    expect(within(comparison).getByText('After — at return or inspection')).toBeTruthy();
    expect(within(panel).getByText('Light scuff on base')).toBeTruthy();
    expect(
      within(panel).getByText(/Will be analysed: 1 before photo, 1 after photo, condition notes/),
    ).toBeTruthy();
    // Deselecting the after photo changes what would be sent; still nothing is sent.
    fireEvent.click(within(panel).getByLabelText(/Use Return \(after\) photo/));
    expect(within(panel).getByText(/0 after photos/)).toBeTruthy();
    await waitFor(() =>
      expect(
        callsTo(fetchMock, `GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`),
      ).toHaveLength(1),
    );
    expect(
      callsTo(fetchMock, `POST /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`),
    ).toHaveLength(0);
  });

  it('explains a disabled provider and keeps the request button off', async () => {
    mockApi({
      'GET /vendor/ai/vendor-status': vendorStatus('disabled'),
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: { body: { items: [] } },
    });
    renderPanel();
    expect(await screen.findByText(/AI assistance is turned off for this shop/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/will be sent to the external AI provider/));
    expect(screen.getByRole('button', { name: 'Analyse with AI' }).disabled).toBe(true);
  });

  it('presents findings as potential issues for physical verification and keeps review a draft', async () => {
    let current = analysis();
    const fetchMock = mockApi({
      'GET /vendor/ai/vendor-status': vendorStatus('mock'),
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: () => ({
        body: { items: [current] },
      }),
      'POST /vendor/ai/inspection-analyses/an1/review': (init) => {
        const b = JSON.parse(init.body);
        current = analysis({
          findings: [
            {
              ...finding,
              review: {
                ...finding.review,
                decision: b.decision,
                at: '2026-11-22T07:00:00Z',
                version: 1,
              },
            },
          ],
        });
        return { body: { analysis: current } };
      },
    });
    const onUseDraft = renderPanel();
    const block = await screen.findByRole('region', { name: 'AI inspection suggestions' });
    expect(within(block).getByText('Mock test analysis — not real AI')).toBeTruthy();
    const card = within(block).getByTestId('ai-finding');
    expect(within(card).getByText('Potential issue')).toBeTruthy();
    expect(within(card).getByText(/Physical verification required/)).toBeTruthy();
    expect(within(card).getByText('Not reviewed')).toBeTruthy();
    expect(within(block).getByText('Lighting differs between the photos.')).toBeTruthy();
    expect(within(block).getByRole('img', { name: /B1: Checkout \(before\) photo/ })).toBeTruthy();
    // No numerical confidence is ever shown.
    expect(block.textContent).not.toMatch(/\d+\s?%/);

    fireEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
    expect(await within(screen.getByTestId('ai-finding')).findByText('Dismissed')).toBeTruthy();
    expect(within(screen.getByTestId('ai-finding')).getByText(/Reviewed/)).toBeTruthy();
    expect(
      bodyOf(callsTo(fetchMock, 'POST /vendor/ai/inspection-analyses/an1/review')[0]),
    ).toMatchObject({
      decision: 'dismissed',
    });
    // A dismissed finding is not carried into the draft; nothing else is posted.
    fireEvent.click(screen.getByRole('button', { name: /Use 0 accepted findings/ }));
    expect(onUseDraft).toHaveBeenCalledWith(expect.objectContaining({ damageDescription: '' }));
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
  });

  it('marks an inconclusive comparison', async () => {
    mockApi({
      'GET /vendor/ai/vendor-status': vendorStatus('mock'),
      [`GET /vendor/reservations/${RES}/units/${UNIT}/ai-analyses`]: {
        body: { items: [analysis({ comparisonPossible: false, findings: [] })] },
      },
    });
    renderPanel();
    expect(await screen.findByText(/Comparison inconclusive/)).toBeTruthy();
    expect(screen.getByText(/No potential issues were suggested/)).toBeTruthy();
  });
});

// ---- maintenance ----------------------------------------------------------------------

describe('maintenance (9E)', () => {
  const record = {
    id: 'm1',
    unit: { id: 'u1', assetCode: 'CAM-001', status: 'maintenance', conditionGrade: 'fair' },
    equipment: { id: 'e1', name: 'Sony A7 IV', slug: 'sony-a7-iv' },
    source: { type: 'inspection', reservation: RES, inspection: 'i1' },
    fault: 'Sensor dead',
    status: 'in_progress',
    notes: [{ text: 'Sent to service desk', at: '2026-11-21T05:00:00Z' }],
    estimatedCost: 5000,
    actualCost: null,
    openedAt: '2026-11-20T05:00:00Z',
    startedAt: '2026-11-21T05:00:00Z',
    completedAt: null,
    outcome: null,
    verification: null,
  };

  it('filters by the backend statuses and shows the record with its permitted actions', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/maintenance': { body: { items: [record], pagination: pagination(1) } },
    });
    renderApp('/vendor/maintenance');
    const table = await screen.findByRole('table', { name: 'Maintenance records' });
    const row = within(table).getByRole('row', { name: /CAM-001/ });
    expect(within(row).getByText('In progress')).toBeTruthy();
    expect(within(row).getByText(/est\. Rs\s?5,000/)).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Reservation' }).getAttribute('href')).toBe(
      `/vendor/reservations/${RES}`,
    );
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'in_progress' } });
    await waitFor(() =>
      expect(String(callsTo(fetchMock, 'GET /vendor/maintenance').at(-1)[0])).toMatch(
        /status=in_progress/,
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Manage CAM-001' }));
    const drawer = screen.getByRole('dialog', { name: 'Maintenance · CAM-001' });
    expect(within(drawer).getByText('Sent to service desk')).toBeTruthy();
    // In progress: no "Start work"; completion stays explicit and warns about flagged bookings.
    expect(within(drawer).queryByRole('button', { name: 'Start work' })).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Complete…' }));
    expect(within(drawer).getByText(/does not resolve flagged reservations/)).toBeTruthy();
  });

  it('opens the fault report from a unit link without submitting anything', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/maintenance': { body: { items: [], pagination: pagination(0) } },
    });
    renderApp('/vendor/maintenance?unit=u123');
    const dialog = await screen.findByRole('dialog', { name: 'Report a fault' });
    expect(within(dialog).getByLabelText('Unit id').value).toBe('u123');
    expect(within(dialog).getByText(/never cancelled automatically/)).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /vendor/maintenance')).toHaveLength(0);
  });

  it('keeps unknown indicators unknown and separates AI interpretation from recorded facts', async () => {
    const unit = {
      unit: { id: 'u1', assetCode: 'CAM-07', status: 'available' },
      equipment: { id: 'e1', name: 'Sony A7 IV' },
      classification: 'review_recommended',
      dataSufficiency: 'limited',
      reasons: [{ code: 'rentals_since_maintenance', text: '15 rentals since maintenance.' }],
      indicators: {
        rentalCount: 15,
        recordedRentalHours: null,
        lastCompletedMaintenanceAt: null,
        daysSinceLastMaintenance: null,
        rentalsSinceLastMaintenance: 15,
        sinceBasis: 'all_recorded_history',
        failedInspections: 0,
        recentFailedInspections: 0,
        repeatedConditionIssues: 0,
        maintenanceIncidents: 0,
        recentMaintenanceIncidents: 0,
        maintenanceDowntimeHours: 0,
        maintenanceCategories: 'not_recorded',
        outstandingMaintenance: null,
        upcomingReservations: [],
      },
      history: { inspections: [], maintenance: [] },
    };
    mockApi({
      ...signedInVendor,
      'GET /vendor/ai/vendor-status': vendorStatus('disabled'),
      'GET /vendor/maintenance/intelligence': {
        body: {
          thresholds: { failedInspectionsForHighPriority: 2, recentWindowDays: 90 },
          counts: {
            maintenance_required: 0,
            high_priority_review: 0,
            review_recommended: 1,
            normal: 0,
          },
          units: [unit],
        },
      },
      'GET /vendor/maintenance/intelligence/u1': { body: { unit, analyses: [] } },
    });
    renderApp('/vendor/maintenance?tab=health');
    const row = await screen.findByTestId('health-CAM-07', {}, { timeout: 5000 });
    expect(within(row).getByText('Limited history')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Indicators' }));
    const drawer = screen.getByRole('dialog', { name: 'Equipment health · CAM-07' });
    expect(await within(drawer).findByText('Recorded indicators')).toBeTruthy();
    expect(within(drawer).getAllByText('Unknown').length).toBeGreaterThan(0);
    // AI is switched off: explained, the button is disabled, the indicators remain.
    expect(await within(drawer).findByText(/AI assistance is turned off/)).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: 'Explain with AI' }).disabled).toBe(true);
  });
});

// ---- analytics ------------------------------------------------------------------------

const cmp = { previous: 0, delta: 0, percent: null };
function overview() {
  return {
    period: {
      from: '2026-11-01',
      to: '2026-11-30',
      days: 30,
      previous: { from: '2026-10-02', to: '2026-10-31' },
    },
    kpis: {
      netChargesAssessed: { value: 12000, comparison: cmp },
      netCashCollected: { value: 8000, comparison: cmp },
      outstandingReceivables: { value: 4000, comparison: cmp },
      depositsHeld: { value: 20000, comparison: null },
      reservationsCreated: { value: 3, comparison: cmp },
      completedRentals: { value: 1, comparison: cmp },
      utilizationPercent: { value: 25, comparison: null },
      activeWaitlist: { value: 2, comparison: null },
    },
    financial: {
      chargesAssessed: {
        rental: 10000,
        extensions: 1500,
        lateFees: 500,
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
      trend: [{ date: '2026-11-01', chargesAssessed: 12000, cashCollected: 8000 }],
    },
    rentals: {
      activity: {
        created: 3,
        confirmed: 2,
        rejected: 0,
        cancelled: 1,
        expired: 0,
        checkedOut: 1,
        completed: 1,
        missedPickups: 0,
        extensions: 1,
        reservationsExtended: 1,
        averageBookedHours: 24,
        averageActualHours: 26,
        averageRentalChargeAtCheckout: 10000,
      },
      comparison: {
        created: cmp,
        confirmed: cmp,
        cancelled: cmp,
        completed: cmp,
        checkedOut: cmp,
        missedPickups: cmp,
        extensions: cmp,
      },
      rates: { cancellationRate: 33.3, rejectionRate: 0, extensionRate: 100 },
      createdStatusBreakdown: { completed: 1, cancelled: 1, confirmed: 1 },
      snapshotNow: {
        pending: 0,
        upcoming: 1,
        active: 0,
        overdue: 0,
        awaitingInspection: 0,
        at: '2026-11-30T05:00:00Z',
      },
      trend: [{ date: '2026-11-01', created: 3 }],
    },
    utilization: {
      methodology: 'Utilization = checked-out hours ÷ in-service hours.',
      capacityNote: 'Capacity starts when a unit was added.',
      capacityIsEstimate: true,
      total: {
        utilizationPercent: 25,
        checkedOutHours: 24,
        availableServiceHours: 96,
        maintenanceDowntimeHours: 12,
        scheduledOccupancyPercent: null,
      },
      byCategory: [
        {
          category: { slug: 'cameras', name: 'Cameras' },
          utilizationPercent: 25,
          scheduledOccupancyPercent: 10,
        },
        {
          category: { slug: 'drones', name: 'Drones' },
          utilizationPercent: null,
          scheduledOccupancyPercent: null,
        },
      ],
      byEquipment: [
        {
          equipment: { id: 'e1', name: 'Sony A7 IV' },
          units: 1,
          checkouts: 1,
          checkedOutHours: 24,
          availableServiceHours: 96,
          maintenanceDowntimeHours: 12,
          utilizationPercent: 25,
          scheduledOccupancyPercent: 10,
        },
      ],
      underutilized: [],
    },
    demand: {
      waitlist: {
        entriesCreated: 2,
        activeNow: 2,
        fulfilled: 0,
        expired: 0,
        cancelled: 0,
        fulfilmentRate: null,
        byEquipment: [],
        note: 'A waitlist notification is not a rental.',
      },
      mostRequested: [],
      customers: {
        newAccounts: 1,
        rentingCustomers: 2,
        firstTimeRenters: 1,
        returningRenters: 1,
        customersWithRepeatBookings: 0,
      },
    },
  };
}
const analyticsApi = (extra = {}) => ({
  ...signedInVendor,
  'GET /vendor/ai/vendor-status': vendorStatus('mock'),
  'GET /vendor/analytics/overview': { body: overview() },
  'GET /vendor/analytics/insights': { body: { items: [] } },
  ...extra,
});

describe('analytics (9E)', () => {
  it('states the period, keeps deposits apart from charges and never shows unknown utilization as 0%', async () => {
    mockApi(analyticsApi());
    renderApp('/vendor/analytics?tab=financial');
    expect(
      (await screen.findAllByText(/1 Nov 2026 – 30 Nov 2026/, {}, { timeout: 5000 })).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/Pakistan business dates \(Asia\/Karachi\)/)).toBeTruthy();
    const charges = screen.getByRole('region', { name: 'Charges assessed' });
    expect(within(charges).getByText('Net charges assessed').nextSibling.textContent).toMatch(
      /12,000/,
    );
    expect(charges.textContent).not.toMatch(/Deposit/);
    const deposits = screen.getByLabelText('Security deposits');
    expect(deposits.textContent).toMatch(/Deposits held at period end\s*Rs\s?20,000/);
    expect(screen.getByRole('region', { name: 'Balances at period end' }).textContent).toMatch(
      /not revenue/,
    );
    expect(screen.queryByText(/profit/i, { selector: 'dt' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Utilization' }));
    expect(await screen.findByText(/Not measurable.*Drones/)).toBeTruthy();
    const figure = screen.getByRole('figure', { name: 'Utilization by category' });
    const hidden = within(figure).getByRole('table', { hidden: true });
    expect(within(hidden).queryByText('Drones')).toBeNull();
    expect(screen.getByTestId('kpi-Scheduled occupancy').textContent).toBe('—');
  }, 20_000);

  it('rejects a reversed custom range without requesting it', async () => {
    const fetchMock = mockApi(analyticsApi());
    renderApp('/vendor/analytics?preset=custom&from=2026-11-10&to=2026-11-01');
    expect(
      await screen.findByText(
        'The start date must be on or before the end date.',
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(callsTo(fetchMock, 'GET /vendor/analytics/overview')).toHaveLength(0);
  });

  it('shows server range errors as invalid-range feedback', async () => {
    mockApi(
      analyticsApi({
        'GET /vendor/analytics/overview': {
          status: 422,
          body: { error: { code: 'VALIDATION_ERROR', message: 'The range is too long.' } },
        },
      }),
    );
    renderApp('/vendor/analytics?preset=custom&from=2024-01-01&to=2026-11-01');
    expect(
      await screen.findByText(
        /The range is too long\. Ranges can cover at most 366 days/,
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
  });

  it('separates period activity from the current snapshot', async () => {
    mockApi(analyticsApi());
    renderApp('/vendor/analytics?tab=rentals');
    expect(await screen.findByText(/Counts overlap/, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Right now' })).toBeTruthy();
    expect(
      screen.getByRole('table', { name: 'Current status of reservations created in this period' }),
    ).toBeTruthy();
  });

  it('labels an insight for a different period and offers starter questions without sending them', async () => {
    const insight = {
      id: 'i1',
      period: { from: '2026-10-01', to: '2026-10-07', preset: 'custom' },
      source: 'mock',
      model: 'm',
      generatedAt: '2026-10-08T05:00:00Z',
      outdated: false,
      result: {
        overview: 'Quiet week.',
        limitations: [],
        insights: [
          {
            title: 'Low activity',
            category: 'rentals',
            metrics: [
              { key: 'rentals.created', label: 'Reservations created', value: 1, unit: 'count' },
            ],
            interpretation: 'One reservation was created.',
            suggestedAction: 'Review the catalogue.',
            limitations: '',
            action: null,
          },
        ],
      },
    };
    const fetchMock = mockApi(
      analyticsApi({ 'GET /vendor/analytics/insights': { body: { items: [insight] } } }),
    );
    renderApp('/vendor/analytics');
    const record = await screen.findByLabelText('Latest insights', {}, { timeout: 5000 });
    expect(within(record).getByText('Describes a different period')).toBeTruthy();
    expect(within(record).getByText(/Reporting period: 1 Oct 2026 – 7 Oct 2026/)).toBeTruthy();
    expect(within(record).getByText('Verified figures')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'How much remains outstanding?' }));
    expect(screen.getByLabelText('Ask about this period').value).toBe(
      'How much remains outstanding?',
    );
    expect(callsTo(fetchMock, 'POST /vendor/analytics/questions')).toHaveLength(0);
  });

  it('labels insufficient-data answers', async () => {
    mockApi(
      analyticsApi({
        'POST /vendor/analytics/questions': {
          status: 201,
          body: {
            answer: {
              source: 'mock',
              result: {
                answer: 'There is not enough data to answer.',
                insufficientData: true,
                limitations: ['Only one reservation in the period.'],
                actions: [],
                sources: [{ tool: 'rentalActivity' }],
              },
            },
          },
        },
      }),
    );
    renderApp('/vendor/analytics');
    fireEvent.change(await screen.findByLabelText('Ask about this period', {}, { timeout: 5000 }), {
      target: { value: 'How did rentals change?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const answer = await screen.findByLabelText('Analytics answer');
    expect(within(answer).getByText('Insufficient data for a firm answer')).toBeTruthy();
    expect(
      within(answer).getByText(/Data used: Rental activity · period 1 Nov 2026 – 30 Nov 2026/),
    ).toBeTruthy();
  });
});

// ---- automation ------------------------------------------------------------------------

describe('automation (9E)', () => {
  const status = {
    worker: { enabled: true, intervalSeconds: 5 },
    deliveryOwner: 'n8n',
    providers: {
      email: {
        provider: 'resend',
        state: 'configured',
        detail: 'Configured — live delivery not verified.',
      },
      whatsapp: {
        provider: 'waha',
        state: 'configured',
        detail: 'Configured — no verified account.',
      },
      inApp: { provider: 'rentflow', state: 'active', detail: 'Stored in RentFlow.' },
    },
    n8n: { state: 'configured', detail: 'RentFlow cannot see whether n8n is running.' },
    jobs: { delivered: 2, uncertain: 1 },
    failedEvents: 0,
    capturedMessages: 0,
  };
  const job = (over) => ({
    id: 'j1',
    template: 'pickup_reminder',
    channel: 'whatsapp',
    status: 'delivered',
    recipient: { id: 'c1', name: 'Casey', address: '+92•••••••567' },
    reservation: 'r1',
    reference: 'RF-ABC234',
    mechanism: 'n8n',
    deliveryLabel: 'captured',
    attemptCount: 1,
    maxAttempts: 6,
    attempts: [
      { number: 1, owner: 'n8n', startedAt: '2026-11-25T05:00:00Z', outcome: 'delivered' },
    ],
    canRetry: false,
    manualRetries: [],
    createdAt: '2026-11-25T05:00:00Z',
    ...over,
  });

  it('never presents configured providers as connected or captured jobs as delivered', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/jobs': {
        body: {
          items: [
            job(),
            job({ id: 'j2', deliveryLabel: 'unverified' }),
            job({
              id: 'j3',
              status: 'uncertain',
              deliveryLabel: 'uncertain',
              canRetry: true,
              retryRequiresConfirmation: true,
            }),
          ],
          pagination: pagination(3),
        },
      },
    });
    renderApp('/vendor/automation');
    // The status block shows a same-size skeleton first (no layout shift); wait for the data.
    const whatsapp = await screen.findByTestId('provider-WhatsApp', {}, { timeout: 5000 });
    expect(within(whatsapp).getByText('Configured (not verified)')).toBeTruthy();
    const region = screen.getByRole('region', { name: 'Integration status' });
    expect(region.textContent).not.toMatch(/connected/i);
    expect(region.textContent).toMatch(/Processing a job does not prove a message arrived/);
    const rows = await screen.findAllByTestId('job');
    expect(within(rows[0]).getByText('Recorded — not sent')).toBeTruthy();
    expect(within(rows[1]).getByText('Handed over — not verified')).toBeTruthy();
    expect(within(rows[2]).getByText('Uncertain')).toBeTruthy();
    expect(within(rows[2]).getByText(/never resent automatically/)).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Delivery jobs' })).queryByText('Delivered'),
    ).toBeNull();
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Details' }));
    const drawer = screen.getByRole('dialog', { name: /Delivery job/ });
    expect(within(drawer).getByText('Captured (not sent)')).toBeTruthy();
  });

  it('shows live n8n channels with the last accepted message and the last report', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': {
        body: {
          ...status,
          providers: {
            ...status.providers,
            email: {
              provider: 'brevo',
              state: 'live_unchecked',
              detail: 'n8n sends through Brevo.',
              lastAcceptedAt: '2026-12-23T20:16:55Z',
            },
            whatsapp: {
              provider: 'waha',
              state: 'live',
              detail: 'n8n sends through WAHA.',
              lastAcceptedAt: null,
            },
          },
          n8n: {
            state: 'running',
            detail: 'n8n is reporting to RentFlow.',
            lastReportAt: '2026-12-23T20:25:59Z',
          },
        },
      },
      'GET /vendor/automation/jobs': { body: { items: [], pagination: pagination(0) } },
    });
    renderApp('/vendor/automation');
    const email = await screen.findByTestId('provider-Email', {}, { timeout: 5000 });
    expect(within(email).getByText('Live via n8n')).toBeTruthy();
    expect(within(email).getByText(/Last accepted by the provider: .*24 Dec 2026/)).toBeTruthy();
    const whatsapp = screen.getByTestId('provider-WhatsApp');
    expect(within(whatsapp).getByText('Live via n8n')).toBeTruthy();
    expect(within(whatsapp).queryByText(/Last accepted/)).toBeNull();
    const engine = screen.getByTestId('provider-n8n');
    expect(within(engine).getByText('Running')).toBeTruthy();
    expect(within(engine).getByText(/Last report: /)).toBeTruthy();
  });

  it('distinguishes waitlist states and never implies a hold', async () => {
    const entry = (id, s, over = {}) => ({
      id,
      status: s,
      customer: { id: 'c1', fullName: `Customer ${id}` },
      items: [{ name: 'Sony A7 IV', quantity: 1 }],
      packages: [],
      startAt: '2026-12-01T05:00:00Z',
      endAt: '2026-12-02T05:00:00Z',
      notifyCount: 0,
      notifiedAt: null,
      lastEvaluatedAt: null,
      createdAt: '2026-11-20T05:00:00Z',
      ...over,
    });
    mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/waitlist': {
        body: {
          items: [
            entry('w1', 'waiting'),
            entry('w2', 'notified', { notifyCount: 1, notifiedAt: '2026-11-25T05:00:00Z' }),
          ],
          pagination: pagination(2),
        },
      },
    });
    renderApp('/vendor/automation?tab=waitlist');
    const table = await screen.findByRole('table', { name: 'Waitlist entries' }, { timeout: 5000 });
    expect(within(table).getByText('Notified — no reservation yet')).toBeTruthy();
    expect(within(table).getByText('Waiting')).toBeTruthy();
    expect(screen.getByText(/no reservation or hold until they submit a request/)).toBeTruthy();
  });

  it('lists missed pickups with safe reservation links and no automatic action', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/missed-pickups': {
        body: {
          items: [
            {
              id: 'r9',
              reference: 'RF-MISSED',
              status: 'ready_for_pickup',
              customerName: 'Casey',
              startAt: '2026-11-25T05:00:00Z',
              detectedAt: '2026-11-25T06:00:00Z',
            },
          ],
        },
      },
    });
    renderApp('/vendor/automation?tab=missed');
    const table = await screen.findByRole('table', { name: 'Missed pickups' }, { timeout: 5000 });
    expect(within(table).getByRole('link', { name: 'RF-MISSED' }).getAttribute('href')).toBe(
      '/vendor/reservations/r9',
    );
    expect(within(table).getByText('Ready for pickup')).toBeTruthy();
    expect(screen.getByText(/Nothing is cancelled or charged automatically/)).toBeTruthy();
  });
});

// ---- support, settings, profile, notifications ------------------------------------------

describe('vendor support, settings, profile and notifications (9E)', () => {
  it('reopens a resolved request and separates the customer text from the AI summary', async () => {
    let issue = {
      reference: 'SUP-ABC234',
      category: 'deposit',
      status: 'resolved',
      description: 'When is my deposit returned?',
      aiSummary: 'Customer asks about deposit timing.',
      reservation: 'RF-ABC234',
      reservationId: 'r1',
      customer: { id: 'u1', name: 'Casey Customer' },
      responses: [{ message: 'After inspection.', at: '2026-11-25T06:00:00Z', by: 'Val Vendor' }],
      statusHistory: [
        { from: null, to: 'open', at: '2026-11-25T05:00:00Z', by: 'customer', note: '' },
      ],
      createdAt: '2026-11-25T05:00:00Z',
      updatedAt: '2026-11-25T06:00:00Z',
      resolvedAt: '2026-11-25T06:00:00Z',
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/support/issues/SUP-ABC234': () => ({ body: { issue } }),
      'POST /vendor/support/issues/SUP-ABC234/status': (init) => {
        issue = { ...issue, status: JSON.parse(init.body).status };
        return { body: { issue } };
      },
    });
    renderApp('/vendor/support/SUP-ABC234');
    expect(
      await screen.findByText(
        'Assistant-prepared summary (reviewed by the customer)',
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Shop responses' })).toBeTruthy();
    expect(screen.queryByLabelText('Mark as resolved')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(await screen.findByRole('button', { name: 'Mark resolved' })).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/support/issues/SUP-ABC234/status')[0])).toEqual({
      status: 'open',
    });
  });

  it('shows AI provider state and aggregate usage in Settings, without costs or conversations', async () => {
    const usage = {
      requests: 4,
      failures: 1,
      distinctCustomers: 2,
      inputTokens: 0,
      outputTokens: 0,
      errors: [{ code: 'AI_RATE_LIMITED', count: 1 }],
      byFeature: [
        {
          feature: 'inspection_analysis',
          requests: 2,
          failures: 0,
          providerCalls: 2,
          images: 4,
          inputTokens: 0,
          outputTokens: 0,
        },
      ],
    };
    mockApi({
      ...signedInVendor,
      'GET /vendor/settings/operations': {
        body: {
          settings: {
            version: 1,
            turnaroundMinutes: 60,
            lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
            history: [],
          },
        },
      },
      'GET /vendor/ai/status': {
        body: {
          status: {
            ...provider('mock'),
            model: 'rentflow-mock-1',
            limits: {
              perUserPerMinute: 6,
              perUserPerDay: 60,
              maxToolCallsPerRequest: 6,
              maxMessageChars: 2000,
            },
          },
        },
      },
      'GET /vendor/ai/vendor-status': vendorStatus('disabled'),
      'GET /vendor/ai/usage': {
        body: { usage: { last24h: usage, last7d: usage }, note: 'No cost estimate is shown.' },
      },
    });
    renderApp('/vendor/settings');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(await screen.findByText(/finalised charges never change/)).toBeTruthy();
    expect(
      screen.getByRole('link', {
        name: 'Reminder timing and waitlist cooldown Automation → Reminders',
      }),
    ).toBeTruthy();
    const customer = await screen.findByTestId('ai-provider-Customer assistant');
    expect(within(customer).getByText('Mock / test mode — not real AI')).toBeTruthy();
    expect(
      within(screen.getByTestId('ai-provider-Vendor image analysis')).getByText('Disabled'),
    ).toBeTruthy();
    expect(screen.getByText(/usage limits were reached/)).toBeTruthy();
    const table = screen.getByRole('table', { name: 'AI usage by feature (last 7 days)' });
    expect(within(table).getByText('Inspection analysis')).toBeTruthy();
    expect(screen.getByText('No cost estimate is shown.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\$|USD|cost: Rs/);
  });

  it('shows the vendor profile in the workspace with the shared form', async () => {
    mockApi({ ...signedInVendor });
    renderApp('/vendor/account');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your profile' }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.getByText('Vendor staff')).toBeTruthy();
    expect(screen.getByLabelText('Full name').value).toBe('Val Vendor');
    expect(screen.getByRole('navigation', { name: 'Vendor portal' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Notification preferences' })).toBeNull();
  });

  it('describes vendor notifications as shop alerts inside the workspace', async () => {
    mockApi({
      ...signedInVendor,
      'GET /notifications': {
        body: {
          items: [
            {
              id: 'n1',
              title: 'New request RF-ABC234',
              message: 'Casey requested a camera.',
              link: '/vendor/reservations/r1',
              read: false,
              createdAt: new Date().toISOString(),
            },
          ],
          pagination: pagination(1),
        },
      },
    });
    renderApp('/vendor/notifications');
    expect(await screen.findByText(/Shop alerts/, {}, { timeout: 5000 })).toBeTruthy();
    expect(
      (await screen.findByRole('link', { name: 'New request RF-ABC234' })).getAttribute('href'),
    ).toBe('/vendor/reservations/r1');
    expect(screen.getByText('(unread)')).toBeTruthy();
  });
});
