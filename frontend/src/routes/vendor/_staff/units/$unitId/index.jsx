import { createFileRoute } from '@tanstack/react-router';
import UnitDetailPage from '../../../../../features/inventory/UnitDetailPage.jsx';

export const Route = createFileRoute('/vendor/_staff/units/$unitId/')({
  component: UnitDetailPage,
});
