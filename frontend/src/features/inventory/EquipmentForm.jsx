import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import { buttonStyles, inputStyles } from '../../components/ui/styles.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { mapServerErrors, newRowId, toFormState, validateEquipmentForm } from './equipmentForm.js';

function Section({ title, description, children }) {
  return (
    <fieldset className="grid gap-6 border-t border-line py-8 md:grid-cols-[14rem_1fr]">
      <div>
        <legend className="text-sm font-semibold text-ink">{title}</legend>
        {description && <p className="mt-1 text-xs text-muted">{description}</p>}
      </div>
      <div className="min-w-0 space-y-5">{children}</div>
    </fieldset>
  );
}

function RowError({ message }) {
  return message ? <p className="mt-1 text-xs text-danger">{message}</p> : null;
}

/**
 * Create/edit form for equipment. `onSubmit(payload)` must return a promise;
 * API errors are mapped back onto the fields that caused them.
 */
export default function EquipmentForm({ equipment, categories, onSubmit, submitLabel, onCancel }) {
  const [form, setForm] = useState(() => toFormState(equipment));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);

  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));
  const setRow = (list, rowId, patch) =>
    setForm((f) => ({
      ...f,
      [list]: f[list].map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)),
    }));
  const addRow = (list, row) =>
    setForm((f) => ({ ...f, [list]: [...f[list], { ...row, rowId: newRowId() }] }));
  const removeRow = (list, rowId) =>
    setForm((f) => ({ ...f, [list]: f[list].filter((row) => row.rowId !== rowId) }));

  const categoryOptions = categories
    .filter((c) => c.status === 'active' || c.id === equipment?.category?.id)
    .map((c) => ({
      value: c.id,
      label: c.status === 'archived' ? `${c.name} (archived)` : c.name,
    }));

  async function handleSubmit(event) {
    event.preventDefault();
    const { errors: clientErrors, payload, rowMap } = validateEquipmentForm(form);
    setErrors(clientErrors);
    setMessage('');
    if (Object.keys(clientErrors).length > 0) {
      setMessage('Please correct the highlighted fields.');
      return;
    }

    setPending(true);
    try {
      await onSubmit(payload);
    } catch (error) {
      const result = formErrorsFrom(error);
      setErrors(mapServerErrors(result.fieldErrors, rowMap));
      setMessage(result.message);
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit}>
      <div className="pb-6">
        <FormMessage>{message}</FormMessage>
      </div>

      <Section title="Basics" description="How the item appears in the catalogue.">
        <TextField
          label="Name"
          name="name"
          value={form.name}
          onChange={set('name')}
          error={errors.name}
          required
        />
        <SelectField
          label="Category"
          name="category"
          value={form.category}
          onChange={set('category')}
          error={errors.category}
          options={categoryOptions}
          placeholder="Choose a category"
          required
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Brand"
            name="brand"
            value={form.brand}
            onChange={set('brand')}
            error={errors.brand}
          />
          <TextField
            label="Model"
            name="model"
            value={form.model}
            onChange={set('model')}
            error={errors.model}
          />
        </div>
        <TextAreaField
          label="Description"
          name="description"
          rows={5}
          value={form.description}
          onChange={set('description')}
          error={errors.description}
        />
        {equipment && (
          <p className="text-xs text-muted">
            Catalogue address: <code className="font-mono">/equipment/{equipment.slug}</code> (does
            not change when the name changes)
          </p>
        )}
      </Section>

      <Section title="Pricing" description="Whole Pakistani rupees. The hourly rate is optional.">
        <div className="grid gap-5 sm:grid-cols-3">
          <TextField
            label="Daily rate (PKR)"
            name="dailyRate"
            inputMode="numeric"
            value={form.dailyRate}
            onChange={set('dailyRate')}
            error={errors['pricing.dailyRate']}
            required
          />
          <TextField
            label="Hourly rate (PKR)"
            name="hourlyRate"
            inputMode="numeric"
            hint="Leave empty if not rented hourly"
            value={form.hourlyRate}
            onChange={set('hourlyRate')}
            error={errors['pricing.hourlyRate']}
          />
          <TextField
            label="Security deposit (PKR)"
            name="securityDeposit"
            inputMode="numeric"
            value={form.securityDeposit}
            onChange={set('securityDeposit')}
            error={errors['pricing.securityDeposit']}
            required
          />
        </div>
      </Section>

      <Section
        title="Specifications"
        description="Category-specific details such as sensor, mount or wattage. Empty rows are ignored."
      >
        <FormMessage>{errors.specifications}</FormMessage>
        <ul className="space-y-3">
          {form.specifications.map((row, index) => (
            <li key={row.rowId} className="grid grid-cols-[1fr_1.5fr_auto] items-start gap-2">
              <div>
                <input
                  aria-label={`Specification ${index + 1} name`}
                  placeholder="e.g. Sensor"
                  className={inputStyles}
                  value={row.key}
                  aria-invalid={errors[`spec:${row.rowId}:key`] ? true : undefined}
                  onChange={(e) => setRow('specifications', row.rowId, { key: e.target.value })}
                />
                <RowError message={errors[`spec:${row.rowId}:key`]} />
              </div>
              <div>
                <input
                  aria-label={`Specification ${index + 1} value`}
                  placeholder="e.g. 24 MP full-frame"
                  className={inputStyles}
                  value={row.value}
                  aria-invalid={errors[`spec:${row.rowId}:value`] ? true : undefined}
                  onChange={(e) => setRow('specifications', row.rowId, { value: e.target.value })}
                />
                <RowError message={errors[`spec:${row.rowId}:value`]} />
              </div>
              <button
                type="button"
                className={`${buttonStyles.ghost} mt-1.5`}
                aria-label={`Remove specification ${index + 1}`}
                onClick={() => removeRow('specifications', row.rowId)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={buttonStyles.small}
          onClick={() => addRow('specifications', { key: '', value: '' })}
        >
          Add specification
        </button>
      </Section>

      <Section title="Included accessories" description="What comes with every rental.">
        <FormMessage>{errors.includedAccessories}</FormMessage>
        {form.includedAccessories.length === 0 && (
          <p className="text-sm text-muted">No accessories listed.</p>
        )}
        <ul className="space-y-3">
          {form.includedAccessories.map((row, index) => (
            <li key={row.rowId} className="grid grid-cols-[1fr_auto] items-start gap-2">
              <div>
                <input
                  aria-label={`Accessory ${index + 1}`}
                  placeholder="e.g. Spare battery"
                  className={inputStyles}
                  value={row.value}
                  aria-invalid={errors[`acc:${row.rowId}`] ? true : undefined}
                  onChange={(e) =>
                    setRow('includedAccessories', row.rowId, { value: e.target.value })
                  }
                />
                <RowError message={errors[`acc:${row.rowId}`]} />
              </div>
              <button
                type="button"
                className={`${buttonStyles.ghost} mt-1.5`}
                aria-label={`Remove accessory ${index + 1}`}
                onClick={() => removeRow('includedAccessories', row.rowId)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={buttonStyles.small}
          onClick={() => addRow('includedAccessories', { value: '' })}
        >
          Add accessory
        </button>
      </Section>

      <div className="flex flex-wrap gap-3 border-t border-line py-6">
        <button type="submit" className={buttonStyles.primary} disabled={pending}>
          {pending ? 'Saving…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className={buttonStyles.secondary} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
