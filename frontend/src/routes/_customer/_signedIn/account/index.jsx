import { createFileRoute } from '@tanstack/react-router';
import CustomerProfilePage from '../../../../features/account/CustomerProfilePage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/')({
  component: CustomerProfilePage,
});
