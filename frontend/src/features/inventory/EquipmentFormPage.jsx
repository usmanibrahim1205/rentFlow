import { useNavigate, useParams } from '@tanstack/react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { useResource } from '../../lib/useResource.js';
import EquipmentForm from './EquipmentForm.jsx';
import ImageManager from './ImageManager.jsx';
import { inventoryApi } from './inventory.api.js';
import { WorkspaceHeader } from './ui.jsx';

/** `/vendor/inventory/new` and `/vendor/inventory/:equipmentId/edit`. */
export default function EquipmentFormPage() {
  const { equipmentId } = useParams({ strict: false });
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
    : { to: '/vendor/inventory', label: 'Equipment' };

  if (!resource.data && resource.status === 'loading') return <LoadingState label="Loading form" />;
  if (!resource.data && resource.status === 'error') {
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
    navigate({ to: `/vendor/inventory/${saved.id}`, replace: isEdit });
  }

  return (
    <div className="max-w-5xl space-y-5 pt-4 pb-10 sm:pt-6">
      <WorkspaceHeader
        back={back}
        title={isEdit ? `Edit ${equipment.name}` : 'Add equipment'}
        description={
          isEdit
            ? 'Changes apply to new quotes; confirmed reservations keep their agreed prices.'
            : 'A catalogue item. Physical units are added after it is created.'
        }
      />
      {!hasActiveCategory && !isEdit ? (
        <EmptyState title="Create a category first">
          Every equipment item belongs to an active category.
        </EmptyState>
      ) : (
        <EquipmentForm
          equipment={equipment}
          categories={categories}
          submitLabel={isEdit ? 'Save changes' : 'Create equipment'}
          onSubmit={save}
          onCancel={() => navigate({ href: back.to })}
          imagesSlot={
            isEdit ? (
              <ImageManager
                equipment={equipment}
                onChange={(updated) => resource.setData({ categories, equipment: updated })}
              />
            ) : null
          }
        />
      )}
    </div>
  );
}
