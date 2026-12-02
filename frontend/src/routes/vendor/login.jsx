import { createFileRoute } from '@tanstack/react-router';
import VendorLoginPage from '../../features/auth/VendorLoginPage.jsx';

export const Route = createFileRoute('/vendor/login')({
  component: VendorLoginPage,
});
