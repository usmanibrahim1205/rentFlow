import { createFileRoute } from '@tanstack/react-router';
import VendorReservationsPage from '../../../../features/vendor-reservations/VendorReservationsPage.jsx';

export const Route = createFileRoute('/vendor/_staff/reservations/')({
  component: VendorReservationsPage,
});
