import { createFileRoute } from '@tanstack/react-router';
import UnitFormPage from '../../../../../../features/inventory/UnitFormPage.jsx';

export const Route = createFileRoute('/vendor/_staff/inventory/$equipmentId/units/new')({
  component: UnitFormPage,
});
