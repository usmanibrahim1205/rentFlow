import { createFileRoute } from '@tanstack/react-router';
import VendorShell from '../../components/layout/vendor/VendorShell.jsx';
import RequireAuth from '../../features/auth/RequireAuth.jsx';

/** Vendor (business staff) portal: signed-in vendors only, inside VendorShell (Phase 9D). */
export const Route = createFileRoute('/vendor/_staff')({
  component: () => (
    <RequireAuth role="vendor" loginPath="/vendor/login">
      <VendorShell />
    </RequireAuth>
  ),
});
