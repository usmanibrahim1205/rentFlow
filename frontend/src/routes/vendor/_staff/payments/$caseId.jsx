import { createFileRoute } from '@tanstack/react-router';
import VendorPaymentCasePage from '../../../../features/payments/VendorPaymentCasePage.jsx';

export const Route = createFileRoute('/vendor/_staff/payments/$caseId')({
  component: VendorPaymentCasePage,
});
