import { createFileRoute } from '@tanstack/react-router';
import EquipmentDetailPage from '../../../../../features/inventory/EquipmentDetailPage.jsx';

export const Route = createFileRoute('/vendor/_staff/inventory/$equipmentId/')({
  component: EquipmentDetailPage,
});
