/**
 * Batch AI-4 — daily briefing card, WhatsApp delivery settings and inventory insights.
 * Backend values only; refresh calls the refresh endpoint once and shows the result.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import DailyBriefingCard from '../src/features/business-assistant/DailyBriefingCard.jsx';
import InventoryInsights from '../src/features/inventory/InventoryInsights.jsx';
import { callsTo, mockApi } from './mockApi.js';
import { renderWithRouter } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

const facts = {
  day: '2026-12-15',
  counts: {
    pickupsToday: 3,
    returnsDueToday: 2,
    pickupsTomorrow: 1,
    rentalsToPrepare: 2,
    readyForPickup: 0,
    pendingRequests: 4,
    pendingExtensionRequests: 1,
    overdueRentals: 1,
    returnsToInspect: 0,
    openMaintenance: 0,
    notificationsNeedingReview: 0,
  },
  money: { outstandingReceivables: 45000, rentalsWithBalance: 2, completedWithUnpaidBalance: 1 },
  pickups: [],
  returns: [],
  preparation: [],
  pending: [],
  overdue: [],
  shortages: [],
  fullyBooked: [],
  maintenanceConflicts: [],
};
const briefing = (over = {}) => ({
  day: '2026-12-15',
  generatedAt: '2026-12-15T03:05:00.000Z',
  source: 'gemini',
  fallbackReason: null,
  stale: false,
  headline: 'One overdue rental needs a call first.',
  summary: 'Three pickups and two returns today.',
  recommendations: [
    {
      key: 'overdue',
      priority: 'high',
      title: 'Follow up 1 overdue rental',
      detail: 'Contact the customer.',
      reason: 'Equipment is blocking later bookings.',
      link: '/vendor/reservations?queue=overdue',
      count: 1,
    },
  ],
  facts,
  ...over,
});

describe('daily briefing card', () => {
  it('shows the cached briefing with its generation time and refreshes once', async () => {
    const fetch = mockApi({
      'GET /vendor/business-ai/briefing': { body: { briefing: briefing(), cached: true } },
      'POST /vendor/business-ai/briefing/refresh': {
        body: {
          briefing: briefing({
            headline: 'Refreshed headline.',
            generatedAt: '2026-12-15T04:00:00.000Z',
          }),
          cached: false,
        },
      },
    });
    await renderWithRouter(<DailyBriefingCard />);
    expect(await screen.findByText('One overdue rental needs a call first.')).toBeTruthy();
    expect(screen.getByTestId('briefing-generated').textContent).toMatch(
      /Generated .*Prioritised by Flo/,
    );
    expect(
      within(screen.getByTestId('briefing-overdue')).getByText(
        'Equipment is blocking later bookings.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Rs 45,000')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    expect(await screen.findByText('Refreshed headline.')).toBeTruthy();
    expect(callsTo(fetch, 'POST /vendor/business-ai/briefing/refresh')).toHaveLength(1);
  });

  it('labels the deterministic fallback', async () => {
    mockApi({
      'GET /vendor/business-ai/briefing': {
        body: {
          briefing: briefing({ source: 'fallback', fallbackReason: 'UNAVAILABLE' }),
          cached: true,
        },
      },
    });
    await renderWithRouter(<DailyBriefingCard />);
    expect((await screen.findByTestId('briefing-generated')).textContent).toMatch(
      /AI was unavailable/,
    );
  });

  it('saves the WhatsApp delivery settings with the current version', async () => {
    const fetch = mockApi({
      'GET /vendor/business-ai/briefing': { body: { briefing: briefing(), cached: true } },
      'GET /vendor/business-ai/briefing/delivery': {
        body: {
          settings: { enabled: false, recipientId: null, time: '08:00', version: 3 },
          recipients: [
            { id: 'u1', name: 'Shop Owner', phone: '•••• 4567', whatsappVerified: true },
            { id: 'u2', name: 'Helper', phone: null, whatsappVerified: false },
          ],
          history: [],
        },
      },
      'PUT /vendor/business-ai/briefing/delivery': {
        body: { settings: { enabled: true, recipientId: 'u1', time: '08:00', version: 4 } },
      },
    });
    await renderWithRouter(<DailyBriefingCard />);
    fireEvent.click(await screen.findByRole('button', { name: /WhatsApp/ }));
    const form = await screen.findByTestId('briefing-delivery');
    expect(within(form).getByRole('option', { name: /Helper/ }).disabled).toBe(true);
    fireEvent.click(within(form).getByRole('checkbox'));
    fireEvent.change(within(form).getByRole('combobox'), { target: { value: 'u1' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText('Saved.')).toBeTruthy();
    const [put] = callsTo(fetch, 'PUT /vendor/business-ai/briefing/delivery');
    expect(JSON.parse(put[1].body)).toEqual({
      version: 3,
      enabled: true,
      recipientId: 'u1',
      time: '08:00',
    });
  });
});

describe('inventory insights', () => {
  it('shows insight cards, evidence and too-little-history items without calling them low demand', async () => {
    mockApi({
      'GET /vendor/business-ai/inventory-insights': {
        body: {
          cached: true,
          insights: {
            period: { from: '2026-11-16', to: '2026-12-15', label: 'Last 30 days', days: 30 },
            preset: 'last_30_days',
            generatedAt: '2026-12-15T03:05:00.000Z',
            source: 'fallback',
            headline: '1 evidence-based suggestion(s) for Last 30 days.',
            summary: 'Fleet utilization 40% over 5 units.',
            recommendations: [
              {
                key: 'idle_E1',
                kind: 'idle',
                item: 'E1',
                name: 'Old Slider',
                link: '/vendor/inventory/e1',
                title: 'Review the listing of Old Slider',
                evidence: 'No checkouts in Last 30 days across 30 in-service days per unit.',
                reason: null,
              },
            ],
            rows: [
              {
                key: 'E2',
                rank: 1,
                name: 'New Gimbal',
                link: '/vendor/inventory/e2',
                history: {
                  revenue: 0,
                  revenueSharePercent: 0,
                  utilizationPercent: null,
                  sufficient: false,
                  checkouts: 0,
                },
                current: { inService: 1, inMaintenance: 0 },
                labels: ['insufficient_history'],
                note: null,
              },
            ],
            groups: {
              frequentlyRented: [],
              highUtilization: [],
              underutilized: [],
              idle: ['E1'],
              shortages: [],
              insufficientHistory: ['E2'],
            },
            fleet: { utilizationPercent: 40, units: 5, attributedRevenue: 0 },
            definitions: {
              utilization: 'U.',
              insufficientHistory: 'Too little history.',
              current: 'Now.',
            },
          },
        },
      },
    });
    await renderWithRouter(<InventoryInsights />);
    expect(await screen.findByText('Review the listing of Old Slider')).toBeTruthy();
    expect(screen.getByText(/Evidence: No checkouts/)).toBeTruthy();
    expect(screen.getByTestId('insights-generated').textContent).toMatch(/AI unavailable/);
    fireEvent.click(screen.getByRole('button', { name: /Show equipment ranking/ }));
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getByText('Too little history')).toBeTruthy(),
    );
  });
});
