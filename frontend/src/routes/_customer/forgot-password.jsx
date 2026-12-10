import { createFileRoute } from '@tanstack/react-router';
import ForgotPasswordPage from '../../features/auth/ForgotPasswordPage.jsx';

export const Route = createFileRoute('/_customer/forgot-password')({
  component: ForgotPasswordPage,
});
