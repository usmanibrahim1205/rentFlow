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
      'Checkout shows the booking price, payment requirements, and any advance due. An advance is credited toward the refundable security deposit. When checkout requires payment verification, the booking is confirmed once verification succeeds and your account shows it as confirmed. For manual bookings, the rental team confirms the request.',
      'Equipment is subject to availability until the booking is confirmed. If we receive a payment and cannot fulfil the booking, contact RentFlow so we can review the payment and arrange any refund due.',
    ],
  },
  {
    heading: 'Payments',
    body: [
      'Your rental page shows everything still owed: the rest of the refundable deposit, the rental charge, any extension charges, late fees and charges approved after inspection. You can pay it online by NayaPay from that page (send the exact amount shown and upload the receipt) or at the shop. Online payments count only after the payment and its receipt are verified.',
      'To identify your transfer, an online amount may differ from the total by a few rupees. Any difference is shown before you pay and is never charged as a fee: it either reduces the deposit collected or stays as a small balance, which is settled from your deposit or at the shop.',
    ],
  },
  {
    heading: 'Cancellations and pickup',
    body: [
      'You may cancel a reservation from your account until its rental period starts. No cancellation fee is charged. Any deposit you paid is refunded to you.',
      'If you cannot collect on time, contact the shop. A booking that is not picked up may be cancelled and its equipment released only if the shop has published a no-show policy, which then applies without any fee unless the policy states one.',
    ],
  },
  {
    heading: 'Pickup, extensions and returns',
    body: [
      'At pickup you can review the recorded condition, accessories and amounts owed on your own device and confirm them. The shop records the handover itself; generating a pickup code does not mean the equipment was handed over.',
      'You can ask to extend an active rental from your account. The price and availability are calculated at that moment and shown to you first. If payment is needed, the extra time is held for you briefly while your payment is verified; the extension applies once it is. If the equipment is booked by someone else, earlier return times are suggested instead.',
      'Late returns are charged by the hour under the late-fee policy in force when your booking was confirmed, after a grace period. Both are shown in your rental details.',
    ],
  },
  {
    heading: 'Care of equipment',
    body: [
      'Rented equipment remains our property. You must use it with reasonable care, follow any instructions provided and return it on time, complete and in the same condition.',
      'Equipment is inspected by our staff on return. Charges for damage beyond normal wear, or for missing accessories at the replacement prices the shop has set, are decided by staff and shown in your account with the reason. Automated photo analysis may assist staff but never decides a charge.',
      'If equipment is lost, stolen or not returned, the shop records it as such with the evidence, including how you were contacted. Late fees stop at that point, and a replacement charge decided by staff may apply. If the equipment is found, it is inspected and the charges are reviewed.',
    ],
  },
  {
    heading: 'Deposits and refunds',
    body: [
      'The security deposit is refundable. After the final inspection it is first applied to charges you still owe, and the rest is refunded to you. Overpayments are refunded too. The shop sends refunds directly to you and records the transfer reference; your account shows when a refund is due and when it was sent.',
      'A rental can be closed with a balance still owed. That balance remains payable online or at the shop, and you are told when it is settled.',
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
      updated="20 December 2026"
      intro="These terms govern your use of the RentFlow website and the rental of equipment through it. By creating an account or making a reservation, you agree to them."
      sections={sections}
    />
  );
}

export const Route = createFileRoute('/_customer/terms')({
  head: () => ({ meta: [{ title: 'Terms of Service · RentFlow' }] }),
  component: TermsOfServicePage,
});
