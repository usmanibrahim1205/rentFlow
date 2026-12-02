import { createFileRoute } from '@tanstack/react-router';
import MyReservationsPage from '../../../../../features/rental/MyReservationsPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/reservations/')({
  component: MyReservationsPage,
});
