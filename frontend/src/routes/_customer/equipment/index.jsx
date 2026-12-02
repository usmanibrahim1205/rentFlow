import { createFileRoute } from '@tanstack/react-router';
import CatalogPage from '../../../features/catalog/CatalogPage.jsx';

export const Route = createFileRoute('/_customer/equipment/')({
  component: CatalogPage,
});
