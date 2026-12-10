import { createFileRoute } from '@tanstack/react-router';
import MessagesPage from '../../../../../features/messaging/MessagesPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/messages/')({
  component: () => <MessagesPage portal="customer" />,
});
