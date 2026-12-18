/**
 * Contact page: real contact channels, validation, and a message handed to the
 * visitor's email app (there is no public contact API).
 */
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { CONTACT, contactMailto } from '../src/features/contact/contactDetails.js';
import { mockApi } from './mockApi.js';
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
    expect(within(ways).queryByRole('link', { name: /Chat with support/ })).toBeNull();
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
