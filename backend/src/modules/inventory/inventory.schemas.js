import mongoose from 'mongoose';
import { z } from 'zod';
import { MAX_ACCESSORIES, MAX_PRICE_PKR, MAX_SPECIFICATIONS } from './equipment.model.js';
import { CONDITION_GRADES, UNIT_STATUSES } from './unit.model.js';

// ---- primitives ------------------------------------------------------------

const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/u;
// Multi-line text may contain tab, line feed and carriage return, but no other control characters.
const ALLOWED_IN_PARAGRAPHS = new Set(['\t', '\n', '\r']);
const hasDisallowedControlChars = (value) =>
  [...value].some((char) => CONTROL_CHARS.test(char) && !ALLOWED_IN_PARAGRAPHS.has(char));
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ASSET_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{1,39}$/;

export const objectId = (label = 'id') =>
  z
    .string({ error: `${label} is required` })
    .refine((value) => /^[a-f0-9]{24}$/i.test(value) && mongoose.isValidObjectId(value), {
      message: `Invalid ${label}`,
    });

/** Single-line text: trimmed, inner whitespace collapsed, no control characters. */
const line = (label, { min = 0, max }) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .transform((value) => value.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(min, min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`)
        .max(max, `${label} must be at most ${max} characters`)
        .refine((value) => !CONTROL_CHARS.test(value), `${label} contains invalid characters`),
    );

/** Multi-line text: trimmed, newlines kept, other control characters rejected. */
const paragraph = (label, max) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .refine((value) => !hasDisallowedControlChars(value), `${label} contains invalid characters`);

const slug = (max) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .min(2, 'Slug must be at least 2 characters')
    .max(max, `Slug must be at most ${max} characters`)
    .regex(SLUG_PATTERN, 'Use lowercase letters, numbers and single hyphens');

/** Whole PKR amount sent as a JSON number. */
const pkr = (label) =>
  z
    .number({ error: `${label} must be a number` })
    .int(`${label} must be a whole number of rupees`)
    .min(0, `${label} cannot be negative`)
    .max(MAX_PRICE_PKR, `${label} must be at most Rs ${MAX_PRICE_PKR.toLocaleString('en-US')}`);

/** Treats empty query-string values (`?category=`) as absent. */
const param = (schema) => z.preprocess((value) => (value === '' ? undefined : value), schema);

const nonEmpty = (schema) =>
  schema.refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

function rejectDuplicates(getKey, message) {
  return (list, ctx) => {
    const seen = new Set();
    list.forEach((item, index) => {
      const key = getKey(item).toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [index], message });
      seen.add(key);
    });
  };
}

// ---- categories --------------------------------------------------------------

const categoryFields = {
  name: line('Name', { min: 2, max: 60 }),
  slug: slug(60),
  description: paragraph('Description', 500),
};

export const categoryCreateSchema = z.strictObject({
  name: categoryFields.name,
  slug: categoryFields.slug.optional(),
  description: categoryFields.description.optional(),
});

export const categoryUpdateSchema = nonEmpty(z.strictObject(categoryFields).partial());

export const categoryListQuery = z.object({
  status: param(z.enum(['active', 'archived', 'all']).default('all')),
});

// ---- equipment -------------------------------------------------------------

const specificationsSchema = z
  .array(
    z.strictObject({
      key: line('Specification name', { min: 1, max: 60 }),
      value: line('Specification value', { min: 1, max: 200 }),
    }),
  )
  .max(MAX_SPECIFICATIONS, `At most ${MAX_SPECIFICATIONS} specifications`)
  .superRefine(rejectDuplicates((spec) => spec.key, 'Specification names must be unique'));

const accessoriesSchema = z
  .array(line('Accessory', { min: 1, max: 120 }))
  .max(MAX_ACCESSORIES, `At most ${MAX_ACCESSORIES} accessories`)
  .superRefine(rejectDuplicates((item) => item, 'Accessories must be unique'));

const pricingFields = {
  dailyRate: pkr('Daily rate').min(1, 'Daily rate must be at least Rs 1'),
  hourlyRate: pkr('Hourly rate').nullable(),
  securityDeposit: pkr('Security deposit'),
};

const equipmentFields = {
  name: line('Name', { min: 2, max: 120 }),
  category: objectId('category'),
  brand: line('Brand', { max: 60 }),
  model: line('Model', { max: 80 }),
  description: paragraph('Description', 5000),
  specifications: specificationsSchema,
  includedAccessories: accessoriesSchema,
  accessoryReplacementPrices: z
    .array(
      z.strictObject({
        name: line('Accessory', { min: 1, max: 120 }),
        price: z.number().int().min(0).max(MAX_PRICE_PKR),
      }),
    )
    .max(MAX_ACCESSORIES, `At most ${MAX_ACCESSORIES} accessory prices`)
    .superRefine(rejectDuplicates((item) => item.name.toLowerCase(), 'Each accessory once')),
};

export const equipmentCreateSchema = z.strictObject({
  ...equipmentFields,
  brand: equipmentFields.brand.default(''),
  model: equipmentFields.model.default(''),
  description: equipmentFields.description.default(''),
  specifications: specificationsSchema.default([]),
  includedAccessories: accessoriesSchema.default([]),
  accessoryReplacementPrices: equipmentFields.accessoryReplacementPrices.default([]),
  slug: slug(80).optional(),
  pricing: z.strictObject({
    ...pricingFields,
    hourlyRate: pricingFields.hourlyRate.default(null),
  }),
});

export const equipmentUpdateSchema = nonEmpty(
  z
    .strictObject({
      ...equipmentFields,
      pricing: nonEmpty(z.strictObject(pricingFields).partial()),
    })
    .partial(),
);

const pagination = (defaultLimit, maxLimit) => ({
  page: param(z.coerce.number().int().min(1).max(10_000).default(1)),
  limit: param(z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit)),
});

const search = param(z.string().trim().max(100, 'Search is too long').optional());
const stock = param(z.enum(['available', 'unavailable']).optional());

export const vendorEquipmentQuery = z.object({
  search,
  category: param(objectId('category').optional()),
  status: param(z.enum(['active', 'archived', 'all']).default('active')),
  stock,
  sort: param(z.enum(['name', 'newest', 'updated', 'price-asc', 'price-desc']).default('name')),
  ...pagination(20, 100),
});

const priceParam = param(
  z
    .string()
    .regex(/^\d{1,8}$/)
    .transform(Number)
    .pipe(pkr('Price'))
    .optional(),
);

export const catalogEquipmentQuery = z
  .object({
    search,
    category: param(
      z.preprocess(
        (value) => (typeof value === 'string' && value.length <= 4096 ? value.split(',') : value),
        z.array(slug(60)).min(1).max(500).optional(),
      ),
    ),
    stock,
    brand: param(equipmentFields.brand.optional()),
    minPrice: priceParam,
    maxPrice: priceParam,
    sort: param(
      z.enum(['name', 'newest', 'price-asc', 'price-desc', 'popular', 'rating']).default('name'),
    ),
    ...pagination(12, 48),
  })
  .refine(
    ({ minPrice, maxPrice }) =>
      minPrice === undefined || maxPrice === undefined || minPrice <= maxPrice,
    { path: ['maxPrice'], message: 'Maximum price must be at least the minimum price' },
  );

// ---- physical units --------------------------------------------------------

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  // A real calendar day: 2025-02-30 must not roll over to 2 March (Phase 10A).
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'Not a valid calendar date')
  .transform((value) => new Date(`${value}T00:00:00.000Z`))
  .refine((date) => date.getTime() <= Date.now(), 'Acquisition date cannot be in the future');

const unitFields = {
  assetCode: z
    .string({ error: 'Asset code is required' })
    .trim()
    .toUpperCase()
    .regex(ASSET_CODE_PATTERN, 'Asset codes use 2–40 letters, numbers and hyphens'),
  serialNumber: line('Serial number', { max: 80 }),
  conditionGrade: z.enum(CONDITION_GRADES, { error: 'Choose a condition grade' }),
  conditionNotes: paragraph('Condition notes', 1000),
  acquiredOn: dateOnly.nullable(),
  internalNotes: paragraph('Internal notes', 2000),
};

export const unitCreateSchema = z.strictObject({
  assetCode: unitFields.assetCode,
  serialNumber: unitFields.serialNumber.default(''),
  conditionGrade: unitFields.conditionGrade.default('good'),
  conditionNotes: unitFields.conditionNotes.default(''),
  acquiredOn: unitFields.acquiredOn.default(null),
  internalNotes: unitFields.internalNotes.default(''),
});

// `status` is deliberately absent: it only changes through the status endpoint.
export const unitUpdateSchema = nonEmpty(z.strictObject(unitFields).partial());

export const unitStatusSchema = z.strictObject({
  status: z.enum(UNIT_STATUSES, { error: 'Choose a valid status' }),
});

export const unitListQuery = z.object({
  status: param(z.enum([...UNIT_STATUSES, 'all']).default('all')),
});

// ---- route params ----------------------------------------------------------

export const idParams = z.object({ id: objectId() });
export const imageParams = z.object({ id: objectId(), imageId: objectId('image id') });
export const slugParams = z.object({ slug: z.string().trim().toLowerCase().max(80) });

// Shared primitives for other modules (packages).
export { line as textLine, paragraph as textParagraph, slug as slugSchema };
