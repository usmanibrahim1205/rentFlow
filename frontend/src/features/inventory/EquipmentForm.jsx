import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import { controlStyles } from '../../components/ui/styles.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { MAX_IMAGES } from './validation.js';
import { mapServerErrors, newRowId, toFormState, validateEquipmentForm } from './equipmentForm.js';

/**
 * One form section: title and guidance on the left (desktop), fields on the
 * right; a single column on phones. A fieldset, so screen readers announce the
 * section name with every field in it.
 */
export function FormSection({ title, description, children }) {
  // The legend is the fieldset's first child (so it names the group) and floated,
  // which makes it an ordinary grid item instead of a border caption.
  return (
    <fieldset className="grid min-w-0 gap-x-8 gap-y-1 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5 md:grid-cols-[13rem_minmax(0,1fr)] md:grid-rows-[auto_1fr]">
      <legend className="float-left p-0 text-base leading-6 font-semibold tracking-[-0.01em] text-ink md:col-start-1 md:row-start-1">
        {title}
      </legend>
      {description && (
        <p className="text-[0.8125rem] leading-5 text-muted md:col-start-1 md:row-start-2">
          {description}
        </p>
      )}
      <div className="mt-3 min-w-0 space-y-5 md:col-start-2 md:row-span-2 md:row-start-1 md:mt-0">
        {children}
      </div>
    </fieldset>
  );
}

/** Action bar under a sectioned form (submit first, then cancel). */
export function FormActions({ children }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-card sm:px-5">
      {children}
    </div>
  );
}

function RowError({ id, message }) {
  return message ? (
    <p id={id} className="mt-1 type-caption font-medium text-danger-ink">
      <span className="sr-only">Error: </span>
      {message}
    </p>
  ) : null;
}

const rowInput = `block min-h-10 w-full ${controlStyles}`;

/**
 * Create/edit form for equipment. `onSubmit(payload)` must return a promise;
 * API errors are mapped back onto the fields that caused them. Images are
 * managed on the equipment page (`imagesSlot` renders that manager in edit mode).
 */
