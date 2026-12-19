import { createFileRoute } from '@tanstack/react-router';
import VendorPaymentsPage from '../../../../features/payments/VendorPaymentsPage.jsx';

export const Route = createFileRoute('/vendor/_staff/payments/')({
  component: VendorPaymentsPage,
});
