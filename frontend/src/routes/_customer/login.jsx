import { createFileRoute } from '@tanstack/react-router';
import CustomerLoginPage from '../../features/auth/CustomerLoginPage.jsx';

export const Route = createFileRoute('/_customer/login')({
  component: CustomerLoginPage,
});
