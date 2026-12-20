// Pure helpers for the equipment form: conversion between the API shape and
// the editable form state, and client-side validation (the server validates
// everything again).

let rowSequence = 0;
export const newRowId = () => `row-${++rowSequence}`;

export function toFormState(equipment) {
  const specs = equipment?.specifications ?? [];
  return {
    name: equipment?.name ?? '',
    category: equipment?.category?.id ?? '',
    brand: equipment?.brand ?? '',
    model: equipment?.model ?? '',
    description: equipment?.description ?? '',
    dailyRate: equipment ? String(equipment.pricing.dailyRate) : '',
    hourlyRate: equipment?.pricing.hourlyRate == null ? '' : String(equipment.pricing.hourlyRate),
    securityDeposit: equipment ? String(equipment.pricing.securityDeposit) : '',
    specifications: (specs.length ? specs : [{ key: '', value: '' }]).map((spec) => ({
      ...spec,
      rowId: newRowId(),
    })),
    includedAccessories: (equipment?.includedAccessories ?? []).map((value) => {
      const price = (equipment?.accessoryReplacementPrices ?? []).find(
        (p) => p.name.toLowerCase() === value.toLowerCase(),
      )?.price;
      return { value, price: price == null ? '' : String(price), rowId: newRowId() };
    }),
  };
}

const WHOLE_NUMBER = /^\d+$/;

function parseAmount(raw, label, { required, min = 0 }) {
  const value = raw.replace(/[,\s]/g, '');
  if (value === '') return required ? { error: `${label} is required` } : { value: null };
  if (!WHOLE_NUMBER.test(value)) return { error: `${label} must be a whole number of rupees` };
  const amount = Number(value);
  if (amount < min) return { error: `${label} must be at least Rs ${min}` };
  if (amount > 10_000_000) return { error: `${label} must be at most Rs 10,000,000` };
  return { value: amount };
}

/**
 * Validates the form. Returns `{ errors, payload, rowMap }` where errors are
 * keyed by field (`name`, `pricing.dailyRate`, `spec:<rowId>:key`, `acc:<rowId>`)
 * and rowMap translates server array indexes back to row ids.
 */
export function validateEquipmentForm(form) {
  const errors = {};
  const name = form.name.trim();
  if (name.length < 2) errors.name = 'Name must be at least 2 characters';
  if (!form.category) errors.category = 'Choose a category';

  const daily = parseAmount(form.dailyRate, 'Daily rate', { required: true, min: 1 });
  const hourly = parseAmount(form.hourlyRate, 'Hourly rate', { required: false });
  const deposit = parseAmount(form.securityDeposit, 'Security deposit', { required: true });
  if (daily.error) errors['pricing.dailyRate'] = daily.error;
  if (hourly.error) errors['pricing.hourlyRate'] = hourly.error;
  if (deposit.error) errors['pricing.securityDeposit'] = deposit.error;

  const specifications = [];
  const specRows = [];
  const seenKeys = new Set();
  for (const row of form.specifications) {
    const key = row.key.trim();
    const value = row.value.trim();
    if (!key && !value) continue; // blank rows are ignored
    if (!key) errors[`spec:${row.rowId}:key`] = 'Name is required';
    if (!value) errors[`spec:${row.rowId}:value`] = 'Value is required';
    if (key && seenKeys.has(key.toLowerCase())) {
      errors[`spec:${row.rowId}:key`] = 'Specification names must be unique';
    }
    seenKeys.add(key.toLowerCase());
    specifications.push({ key, value });
    specRows.push(row.rowId);
  }

  const includedAccessories = [];
  const accessoryReplacementPrices = [];
  const accessoryRows = [];
  const seenAccessories = new Set();
  for (const row of form.includedAccessories) {
    const value = row.value.trim();
    if (!value) continue;
    if (seenAccessories.has(value.toLowerCase())) {
      errors[`acc:${row.rowId}`] = 'Accessories must be unique';
    }
    seenAccessories.add(value.toLowerCase());
    includedAccessories.push(value);
    accessoryRows.push(row.rowId);
    // Optional replacement price: missing items are charged automatically only when priced.
    const price = parseAmount(row.price ?? '', 'Replacement price', { required: false, min: 1 });
    if (price.error) errors[`acc:${row.rowId}`] = price.error;
    else if (price.value != null)
      accessoryReplacementPrices.push({ name: value, price: price.value });
  }

  return {
    errors,
    rowMap: { specifications: specRows, includedAccessories: accessoryRows },
    payload: {
      name,
      category: form.category,
      brand: form.brand.trim(),
      model: form.model.trim(),
      description: form.description.trim(),
      specifications,
      includedAccessories,
      accessoryReplacementPrices,
      pricing: {
        dailyRate: daily.value,
        hourlyRate: hourly.value ?? null,
        securityDeposit: deposit.value,
      },
    },
  };
}

/** Converts server validation paths (`specifications.2.value`) to form error keys. */
export function mapServerErrors(fieldErrors, rowMap) {
  const mapped = {};
  for (const [path, message] of Object.entries(fieldErrors)) {
    const spec = path.match(/^specifications\.(\d+)(?:\.(key|value))?$/);
    const accessory = path.match(/^includedAccessories\.(\d+)$/);
    if (spec && rowMap.specifications[spec[1]]) {
      mapped[`spec:${rowMap.specifications[spec[1]]}:${spec[2] ?? 'key'}`] = message;
    } else if (accessory && rowMap.includedAccessories[accessory[1]]) {
      mapped[`acc:${rowMap.includedAccessories[accessory[1]]}`] = message;
    } else {
      mapped[path] = message;
    }
  }
  return mapped;
}
