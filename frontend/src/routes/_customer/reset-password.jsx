import { createFileRoute } from '@tanstack/react-router';
import ResetPasswordPage from '../../features/auth/ResetPasswordPage.jsx';

export const Route = createFileRoute('/_customer/reset-password')({
  component: ResetPasswordPage,
});
