import { useNavigate, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import { useResource } from '../../lib/useResource.js';
import EquipmentForm from './EquipmentForm.jsx';
import { inventoryApi } from './inventory.api.js';

/** `/vendor/inventory/new` and `/vendor/inventory/:equipmentId/edit`. */
export default function EquipmentFormPage() {
  const { equipmentId } = useParams();
  const navigate = useNavigate();
  const isEdit = Boolean(equipmentId);

  const resource = useResource(
    async (signal) => {
      const [categories, equipment] = await Promise.all([
        inventoryApi.categories('all', { signal }),
        isEdit ? inventoryApi.equipment(equipmentId, { signal }) : null,
      ]);
      return { categories: categories.items, equipment: equipment?.equipment ?? null };
    },
    `equipment-form:${equipmentId ?? 'new'}`,
  );

  const back = isEdit
    ? { to: `/vendor/inventory/${equipmentId}`, label: 'Back to equipment' }
    : { to: '/vendor/inventory', label: 'Inventory' };

  if (resource.status === 'loading') return <LoadingState label="Loading form" />;
  if (resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="the equipment form" />
      </div>
    );
  }

  const { categories, equipment } = resource.data;
  const hasActiveCategory = categories.some((c) => c.status === 'active');

  async function save(payload) {
    const { equipment: saved } = isEdit
      ? await inventoryApi.updateEquipment(equipmentId, payload)
      : await inventoryApi.createEquipment(payload);
    navigate(`/vendor/inventory/${saved.id}`, { replace: isEdit });
  }

  return (
    <div className="max-w-4xl">
      <PageHeader back={back} title={isEdit ? `Edit ${equipment.name}` : 'Add equipment'} />
      {!hasActiveCategory && !isEdit ? (
        <p role="alert" className="border border-line px-4 py-4 text-sm text-ink-soft">
          Create a category first — every equipment item belongs to an active category.
        </p>
      ) : (
        <EquipmentForm
          equipment={equipment}
          categories={categories}
          submitLabel={isEdit ? 'Save changes' : 'Create equipment'}
          onSubmit={save}
          onCancel={() => navigate(back.to)}
        />
      )}
    </div>
  );
}
