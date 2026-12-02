import { createFileRoute } from '@tanstack/react-router';
import OperationsSettingsPage from '../../../features/operations/OperationsSettingsPage.jsx';

export const Route = createFileRoute('/vendor/_staff/settings')({
  component: OperationsSettingsPage,
});
