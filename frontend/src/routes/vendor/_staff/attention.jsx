import { createFileRoute } from '@tanstack/react-router';
import AutopilotPage from '../../../features/operations/AutopilotPage.jsx';

export const Route = createFileRoute('/vendor/_staff/attention')({
  component: AutopilotPage,
});
