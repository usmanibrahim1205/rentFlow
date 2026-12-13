import { createFileRoute } from '@tanstack/react-router';
import VendorMessagesEntry from '../../../../features/messaging/VendorMessagesEntry.jsx';

export const Route = createFileRoute('/vendor/_staff/messages/$conversationId')({
  component: VendorMessagesEntry,
});
