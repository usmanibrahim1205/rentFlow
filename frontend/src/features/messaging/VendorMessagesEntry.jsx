import { ExternalLink, Headset, Inbox, MessageCircle } from 'lucide-react';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { api } from '../../lib/api/client.js';
import { useResource } from '../../lib/useResource.js';
import MessagesPage from './MessagesPage.jsx';

const POINTS = [
  {
    icon: Inbox,
    title: 'Every customer conversation',
    text: 'Questions about listings and rentals arrive in the “RentFlow Customer Support” inbox, with the customer, the item and the earlier messages.',
  },
  {
    icon: MessageCircle,
    title: 'Replies reach the customer’s RentFlow inbox',
    text: 'What you send there appears in the customer’s Messages page as the shop, with unread badges and read receipts kept in step.',
  },
  {
    icon: Headset,
    title: 'Flo stays out of it',
    text: 'The assistant never answers these conversations; they are between your shop and the customer.',
  },
];

/**
 * Vendor portal Messages. Once the RentFlow support desk (Chatwoot) handles customer ↔
 * shop messages, this page links there instead of offering a second inbox. Until then —
 * or if the desk cannot be reached — the built-in inbox is shown as before.
 */
export default function VendorMessagesEntry() {
  const desk = useResource(
    (signal) => api.get('/vendor/support-desk', { signal }).then((r) => r.supportDesk),
    'vendor-support-desk',
  );
  if (desk.status === 'loading' && !desk.data) return null;
  // Desk not in use (or unreachable): the built-in inbox, exactly as before.
  if (!desk.data?.enabled || !desk.data.messagesUrl) return <MessagesPage portal="vendor" />;
  return (
    <div className="space-y-6 pt-2 pb-10">
      <WorkspaceHeader
        title="Messages"
        description="Customer messages are answered in the RentFlow support desk."
        actions={
          <a
            href={desk.data.messagesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass('primary', 'md')}
          >
            Open customer messages
            <ExternalLink aria-hidden="true" />
          </a>
        }
      />
      <ul className="grid gap-3 md:grid-cols-3">
        {POINTS.map(({ icon: Icon, title, text }) => (
          <li key={title} className="rounded-xl border border-line bg-surface p-4 shadow-card">
            <Icon aria-hidden="true" strokeWidth={1.8} className="size-5 text-forest" />
            <p className="mt-3 text-sm font-semibold text-ink">{title}</p>
            <p className="mt-1 text-sm text-ink-soft">{text}</p>
          </li>
        ))}
      </ul>
      <p className="text-sm text-ink-soft">
        Sign in at{' '}
        <a
          href={desk.data.dashboardUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-forest underline underline-offset-2"
        >
          {desk.data.dashboardUrl?.replace(/^https?:\/\//, '')}
        </a>{' '}
        with the support desk account RentFlow gave you. Earlier conversations were copied there;
        nothing was deleted.
      </p>
    </div>
  );
}
