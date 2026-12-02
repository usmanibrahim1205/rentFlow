import { createFileRoute } from '@tanstack/react-router';
import NotificationsPage from '../../../features/notifications/NotificationsPage.jsx';

export const Route = createFileRoute('/vendor/_staff/notifications')({
  component: NotificationsPage,
});
