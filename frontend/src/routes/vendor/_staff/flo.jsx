import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/vendor/_staff/flo')({
  // The vendor shell keeps the conversation mounted when changing surfaces.
  component: () => null,
});
