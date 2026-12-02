import { createFileRoute } from '@tanstack/react-router';
import NotFoundPage from '../../pages/NotFoundPage.jsx';

export const Route = createFileRoute('/vendor/$')({
  component: NotFoundPage,
});
