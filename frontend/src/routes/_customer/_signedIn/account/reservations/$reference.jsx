import { createFileRoute } from '@tanstack/react-router';
import ReservationDetailPage from '../../../../../features/rental/ReservationDetailPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/reservations/$reference')({
  component: ReservationDetailPage,
});
