import { createFileRoute } from '@tanstack/react-router';
import ProfilePage from '../../../features/account/ProfilePage.jsx';

export const Route = createFileRoute('/vendor/_staff/account')({
  component: ProfilePage,
});
