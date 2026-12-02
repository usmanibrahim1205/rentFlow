import { createFileRoute } from '@tanstack/react-router';
import InventoryListPage from '../../../../features/inventory/InventoryListPage.jsx';

export const Route = createFileRoute('/vendor/_staff/inventory/')({
  component: InventoryListPage,
});
