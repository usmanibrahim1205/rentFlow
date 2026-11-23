import { ApiError } from './api/client.js';

/**
 * Splits an API error into per-field messages (from VALIDATION_ERROR details)
 * and a form-level message for everything else.
 */
export function formErrorsFrom(error) {
  if (!(error instanceof ApiError)) {
    return { fieldErrors: {}, message: 'Something went wrong. Please try again.' };
  }

  const fieldErrors = {};
  let unmatched = false;
  for (const detail of error.details ?? []) {
    if (detail.path && !fieldErrors[detail.path]) fieldErrors[detail.path] = detail.message;
    else if (!detail.path) unmatched = true;
  }

  const hasFieldErrors = Object.keys(fieldErrors).length > 0;
  const message =
    hasFieldErrors && !unmatched ? 'Please correct the highlighted fields.' : error.message;
  return { fieldErrors, message };
}

// Light client-side checks for quick feedback. The server validates everything again.
export const checks = {
  email: (value) =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? undefined : 'Enter a valid email address',
  newPassword: (value) =>
    value.length >= 8 ? undefined : 'Password must be at least 8 characters',
  required: (label) => (value) => (value.trim() ? undefined : `${label} is required`),
  fullName: (value) =>
    value.trim().length >= 2 ? undefined : 'Full name must be at least 2 characters',
};

/** Runs `{ field: check }` against values; returns only the failing fields. */
export function validateFields(values, rules) {
  const errors = {};
  for (const [field, check] of Object.entries(rules)) {
    const message = check(values[field] ?? '');
    if (message) errors[field] = message;
  }
  return errors;
}

/** Only follow redirects to paths inside this app (prevents open redirects). */
export function safeRedirectPath(location) {
  const path = location?.pathname;
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return null;
  return `${path}${location.search ?? ''}${location.hash ?? ''}`;
}
