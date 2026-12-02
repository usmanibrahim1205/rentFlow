import { createFileRoute } from '@tanstack/react-router';
import PackagesPage from '../../../features/rental/PackagesPage.jsx';

export const Route = createFileRoute('/_customer/packages/')({
  component: PackagesPage,
});