export default function EquipmentForm({
  equipment,
  categories,
  onSubmit,
  submitLabel,
  onCancel,
  imagesSlot,
}) {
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
    <form noValidate onSubmit={handleSubmit} aria-label="Equipment details" className="space-y-4">
      <div className="empty:hidden">
        <FormMessage>{message}</FormMessage>
      </div>

      <FormSection title="Basic information" description="How the item is named in the catalogue.">
        <TextField
          label="Name"
          name="name"
          value={form.name}
          onChange={set('name')}
          error={errors.name}
          required
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Brand"
            name="brand"
            optional
            value={form.brand}
            onChange={set('brand')}
            error={errors.brand}
          />
          <TextField
            label="Model"
            name="model"
            optional
            value={form.model}
            onChange={set('model')}
            error={errors.model}
          />
        </div>
      </FormSection>

      <FormSection
        title="Category and identification"
        description="Every item belongs to one active category."
      >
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
        {equipment && (
          <p className="text-sm text-ink-soft">
            Catalogue address: <code className="font-mono">/equipment/{equipment.slug}</code>. It
            does not change when the name changes.
          </p>
        )}
      </FormSection>

      <FormSection title="Description" description="Shown on the equipment page.">
        <TextAreaField
          label="Description"
          name="description"
          rows={5}
          value={form.description}
          onChange={set('description')}
          error={errors.description}
        />
      </FormSection>

      <FormSection
        title="Specifications"
        description="Details such as sensor, mount or wattage. Each needs a name and a value; empty rows are ignored."
      >
        <FormMessage>{errors.specifications}</FormMessage>
        <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_2.5rem] gap-2 type-caption text-muted sm:grid">
          <span>Name</span>
          <span>Value</span>
        </div>
        <ul className="space-y-3">
          {form.specifications.map((row, index) => {
            const keyError = errors[`spec:${row.rowId}:key`];
            const valueError = errors[`spec:${row.rowId}:value`];
            return (
              <li
                key={row.rowId}
                className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_2.5rem]"
              >
                <div className="min-w-0">
                  <input
                    aria-label={`Specification ${index + 1} name`}
                    placeholder="e.g. Sensor"
                    className={rowInput}
                    value={row.key}
                    aria-invalid={keyError ? true : undefined}
                    aria-describedby={keyError ? `spec-${row.rowId}-key` : undefined}
                    onChange={(e) => setRow('specifications', row.rowId, { key: e.target.value })}
                  />
                  <RowError id={`spec-${row.rowId}-key`} message={keyError} />
                </div>
                <div className="order-3 col-span-1 min-w-0 sm:order-none">
                  <input
                    aria-label={`Specification ${index + 1} value`}
                    placeholder="e.g. 24 MP full-frame"
                    className={rowInput}
                    value={row.value}
                    aria-invalid={valueError ? true : undefined}
                    aria-describedby={valueError ? `spec-${row.rowId}-value` : undefined}
                    onChange={(e) => setRow('specifications', row.rowId, { value: e.target.value })}
                  />
                  <RowError id={`spec-${row.rowId}-value`} message={valueError} />
                </div>
                <IconButton
                  icon={X}
                  label={`Remove specification ${index + 1}`}
                  onClick={() => removeRow('specifications', row.rowId)}
                />
              </li>
            );
          })}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          icon={Plus}
          onClick={() => addRow('specifications', { key: '', value: '' })}
        >
          Add specification
        </Button>
      </FormSection>

      <FormSection
        title="Included accessories"
        description="What comes with every rental; staff check these at preparation and return. A replacement price lets a missing item be charged automatically; without one, staff decide."
      >
        <FormMessage>{errors.includedAccessories}</FormMessage>
        {form.includedAccessories.length === 0 && (
          <p className="text-sm text-muted">No accessories listed.</p>
        )}
        <ul className="space-y-3">
          {form.includedAccessories.map((row, index) => {
            const error = errors[`acc:${row.rowId}`];
            return (
              <li
                key={row.rowId}
                className="grid grid-cols-[minmax(0,1fr)_7rem_2.5rem] items-start gap-2"
              >
                <div className="min-w-0">
                  <input
                    aria-label={`Accessory ${index + 1}`}
                    placeholder="e.g. Spare battery"
                    className={rowInput}
                    value={row.value}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `acc-${row.rowId}` : undefined}
                    onChange={(e) =>
                      setRow('includedAccessories', row.rowId, { value: e.target.value })
                    }
                  />
                  <RowError id={`acc-${row.rowId}`} message={error} />
                </div>
                <input
                  aria-label={`Replacement price of accessory ${index + 1} (PKR)`}
                  placeholder="Price (Rs)"
                  inputMode="numeric"
                  className={rowInput}
                  value={row.price ?? ''}
                  onChange={(e) =>
                    setRow('includedAccessories', row.rowId, { price: e.target.value })
                  }
                />
                <IconButton
                  icon={X}
                  label={`Remove accessory ${index + 1}`}
                  onClick={() => removeRow('includedAccessories', row.rowId)}
                />
              </li>
            );
          })}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          icon={Plus}
          onClick={() => addRow('includedAccessories', { value: '', price: '' })}
        >
          Add accessory
        </Button>
      </FormSection>

      <FormSection
        title="Rental pricing"
        description="Whole Pakistani rupees. Customers are quoted for their exact dates."
      >
        <div className="grid gap-5 sm:grid-cols-2">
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
            optional
            hint="Leave empty if not rented hourly."
            value={form.hourlyRate}
            onChange={set('hourlyRate')}
            error={errors['pricing.hourlyRate']}
          />
        </div>
      </FormSection>

      <FormSection
        title="Security deposit"
        description="Refundable. Held separately from rental charges and never counted as revenue."
      >
        <TextField
          label="Security deposit (PKR)"
          name="securityDeposit"
          inputMode="numeric"
          className="sm:max-w-xs"
          value={form.securityDeposit}
          onChange={set('securityDeposit')}
          error={errors['pricing.securityDeposit']}
          required
        />
      </FormSection>

      <FormSection
        title="Equipment images"
        description={`Up to ${MAX_IMAGES} photos; the first becomes the primary image. Photo changes are saved immediately.`}
      >
        {imagesSlot ?? (
          <p className="text-sm text-ink-soft">
            Photos are added on the equipment page after it is created — you are taken there when
            you save.
          </p>
        )}
      </FormSection>

      <FormActions>
        <Button type="submit" loading={pending} loadingLabel="Saving…">
          {submitLabel}
        </Button>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </FormActions>
    </form>
  );
}
