import { createFileRoute } from '@tanstack/react-router';
import LegalPage from '../../features/legal/LegalPage.jsx';

const sections = [
  {
    heading: 'Information we collect',
    body: [
      'Account details you give us: your name, email address, phone number and password (stored only as a secure hash). If you sign in with Google, we receive your name, email address and profile picture from Google.',
      'Rental information: the equipment you browse, add to your cart, reserve or join a waitlist for, along with rental dates, delivery or pickup details, invoices and payment records.',
      'Messages: conversations with our rental team, support requests, reviews and questions you ask the RentFlow assistant.',
      'Technical data: basic logs such as IP address, browser type and request times, used to keep the service secure and working.',
    ],
  },
  {
    heading: 'How we use your information',
    body: [
      'To create and manage your account, process reservations, prepare documents such as quotes and invoices, and contact you about your rentals by email or WhatsApp where you have provided a number.',
      'To answer support requests, prevent fraud and abuse, and improve our equipment catalogue and service.',
      'Questions you send to the RentFlow assistant are processed by an AI provider to generate answers. Please do not share sensitive personal information in the assistant.',
    ],
  },
  {
    heading: 'Sharing',
    body: [
      'We do not sell your personal information. We share it only with service providers that help us run RentFlow (hosting, email delivery, messaging, sign-in and AI services), with our rental staff who handle your bookings, or where required by law.',
    ],
  },
  {
    heading: 'Cookies and storage',
    body: [
      'We use essential cookies and browser storage to keep you signed in, remember your rental cart and protect against cross-site request forgery. We do not use advertising cookies.',
    ],
  },
  {
    heading: 'Retention and security',
    body: [
      'We keep account and rental records for as long as your account is active and as needed for accounting, legal and dispute purposes. We use encryption in transit, hashed passwords and access controls to protect your data, but no system is completely secure.',
    ],
  },
  {
    heading: 'Your choices',
    body: [
      'You can view and update your profile from your account page. To request a copy or deletion of your personal information, open a support request from your account and our team will respond.',
    ],
  },
  {
    heading: 'Changes',
    body: [
      'We may update this policy from time to time. When we do, we will change the date at the top of this page.',
    ],
  },
];

function PrivacyPolicyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      updated="12 December 2026"
      intro="This policy explains what information RentFlow collects when you use our equipment rental website, how we use it and the choices you have."
      sections={sections}
    />
  );
}

export const Route = createFileRoute('/_customer/privacy')({
  head: () => ({ meta: [{ title: 'Privacy Policy · RentFlow' }] }),
  component: PrivacyPolicyPage,
});
