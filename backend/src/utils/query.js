import mongoose from 'mongoose';

/**
 * Marks a server-built query operator object (e.g. `{ $in: ids }`) as trusted.
 * Mongoose's global `sanitizeFilter` otherwise neutralises every `$` operator
 * in filters — which is exactly what protects us from operators smuggled in
 * through user input, so only wrap objects the server constructs itself.
 */
export const op = (operator) => mongoose.trusted(operator);

/** Escapes user input for safe use inside a RegExp (no ReDoS, no injection). */
export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive "contains" matcher across several fields. */
export function containsAny(fields, text) {
  const pattern = new RegExp(escapeRegex(text), 'i');
  return fields.map((field) => ({ [field]: pattern }));
}

/** Runs a paginated find + count and returns `{ items, pagination }`. */
export async function paginate(query, countQuery, { page, limit }) {
  const [items, total] = await Promise.all([
    query.skip((page - 1) * limit).limit(limit),
    countQuery,
  ]);
  return {
    items,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}
