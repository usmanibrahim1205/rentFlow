import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/_customer/_signedIn/account/messages/')({
  validateSearch: (search) => (search.start === 'support' ? { start: 'support' } : {}),
});
