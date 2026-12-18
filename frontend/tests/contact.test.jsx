/**
 * Contact page: real contact channels, validation, and a message handed to the
 * visitor's email app (there is no public contact API).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { CONTACT, contactMailto } from '../src/features/contact/contactDetails.js';
import { callsTo, customerUser, mockApi, UNAUTHENTICATED } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

describe('contact page', () => {
  it('lists email, phone and WhatsApp with working links', async () => {
    mockApi();
    renderApp('/contact');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'We’re here to help' }),
    ).toBeTruthy();
    const ways = screen.getByRole('region', { name: 'Other ways to reach us' });
    expect(
      within(ways)
        .getByRole('link', { name: /^Email/ })
        .getAttribute('href'),
    ).toBe('mailto:support@rentflow.software');
    expect(within(ways).getByRole('link', { name: /^Call/ }).getAttribute('href')).toBe(
      'tel:+923014570720',
    );
    const whatsapp = within(ways).getByRole('link', { name: /WhatsApp/ });
    expect(whatsapp.getAttribute('href')).toBe('https://wa.me/923014570720');
    expect(whatsapp.getAttribute('rel')).toContain('noopener');
  });

  it('validates the form and focuses the first problem', async () => {
    mockApi();
    renderApp('/contact');
    fireEvent.click(await screen.findByRole('button', { name: 'Send message' }));
    expect(screen.getByText('Full name must be at least 2 characters')).toBeTruthy();
    expect(screen.getByText('Choose a subject')).toBeTruthy();
    expect(screen.getByText('Write a message of at least 10 characters')).toBeTruthy();
    expect(document.activeElement.getAttribute('name')).toBe('fullName');
  });

  it('continues to the general support chat after customer login', async () => {
    const conversation = {
      id: '64b000000000000000000010',
      context: { kind: 'support', label: 'RentFlow Support — General support' },
      status: 'open',
      lastSeq: 0,
    };
    let signedIn = false;
    const fetchMock = mockApi({
      'GET /auth/me': () => (signedIn ? { body: { user: customerUser } } : UNAUTHENTICATED),
      'POST /auth/login': () => {
        signedIn = true;
        return { body: { user: customerUser } };
      },
      'POST /customer/conversations': { status: 201, body: { conversation } },
      'GET /customer/conversations': { body: { items: [conversation] } },
      [`GET /customer/conversations/${conversation.id}/messages`]: {
        body: { conversation, items: [], hasMore: false },
      },
    });
    const { router } = renderApp('/contact');
    fireEvent.click(await screen.findByRole('link', { name: /Chat with support/ }));
    const signIn = await screen.findByRole('button', { name: 'Sign in' });
    expect(router.state.location.state.from).toMatchObject({
      pathname: '/account/messages',
      search: '?start=support',
    });
    expect(callsTo(fetchMock, 'POST /customer/conversations')).toHaveLength(0);
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
      target: { value: customerUser.email },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'example-password' } });
    fireEvent.click(signIn);

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/account\/messages/));
    await waitFor(() => expect(callsTo(fetchMock, 'POST /customer/conversations')).toHaveLength(1));
    expect(await screen.findByRole('heading', { name: 'RentFlow Support' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/account/messages/${conversation.id}`);
    const [[, request]] = callsTo(fetchMock, 'POST /customer/conversations');
    expect(JSON.parse(request.body)).toEqual({ context: { kind: 'support' } });
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(screen.queryByRole('contentinfo')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'All conversations' }));
    expect(await screen.findByRole('list', { name: 'Conversations' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/account/messages');
    expect(callsTo(fetchMock, 'POST /customer/conversations')).toHaveLength(1);
  });

  it('builds an email to support with the subject and the sender', () => {
    const href = contactMailto({
      fullName: ' Ayesha Khan ',
      email: 'ayesha@example.test',
      subject: 'Help with a booking',
      message: 'Can I pick up at 9am?',
    });
    const url = new URL(href);
    expect(url.protocol).toBe('mailto:');
    expect(url.pathname).toBe(CONTACT.email);
    expect(url.searchParams.get('subject')).toBe('[RentFlow] Help with a booking');
    expect(url.searchParams.get('body')).toBe(
      'Can I pick up at 9am?\n\n—\nAyesha Khan\nayesha@example.test',
    );
  });
});
