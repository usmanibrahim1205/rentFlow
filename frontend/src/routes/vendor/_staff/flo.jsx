import { createFileRoute } from '@tanstack/react-router';
import BusinessAssistantPage from '../../../features/business-assistant/BusinessAssistantPage.jsx';

export const Route = createFileRoute('/vendor/_staff/flo')({
  component: BusinessAssistantPage,
});
