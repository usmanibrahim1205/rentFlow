import { createFileRoute } from '@tanstack/react-router';
import NotificationsPage from '../../../../features/notifications/NotificationsPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/notifications')({
  component: NotificationsPage,
});
