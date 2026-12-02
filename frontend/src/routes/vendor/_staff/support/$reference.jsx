import { createFileRoute } from '@tanstack/react-router';
import VendorSupportPage from '../../../../features/assistant/VendorSupportPage.jsx';

export const Route = createFileRoute('/vendor/_staff/support/$reference')({
  component: VendorSupportPage,
});
