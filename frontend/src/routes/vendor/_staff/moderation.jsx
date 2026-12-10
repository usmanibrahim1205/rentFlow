import { createFileRoute } from '@tanstack/react-router';
import ModerationPage from '../../../features/reviews/ModerationPage.jsx';

export const Route = createFileRoute('/vendor/_staff/moderation')({
  component: ModerationPage,
});
