import { createFileRoute } from '@tanstack/react-router';
import VendorReservationDetailPage from '../../../../features/vendor-reservations/VendorReservationDetailPage.jsx';

export const Route = createFileRoute('/vendor/_staff/reservations/$reservationId')({
  component: VendorReservationDetailPage,
});
