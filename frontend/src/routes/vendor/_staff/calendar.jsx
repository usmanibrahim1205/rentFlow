import { createFileRoute } from '@tanstack/react-router';
import VendorCalendarPage from '../../../features/vendor-reservations/VendorCalendarPage.jsx';

export const Route = createFileRoute('/vendor/_staff/calendar')({
  component: VendorCalendarPage,
});
