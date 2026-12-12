import { createFileRoute } from '@tanstack/react-router';
import LegalPage from '../../features/legal/LegalPage.jsx';

const sections = [
  {
    heading: 'Using RentFlow',
    body: [
      'You must be at least 18 years old and provide accurate account information. You are responsible for keeping your password safe and for all activity on your account.',
      'You agree not to misuse the service, attempt to access other accounts or interfere with the website’s operation.',
    ],
  },
  {
    heading: 'Reservations',
    body: [
      'Submitting a reservation is a request. A rental is only confirmed once our rental team approves it. Prices are shown up front; the confirmed quote or invoice is the final amount due.',
      'Availability is not guaranteed until confirmation. If equipment becomes unavailable, we will let you know and you will not be charged for it.',
    ],
  },
  {
    heading: 'Cancellations',
    body: [
      'You may cancel a reservation from your account before it is handed over. Any cancellation charges that apply will be shown before you confirm the cancellation.',
    ],
  },
  {
    heading: 'Care of equipment',
    body: [
      'Rented equipment remains our property. You must use it with reasonable care, follow any instructions provided and return it on time, complete and in the same condition.',
      'Equipment is inspected on return. You are responsible for loss, theft or damage beyond normal wear, and late returns may incur additional charges.',
    ],
  },
  {
    heading: 'The RentFlow assistant',
    body: [
      'The assistant provides automated suggestions to help you choose equipment. Its answers may be incomplete or inaccurate; always check product details and your confirmed quote.',
    ],
  },
  {
    heading: 'Liability',
    body: [
      'RentFlow is provided “as is”. To the extent permitted by law, we are not liable for indirect or consequential losses arising from your use of the website or the equipment. Nothing in these terms limits rights you have under applicable consumer law.',
    ],
  },
  {
    heading: 'Changes and contact',
    body: [
      'We may update these terms; the date at the top of the page shows the latest version. Questions about these terms can be sent through a support request from your account.',
    ],
  },
];

function TermsOfServicePage() {
  return (
    <LegalPage
      title="Terms of Service"
      updated="12 December 2026"
      intro="These terms govern your use of the RentFlow website and the rental of equipment through it. By creating an account or making a reservation, you agree to them."
      sections={sections}
    />
  );
}

export const Route = createFileRoute('/_customer/terms')({
  head: () => ({ meta: [{ title: 'Terms of Service · RentFlow' }] }),
  component: TermsOfServicePage,
});
