import { createFileRoute } from '@tanstack/react-router';
import VerifyEmailPage from '../../features/auth/VerifyEmailPage.jsx';

export const Route = createFileRoute('/_customer/verify-email')({
  component: VerifyEmailPage,
});
