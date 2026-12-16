/**
 * Batch AI-1 — the shared in-chat cards (both chats render them through StructuredAnswer):
 * rental action confirmation (cancel / extension / revised terms), the rental management
 * card and the equipment substitution card. Deterministic: the API is mocked.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import {
  RentalActionCard,
  RentalManagementCard,
  SubstitutionCard,
} from '../src/features/assistant/actions/CustomerActionCards.jsx';
import { normalizeStructured } from '../src/features/assistant/structured.js';
import { resetConversationLifecycle } from '../src/features/assistant/chat/conversationLifecycle.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderWithRouter } from './renderApp.jsx';

beforeEach(() => {
  resetCsrfToken();
  resetConversationLifecycle?.();
});

const VERSION = 'a'.repeat(64);
const cancelAction = (over = {}) => ({
  id: 'act1',
  kind: 'cancel_reservation',
  reference: 'RF-ABC234',
  status: 'proposed',
  confirmable: true,
  version: VERSION,
  expiresAt: '2026-12-14T10:10:00.000Z',
  summary: {
    title: 'Cancel rental RF-ABC234',
    period: '20 Dec 2026, 10:00 – 21 Dec 2026, 10:00 PKT',
    items: ['1 × Sony A7'],
    effects: ['The rental is cancelled and its equipment released.'],
  },
  result: null,
  failure: null,
  ...over,
});

describe('rental action confirmation card', () => {
  it('changes nothing until Confirm, then shows the executed result', async () => {
    const api = mockApi({
      'POST /customer/ai/actions/act1/confirm': (init) => ({
        status: 201,
        body: {
          action: cancelAction({
            status: 'executed',
            confirmable: false,
            result: { reference: 'RF-ABC234', message: 'Rental RF-ABC234 was cancelled.' },
            echoed: JSON.parse(init.body),
          }),
          replayed: false,
        },
      }),
    });
    await renderWithRouter(<RentalActionCard action={cancelAction()} />);
    const card = screen.getByRole('region', { name: 'Cancel confirmation' });
    expect(within(card).getByText('Waiting for your confirmation')).toBeTruthy();
    expect(within(card).getByText(/Nothing changes until you confirm/)).toBeTruthy();
    expect(callsTo(api, 'POST /customer/ai/actions/act1/confirm')).toHaveLength(0);

    fireEvent.click(within(card).getByRole('button', { name: 'Confirm cancellation' }));
    expect(await within(card).findByText('Rental RF-ABC234 was cancelled.')).toBeTruthy();
    expect(within(card).getByText('Done')).toBeTruthy();
    const [[, init]] = callsTo(api, 'POST /customer/ai/actions/act1/confirm');
    expect(JSON.parse(init.body)).toEqual({ version: VERSION });
    expect(within(card).queryByRole('button', { name: 'Confirm cancellation' })).toBeNull();
    expect(
      within(card).getByRole('link', { name: 'View rental RF-ABC234' }).getAttribute('href'),
    ).toBe('/account/reservations/RF-ABC234');
  });

  it('changed terms on confirm show an updated card for a new confirmation', async () => {
    const updated = {
      ...cancelAction({ id: 'act2', kind: 'request_extension', version: 'b'.repeat(64) }),
      summary: { title: 'Extend RF-ABC234', totalCharge: 3000, depositChange: 0 },
    };
    mockApi({
      'POST /customer/ai/actions/act1/confirm': {
        status: 409,
        body: {
          error: {
            code: 'ACTION_CHANGED',
            message: 'The terms changed.',
            details: [{ action: updated }],
          },
        },
      },
    });
    await renderWithRouter(
      <RentalActionCard
        action={{
          ...cancelAction({ kind: 'request_extension' }),
          summary: { title: 'Extend RF-ABC234', totalCharge: 2500, depositChange: 0 },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send extension request' }));
    const fresh = await screen.findByRole('region', { name: 'Updated action' });
    expect(within(fresh).getAllByText(/3,000/).length).toBeGreaterThan(0);
    expect(within(fresh).getByRole('button', { name: 'Send extension request' })).toBeTruthy();
    expect(screen.getByText('Replaced by updated terms')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Send extension request' })).toHaveLength(1);
  });

  it('expired and failed states offer no confirm button', async () => {
    mockApi();
    await renderWithRouter(
      <>
        <RentalActionCard action={cancelAction({ status: 'expired', confirmable: false })} />
        <RentalActionCard
          action={cancelAction({
            id: 'act9',
            status: 'failed',
            confirmable: false,
            failure: { message: 'This rental can no longer be cancelled online.' },
          })}
        />
      </>,
    );
    expect(screen.getByText('Expired — ask Flo again')).toBeTruthy();
    expect(screen.getByText('This rental can no longer be cancelled online.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm cancellation' })).toBeNull();
  });

  it('an error from the server is shown and the card refreshes', async () => {
    const api = mockApi({
      'POST /customer/ai/actions/act1/confirm': {
        status: 409,
        body: { error: { code: 'ACTION_NOT_OPEN', message: 'This card is no longer open.' } },
      },
      'GET /customer/ai/actions/act1': {
        body: { action: cancelAction({ status: 'expired', confirmable: false }) },
      },
    });
    await renderWithRouter(<RentalActionCard action={cancelAction()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    expect(await screen.findByText('This card is no longer open.')).toBeTruthy();
    await waitFor(() => expect(callsTo(api, 'GET /customer/ai/actions/act1')).toHaveLength(1));
    expect(await screen.findByText('Expired — ask Flo again')).toBeTruthy();
  });
});

const rentalCard = (over = {}) => ({
  reference: 'RF-ABC234',
  status: 'active',
  pickupTime: '20 Dec 2026, 10:00 PKT',
  returnTime: '21 Dec 2026, 10:00 PKT',
  duration: '1 day',
  items: [{ equipment: 'sony-a7', name: 'Sony A7', quantity: 1, image: null }],
  money: {
    rentalCharge: 6500,
    refundableDeposit: 50000,
    totalPayable: 56500,
    paid: 56500,
    balance: 0,
    paymentStatus: 'paid',
  },
  timeline: { events: [{ title: 'Picked up', time: '20 Dec 2026, 10:05 PKT' }], upcoming: [] },
  extensionRequests: [],
  documents: [{ number: 'INV-1', type: 'invoice', title: 'Invoice' }],
  handover: 'return',
  permitted: {
    cancel: false,
    requestExtension: true,
    acceptRevisedExtension: false,
    repeat: false,
  },
  ...over,
});

describe('rental management card', () => {
  it('shows schedule, items, money and timeline; buttons ask Flo for the next step', async () => {
    mockApi();
    const onFollowUp = vi.fn();
    await renderWithRouter(<RentalManagementCard card={rentalCard()} onFollowUp={onFollowUp} />);
    const card = screen.getByRole('region', { name: 'Rental RF-ABC234' });
    expect(within(card).getByText(/Sony A7/)).toBeTruthy();
    expect(within(card).getAllByText(/50,000/).length).toBeGreaterThan(0);
    expect(within(card).getByText('Picked up')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Return code' })).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Cancel rental' })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Request extension' }));
    expect(onFollowUp).toHaveBeenCalledWith('I want to extend RF-ABC234');
  });

  it('never carries a QR secret: the code is fetched by the browser only when opened', async () => {
    const api = mockApi();
    await renderWithRouter(<RentalManagementCard card={rentalCard()} onFollowUp={() => {}} />);
    expect(JSON.stringify(rentalCard())).not.toMatch(/RFH1|secret/i);
    expect(api.mock.calls.some(([url]) => /handover/.test(String(url)))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Return code' }));
    await waitFor(() =>
      expect(api.mock.calls.some(([url]) => /handover/.test(String(url)))).toBe(true),
    );
  });
});

const substitution = (over = {}) => ({
  original: {
    equipment: 'sony-a7',
    name: 'Sony A7',
    requestedQuantity: 1,
    availableQuantity: 0,
    image: null,
  },
  reason: 'unavailable',
  period: '20 Dec 2026, 10:00 – 21 Dec 2026, 10:00 PKT',
  proposalId: 'p1',
  packageDependency: null,
  noSuitable: false,
  alternatives: [
    {
      equipment: {
        equipment: 'sony-a7-twin',
        name: 'Gamma Camera',
        primaryImage: null,
        pricing: { dailyRate: 5500, hourlyRate: null, securityDeposit: 45000 },
      },
      matchedSpecs: [{ key: 'Mount', value: 'Sony E', same: true }],
      availableQuantity: 1,
      requestedQuantity: 1,
      fullyAvailable: true,
      dailyRateDifference: -1000,
      rentalChargeDifference: -1000,
      depositDifference: -5000,
      compatibility: { status: 'confirmed', note: 'Same mount (Sony E) as the requested item.' },
    },
  ],
  ...over,
});

describe('substitution card', () => {
  it('shows the original, reason, alternative, differences — and replaces only on click', async () => {
    const api = mockApi({
      'POST /customer/ai/proposals/p1/revise': (init) => ({
        status: 201,
        body: { proposal: { id: 'p2', echoed: JSON.parse(init.body) } },
      }),
    });
    await renderWithRouter(<SubstitutionCard substitution={substitution()} />);
    const card = screen.getByRole('region', { name: 'Alternative equipment' });
    expect(within(card).getByText('1 × Sony A7')).toBeTruthy();
    expect(within(card).getByText(/Not available for your dates/)).toBeTruthy();
    expect(within(card).getByText('Compatible (catalogue)')).toBeTruthy();
    expect(within(card).getByText('1 available')).toBeTruthy();
    expect(within(card).getByText(/Nothing is replaced until you choose/)).toBeTruthy();
    expect(callsTo(api, 'POST /customer/ai/proposals/p1/revise')).toHaveLength(0);

    fireEvent.click(
      within(card).getByRole('button', { name: 'Replace in my request with Gamma Camera' }),
    );
    expect(await within(card).findByText(/Replaced with Gamma Camera/)).toBeTruthy();
    const [[, init]] = callsTo(api, 'POST /customer/ai/proposals/p1/revise');
    expect(JSON.parse(init.body)).toEqual({
      replace: { from: { kind: 'equipment', slug: 'sony-a7' }, to: 'sony-a7-twin' },
    });
  });

  it('no Replace button when the alternative cannot cover the quantity or no request is open', async () => {
    mockApi();
    const short = substitution({
      reason: 'insufficient_quantity',
      noSuitable: true,
      alternatives: [
        {
          ...substitution().alternatives[0],
          availableQuantity: 1,
          requestedQuantity: 2,
          fullyAvailable: false,
        },
      ],
    });
    await renderWithRouter(<SubstitutionCard substitution={short} />);
    expect(screen.getByText('Only 1 of 2 available')).toBeTruthy();
    expect(screen.getByText(/not available in the quantity you need/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Replace in my request/ })).toBeNull();
  });

  it('says clearly when nothing suitable exists', async () => {
    mockApi();
    await renderWithRouter(
      <SubstitutionCard substitution={substitution({ alternatives: [], noSuitable: true })} />,
    );
    expect(screen.getByText(/No catalogue item does the same job/)).toBeTruthy();
  });

  it('structured normalisation drops malformed cards instead of crashing', () => {
    const s = normalizeStructured({
      message: 'x',
      actionProposal: { id: 1 },
      rentalCard: 'nope',
      substitution: { original: null },
    });
    expect(s.actionProposal ?? null).toBeNull();
    expect(s.rentalCard ?? null).toBeNull();
    expect(s.substitution ?? null).toBeNull();
  });
});

describe('outdated cards in the open chat', () => {
  it('a newer request card retires the older open one at once (no stale Confirm button)', async () => {
    const { retireSupersededCards, useProposalState, useActionState } =
      await import('../src/features/assistant/chat/conversationLifecycle.js');
    const { renderHook } = await import('@testing-library/react');
    const old = { id: 'p-old', status: 'proposed', confirmable: true, lines: [] };
    const done = { id: 'p-done', status: 'submitted', confirmable: false, lines: [] };
    const oldAction = { ...cancelAction(), id: 'a-old' };
    const otherAction = { ...cancelAction(), id: 'a-other', reference: 'RF-ZZZ999' };
    const previous = [
      { id: 'm1', structured: { rentalProposal: old, actionProposal: oldAction } },
      { id: 'm2', structured: { rentalProposal: done, actionProposal: otherAction } },
    ];
    retireSupersededCards(previous, [
      {
        id: 'm3',
        structured: {
          rentalProposal: { id: 'p-new', status: 'proposed' },
          actionProposal: { ...cancelAction(), id: 'a-new' },
        },
      },
    ]);
    const { result } = renderHook(() => ({
      old: useProposalState('p-old'),
      done: useProposalState('p-done'),
      oldAction: useActionState('a-old'),
      otherAction: useActionState('a-other'),
    }));
    expect(result.current.old.proposal).toMatchObject({ status: 'superseded', confirmable: false });
    expect(result.current.done).toBeNull(); // submitted cards keep their own state
    expect(result.current.oldAction.action.status).toBe('superseded');
    expect(result.current.otherAction).toBeNull(); // another rental's card stays open
  });
});
