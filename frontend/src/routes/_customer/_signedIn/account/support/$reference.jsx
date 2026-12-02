import { createFileRoute } from '@tanstack/react-router';
import { CustomerSupportDetailPage } from '../../../../../features/assistant/SupportPages.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/support/$reference')({
  component: CustomerSupportDetailPage,
});
