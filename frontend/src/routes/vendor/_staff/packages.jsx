import { createFileRoute } from '@tanstack/react-router';
import PackagesManagePage from '../../../features/vendor-reservations/PackagesManagePage.jsx';

export const Route = createFileRoute('/vendor/_staff/packages')({
  component: PackagesManagePage,
});
