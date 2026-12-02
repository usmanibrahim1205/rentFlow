import { createFileRoute } from '@tanstack/react-router';
import CategoriesPage from '../../../features/inventory/CategoriesPage.jsx';

export const Route = createFileRoute('/vendor/_staff/categories')({
  component: CategoriesPage,
});
