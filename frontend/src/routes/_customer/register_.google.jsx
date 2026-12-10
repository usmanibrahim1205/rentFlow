import { createFileRoute } from '@tanstack/react-router';
import GoogleSignupPage from '../../features/auth/google/GoogleSignupPage.jsx';

/** Completing a first-time Google registration (Batch A). Not nested in /register. */
export const Route = createFileRoute('/_customer/register_/google')({
  component: GoogleSignupPage,
});
