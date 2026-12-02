import { createFileRoute } from '@tanstack/react-router';
import CustomerHomePage from '../../portals/customer/CustomerHomePage.jsx';

export const Route = createFileRoute('/_customer/')({
  staticData: { fullBleed: true },
  component: CustomerHomePage,
});
