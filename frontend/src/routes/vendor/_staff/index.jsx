import { createFileRoute } from '@tanstack/react-router';
import VendorDashboardPage from '../../../features/operations/VendorDashboardPage.jsx';

export const Route = createFileRoute('/vendor/_staff/')({
  component: VendorDashboardPage,
});
