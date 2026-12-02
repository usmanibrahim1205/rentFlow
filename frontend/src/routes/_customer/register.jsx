import { createFileRoute } from '@tanstack/react-router';
import RegisterPage from '../../features/auth/RegisterPage.jsx';

export const Route = createFileRoute('/_customer/register')({
  component: RegisterPage,
});
