import { createFileRoute } from '@tanstack/react-router';
import WaitlistPage from '../../../../features/notifications/WaitlistPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/waitlist')({
  component: WaitlistPage,
});
