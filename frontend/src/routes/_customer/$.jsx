import { createFileRoute } from '@tanstack/react-router';
import NotFoundPage from '../../pages/NotFoundPage.jsx';

export const Route = createFileRoute('/_customer/$')({
  component: NotFoundPage,
});
