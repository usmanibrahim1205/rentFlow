import { useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Button from '../../components/ui/Button.jsx';
import { CONDITION_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { FormActions, FormSection } from './EquipmentForm.jsx';
import { inventoryApi } from './inventory.api.js';
import { WorkspaceHeader } from './ui.jsx';
import { todayIso as today, validateUnitForm } from './validation.js';

const CONDITION_OPTIONS = Object.entries(CONDITION_LABELS).map(([value, label]) => ({
  value,
  label,
}));

function toForm(unit) {
  return {
    assetCode: unit?.assetCode ?? '',
    serialNumber: unit?.serialNumber ?? '',
    conditionGrade: unit?.conditionGrade ?? 'good',
    conditionNotes: unit?.conditionNotes ?? '',
    acquiredOn: unit?.acquiredOn ?? '',
    internalNotes: unit?.internalNotes ?? '',
  };
}

function UnitForm({ unit, equipmentName, onSubmit, onCancel, submitLabel }) {
  const [form, setForm] = useState(() => toForm(unit));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const retired = unit?.status === 'retired';
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    const clientErrors = retired ? {} : validateUnitForm(form);
    setErrors(clientErrors);
    setMessage('');
    if (Object.keys(clientErrors).length) return;

    // Retired units only accept note changes.
    const payload = retired
      ? { conditionNotes: form.conditionNotes.trim(), internalNotes: form.internalNotes.trim() }
      : {
          assetCode: form.assetCode.trim().toUpperCase(),
          serialNumber: form.serialNumber.trim(),
          conditionGrade: form.conditionGrade,
          conditionNotes: form.conditionNotes.trim(),
          acquiredOn: form.acquiredOn || null,
          internalNotes: form.internalNotes.trim(),
        };

    setPending(true);
    try {
      await onSubmit(payload);
    } catch (error) {
      const result = formErrorsFrom(error);
      setErrors(result.fieldErrors);
      setMessage(result.message);
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit} aria-label="Unit details" className="space-y-4">
      <div className="space-y-3 empty:hidden">
        <FormMessage>{message}</FormMessage>
        {retired && (
          <p className="rounded-lg bg-sunken px-3 py-2.5 text-sm text-ink-soft">
            This unit is retired. Only its notes can be changed.
          </p>
        )}
      </div>
      <FormSection title="Equipment" description="The catalogue item this unit belongs to.">
        <p className="text-sm text-ink">{equipmentName}</p>
      </FormSection>
      <FormSection
        title="Identification"
        description="The label on the physical item. Asset codes are unique across the shop."
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Asset code"
            name="assetCode"
            hint="2–40 letters, numbers and hyphens."
            value={form.assetCode}
            onChange={set('assetCode')}
            error={errors.assetCode}
            disabled={retired}
            required
          />
          <TextField
            label="Serial number"
            name="serialNumber"
            optional
            value={form.serialNumber}
            onChange={set('serialNumber')}
            error={errors.serialNumber}
            disabled={retired}
          />
        </div>
      </FormSection>
      <FormSection title="Acquisition" description="When the shop acquired the item, if known.">
        <TextField
          label="Acquired on"
          name="acquiredOn"
          type="date"
          optional
          className="sm:max-w-xs"
          max={today()}
          value={form.acquiredOn}
          onChange={set('acquiredOn')}
          error={errors.acquiredOn}
          disabled={retired}
        />
      </FormSection>
      <FormSection
        title="Condition"
        description="The unit's current physical condition. Operational status (maintenance, retirement) is changed on the unit page."
      >
        <SelectField
          label="Condition grade"
          name="conditionGrade"
          className="sm:max-w-xs"
          value={form.conditionGrade}
          onChange={set('conditionGrade')}
          error={errors.conditionGrade}
          options={CONDITION_OPTIONS}
          disabled={retired}
        />
        <TextAreaField
          label="Condition notes"
          name="conditionNotes"
          rows={3}
          value={form.conditionNotes}
          onChange={set('conditionNotes')}
          error={errors.conditionNotes}
        />
      </FormSection>
      <FormSection title="Internal notes" description="Visible to staff only.">
        <TextAreaField
          label="Internal notes"
          name="internalNotes"
          rows={3}
          value={form.internalNotes}
          onChange={set('internalNotes')}
          error={errors.internalNotes}
        />
      </FormSection>
      <FormActions>
        <Button type="submit" loading={pending} loadingLabel="Saving…">
          {submitLabel}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </FormActions>
    </form>
  );
}

/** `/vendor/inventory/:equipmentId/units/new` and `/vendor/units/:unitId/edit`. */
export default function UnitFormPage() {
  const { equipmentId, unitId } = useParams({ strict: false });
  const navigate = useNavigate();
  const isEdit = Boolean(unitId);

  const resource = useResource(
    async (signal) => {
      if (isEdit) {
        const { unit } = await inventoryApi.unit(unitId, { signal });
        const { equipment } = await inventoryApi.equipment(unit.equipment, { signal });
        return { unit, equipment };
      }
      const { equipment } = await inventoryApi.equipment(equipmentId, { signal });
      return { unit: null, equipment };
    },
    `unit-form:${unitId ?? equipmentId}`,
  );

  if (!resource.data && resource.status === 'loading')
    return <LoadingState label="Loading unit form" />;
  if (!resource.data && resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this unit" />
      </div>
    );
  }

  const { unit, equipment } = resource.data;
  const back = isEdit
    ? { to: `/vendor/units/${unit.id}`, label: `Unit ${unit.assetCode}` }
    : { to: `/vendor/inventory/${equipment.id}`, label: equipment.name };

  async function save(payload) {
    if (isEdit) {
      await inventoryApi.updateUnit(unit.id, payload);
      navigate({ href: back.to, replace: true });
    } else {
      await inventoryApi.createUnit(equipment.id, payload);
      navigate({ href: back.to });
    }
  }

  return (
    <div className="max-w-5xl space-y-5 pt-4 pb-10 sm:pt-6">
      <WorkspaceHeader
        back={back}
        title={isEdit ? `Edit unit ${unit.assetCode}` : `Add a unit of ${equipment.name}`}
        description="A physical item with its own asset code, condition and history."
      />
      <UnitForm
        unit={unit}
        equipmentName={equipment.name}
        submitLabel={isEdit ? 'Save unit' : 'Add unit'}
        onSubmit={save}
        onCancel={() => navigate({ href: back.to })}
      />
    </div>
  );
}
