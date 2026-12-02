import { createFileRoute } from '@tanstack/react-router';
import PackagePage from '../../../features/rental/PackagePage.jsx';

export const Route = createFileRoute('/_customer/packages/$slug')({
  component: PackagePage,
});
