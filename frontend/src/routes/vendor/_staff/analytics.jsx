import { createFileRoute } from '@tanstack/react-router';
import AnalyticsPage from '../../../features/vendor-ai/AnalyticsPage.jsx';

export const Route = createFileRoute('/vendor/_staff/analytics')({
  component: AnalyticsPage,
});
