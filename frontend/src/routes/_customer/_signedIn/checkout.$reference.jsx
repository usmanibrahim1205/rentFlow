import { createFileRoute } from '@tanstack/react-router';
import CheckoutPaymentPage from '../../../features/rental/CheckoutPaymentPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/checkout/$reference')({
  component: CheckoutPaymentPage,
});
