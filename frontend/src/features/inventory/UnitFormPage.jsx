import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { CONDITION_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from './inventory.api.js';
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

function UnitForm({ unit, onSubmit, onCancel, submitLabel }) {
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
    <form noValidate onSubmit={handleSubmit} className="max-w-2xl space-y-5 pb-10">
      <FormMessage>{message}</FormMessage>
      {retired && (
        <p className="border-l-2 border-line pl-3 text-sm text-ink-soft">
          This unit is retired. Only its notes can be changed.
        </p>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          label="Asset code"
          name="assetCode"
          hint="The label on the physical item. Must be unique."
          value={form.assetCode}
          onChange={set('assetCode')}
          error={errors.assetCode}
          disabled={retired}
          required
        />
        <TextField
          label="Serial number"
          name="serialNumber"
          value={form.serialNumber}
          onChange={set('serialNumber')}
          error={errors.serialNumber}
          disabled={retired}
        />
        <SelectField
          label="Condition"
          name="conditionGrade"
          value={form.conditionGrade}
          onChange={set('conditionGrade')}
          error={errors.conditionGrade}
          options={CONDITION_OPTIONS}
          disabled={retired}
        />
        <TextField
          label="Acquired on"
          name="acquiredOn"
          type="date"
          max={today()}
          value={form.acquiredOn}
          onChange={set('acquiredOn')}
          error={errors.acquiredOn}
          disabled={retired}
        />
      </div>
      <TextAreaField
        label="Condition notes"
        name="conditionNotes"
        rows={3}
        value={form.conditionNotes}
        onChange={set('conditionNotes')}
        error={errors.conditionNotes}
      />
      <TextAreaField
        label="Internal notes"
        name="internalNotes"
        rows={3}
        hint="Visible to staff only."
        value={form.internalNotes}
        onChange={set('internalNotes')}
        error={errors.internalNotes}
      />
      <div className="flex flex-wrap gap-3 pt-2">
        <button type="submit" className={buttonStyles.primary} disabled={pending}>
          {pending ? 'Saving…' : submitLabel}
        </button>
        <button type="button" className={buttonStyles.secondary} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** `/vendor/inventory/:equipmentId/units/new` and `/vendor/units/:unitId/edit`. */
export default function UnitFormPage() {
  const { equipmentId, unitId } = useParams();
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

  if (resource.status === 'loading') return <LoadingState label="Loading" />;
  if (resource.status === 'error') {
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
      navigate(back.to, { replace: true });
    } else {
      await inventoryApi.createUnit(equipment.id, payload);
      navigate(back.to);
    }
  }

  return (
    <div>
      <PageHeader
        back={back}
        title={isEdit ? `Edit unit ${unit.assetCode}` : `Add a unit of ${equipment.name}`}
      />
      <UnitForm
        unit={unit}
        submitLabel={isEdit ? 'Save unit' : 'Add unit'}
        onSubmit={save}
        onCancel={() => navigate(back.to)}
      />
    </div>
  );
}
