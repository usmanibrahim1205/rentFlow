import { createFileRoute } from '@tanstack/react-router';
import AutomationPage from '../../../features/notifications/AutomationPage.jsx';

export const Route = createFileRoute('/vendor/_staff/automation')({
  component: AutomationPage,
});
