import { createFileRoute } from '@tanstack/react-router';
import MaintenancePage from '../../../features/operations/MaintenancePage.jsx';

export const Route = createFileRoute('/vendor/_staff/maintenance')({
  component: MaintenancePage,
});
