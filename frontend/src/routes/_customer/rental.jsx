import { createFileRoute } from '@tanstack/react-router';
import RentalPage from '../../features/rental/RentalPage.jsx';

export const Route = createFileRoute('/_customer/rental')({
  component: RentalPage,
});
