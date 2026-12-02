import { createFileRoute } from '@tanstack/react-router';
import EquipmentFormPage from '../../../../../features/inventory/EquipmentFormPage.jsx';

export const Route = createFileRoute('/vendor/_staff/inventory/$equipmentId/edit')({
  component: EquipmentFormPage,
});
