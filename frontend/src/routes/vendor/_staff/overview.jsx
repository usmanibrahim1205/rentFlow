import { createFileRoute } from '@tanstack/react-router';
import VendorOverviewPage from '../../../portals/vendor/VendorOverviewPage.jsx';

export const Route = createFileRoute('/vendor/_staff/overview')({
  component: VendorOverviewPage,
});
