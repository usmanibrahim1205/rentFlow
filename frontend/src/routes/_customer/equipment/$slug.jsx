import { createFileRoute } from '@tanstack/react-router';
import EquipmentPage from '../../../features/catalog/EquipmentPage.jsx';

export const Route = createFileRoute('/_customer/equipment/$slug')({
  component: EquipmentPage,
});
