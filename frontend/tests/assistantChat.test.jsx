/**
 * Floating RentFlow AI chat (customer portal): launcher, sign-in experience,
 * opening from existing entry points without leaving the page, conversation
 * kept across minimise and navigation, unavailable provider, staff accounts.
 * It talks to the existing customer AI endpoints only.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => {
  resetCsrfToken();
  sessionStorage.clear();
});

const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const status = (overrides = {}) => ({
  body: {
    status: {
      enabled: true,
      source: 'gemini',
      isRealAi: true,
      model: 'gemini-test',
      maxMessageChars: 2000,
      ...overrides,
    },
  },
});
const conversation = { id: 'c1', title: 'New conversation', messageCount: 0 };
const reply = (text) => ({
  id: `a-${text.length}`,
  role: 'assistant',
  text: 'Here are two cameras that fit.',
  source: 'gemini',
  model: 'gemini-test',
  status: 'ok',
  toolsUsed: ['searchEquipment'],
  structured: { message: 'Here are two cameras that fit.', followUps: [] },
  createdAt: '2026-12-01T05:00:01.000Z',
});

function chatApi(extra = {}) {
  return mockApi({
    ...signedInCustomer,
    'GET /catalog/equipment': {
      body: { items: [], pagination: { page: 1, limit: 8, total: 0, pages: 0 } },
    },
    'GET /catalog/packages': { body: { items: [] } },
    'GET /customer/ai/status': status(),
    'POST /customer/ai/conversations': { status: 201, body: { conversation } },
    'GET /customer/ai/conversations/c1': {
      body: { conversation, messages: [] },
    },
    'POST /customer/ai/conversations/c1/messages': (init) => {
      const text = JSON.parse(init.body).text;
      return {
        body: {
          conversation,
          messages: [
            { id: `u-${text.length}`, role: 'user', text, createdAt: '2026-12-01T05:00:00.000Z' },
            reply(text),
          ],
        },
      };
    },
    ...extra,
  });
}

const launcher = () => screen.findByRole('button', { name: 'Ask Flo' });
const chatWindow = () => screen.findByRole('dialog', { name: 'Flo' });

describe('floating RentFlow AI chat', () => {
  it('opens from the launcher with a clear sign-in experience for visitors', async () => {
    mockApi({ 'GET /catalog/equipment': { body: { items: [], pagination: {} } } });
    const { router } = renderApp('/equipment');
    fireEvent.click(await launcher());
    const dialog = await chatWindow();
    expect(within(dialog).getByText('Sign in to chat with RentFlow AI')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(
      '/login',
    );
    expect(within(dialog).queryByLabelText('Message the assistant')).toBeNull();
    expect(router.state.location.pathname).toBe('/equipment');
  });

  it('the package planning link opens the chat on the current page', async () => {
    chatApi();
    const { router } = renderApp('/packages');
    const results = await screen.findByRole('region', { name: 'Package results' });
    const link = within(results).getByRole('link', { name: 'Plan with Flo' });
    expect(link.getAttribute('href')).toBe('/assistant'); // deep link kept
    fireEvent.click(link);
    const dialog = await chatWindow();
    expect(await within(dialog).findByText(/Hey! I.m Flo\./)).toBeTruthy();
    expect(router.state.location.pathname).toBe('/packages');
  });

  it('home page entry points prefill the chat with their context — never auto-send', async () => {
    const fetchMock = chatApi();
    renderApp('/');
    fireEvent.click(await screen.findByRole('link', { name: 'Build a rental package' }));
    const box = await screen.findByLabelText('Message the assistant');
    expect(box.value).toBe('Build a rental package for ');
    expect(screen.getByText(/Using context: package builder/)).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/ai/conversations')).toHaveLength(0);
  });

  it('keeps the conversation when minimised and across customer pages', async () => {
    const fetchMock = chatApi();
    const { router } = renderApp('/equipment');
    fireEvent.click(await launcher());
    const box = await screen.findByLabelText('Message the assistant');
    fireEvent.change(box, { target: { value: 'A camera for a wedding' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Here are two cameras that fit.')).toBeTruthy();
    expect(sessionStorage.getItem(`rentflow.assistant.conversation:${customerUser.id}`)).toBe('c1');

    fireEvent.click(screen.getByRole('button', { name: 'Minimize chat' }));
    expect(document.querySelector('.rf-chat-panel').dataset.open).toBe('false');
    await act(() => router.navigate({ to: '/packages' }));
    fireEvent.click(await launcher());
    const dialog = await chatWindow();
    expect(dialog.dataset.open).toBe('true');
    expect(within(dialog).getByText('A camera for a wedding')).toBeTruthy();
    expect(within(dialog).getByText('Here are two cameras that fit.')).toBeTruthy();
    // Nothing was re-fetched or re-sent: the state lived in the shell.
    expect(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(1);
    expect(callsTo(fetchMock, 'GET /customer/ai/conversations/c1')).toHaveLength(0);
  });

  it('restores the remembered conversation from the API after a reload', async () => {
    sessionStorage.setItem(`rentflow.assistant.conversation:${customerUser.id}`, 'c1');
    const fetchMock = chatApi({
      'GET /customer/ai/conversations/c1': {
        body: {
          conversation,
          messages: [
            { id: 'u1', role: 'user', text: 'Earlier question', createdAt: '2026-12-01' },
            reply('Earlier question'),
          ],
        },
      },
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    expect(await screen.findByText('Earlier question')).toBeTruthy();
    expect(callsTo(fetchMock, 'GET /customer/ai/conversations/c1')).toHaveLength(1);
  });

  it('explains an unavailable provider without technical details', async () => {
    chatApi({ 'GET /customer/ai/status': status({ enabled: false, source: 'disabled' }) });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    const dialog = await chatWindow();
    expect(
      await within(dialog).findByText('The assistant isn’t available right now.'),
    ).toBeTruthy();
    expect(within(dialog).queryByLabelText('Message the assistant')).toBeNull();
  });

  it('shows a friendly error with Retry when the AI service fails', async () => {
    let fail = true;
    chatApi({
      'POST /customer/ai/conversations/c1/messages': (init) =>
        fail
          ? {
              status: 503,
              body: {
                error: {
                  code: 'AI_PROVIDER_ERROR',
                  message: 'The AI service is unavailable right now. Please try again later.',
                  details: [{ retryable: true }],
                },
              },
            }
          : {
              body: {
                conversation,
                messages: [
                  { id: 'u9', role: 'user', text: JSON.parse(init.body).text },
                  reply('x'),
                ],
              },
            },
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    fireEvent.change(await screen.findByLabelText('Message the assistant'), {
      target: { value: 'Lights for an interview' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/The AI service is unavailable right now/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Here are two cameras that fit.')).toBeTruthy();
  });

  it('clears the composer at once, keeps new typing and never sends twice', async () => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = chatApi({
      'POST /customer/ai/conversations/c1/messages': async (init) => {
        await held;
        const text = JSON.parse(init.body).text;
        return {
          body: {
            conversation,
            messages: [{ id: 'u1', role: 'user', text }, reply(text)],
          },
        };
      },
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    const dialog = await chatWindow();
    const input = await within(dialog).findByLabelText('Message the assistant');
    fireEvent.change(input, { target: { value: 'Lights for an interview' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' }); // repeated Enter: ignored
    // Shown in the conversation as sending, composer already empty and focused.
    expect(within(dialog).getByText('Lights for an interview')).toBeTruthy();
    expect(within(dialog).getByText('Sending…')).toBeTruthy();
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    // The next message can be typed, but not sent while Flo is answering.
    fireEvent.change(input, { target: { value: 'And a tripod' } });
    expect(within(dialog).getByRole('button', { name: 'Send' }).disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('And a tripod');
    await act(async () => release());
    expect(await within(dialog).findByText('Here are two cameras that fit.')).toBeTruthy();
    await waitFor(() => expect(within(dialog).queryByText('Sending…')).toBeNull());
    // The answer never overwrites what was typed meanwhile.
    expect(input.value).toBe('And a tripod');
    expect(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(1);
  });

  it('is not offered to staff accounts or on the full assistant page', async () => {
    mockApi({ ...signedInVendor, 'GET /catalog/equipment': { body: { items: [] } } });
    const { unmount } = renderApp('/equipment');
    fireEvent.click(await screen.findByRole('button', { name: /^Profile for / }));
    expect(screen.getByRole('menuitem', { name: 'Vendor portal' }).getAttribute('href')).toBe(
      '/vendor',
    );
    expect(screen.queryByRole('button', { name: 'Ask Flo' })).toBeNull();
    unmount();

    chatApi({ 'GET /customer/ai/conversations': { body: { items: [], pagination: {} } } });
    renderApp('/assistant');
    expect(await screen.findByRole('heading', { name: 'Ask RentFlow', level: 1 })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ask Flo' })).toBeNull());
  });
});
