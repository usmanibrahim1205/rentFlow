import { createFileRoute } from '@tanstack/react-router';
import MessagesPage from '../../../../features/messaging/MessagesPage.jsx';

export const Route = createFileRoute('/vendor/_staff/messages/$conversationId')({
  component: () => <MessagesPage portal="vendor" />,
});
