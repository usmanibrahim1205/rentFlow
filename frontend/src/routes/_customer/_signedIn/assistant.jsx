import { createFileRoute } from '@tanstack/react-router';
import AssistantPage from '../../../features/assistant/AssistantPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/assistant')({
  component: AssistantPage,
});
