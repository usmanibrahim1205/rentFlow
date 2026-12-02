import { createFileRoute } from '@tanstack/react-router';
import { CustomerSupportListPage } from '../../../../../features/assistant/SupportPages.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/support/')({
  component: CustomerSupportListPage,
});
