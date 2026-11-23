// Client-side checks for inventory forms. They give quick feedback only;
// the API validates everything again.

export const MAX_IMAGES = 8;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Checks a file before upload; the server re-checks type (by content) and size. */
export function checkImageFile(file) {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
    return `${file.name}: use a JPEG, PNG or WebP image`;
  }
  if (file.size > MAX_IMAGE_BYTES) return `${file.name}: images must be 5 MB or smaller`;
  return null;
}

const ASSET_CODE = /^[A-Za-z0-9][A-Za-z0-9-]{1,39}$/;

export const todayIso = () => new Date().toISOString().slice(0, 10);

export function validateUnitForm(form) {
  const errors = {};
  if (!ASSET_CODE.test(form.assetCode.trim())) {
    errors.assetCode = 'Use 2–40 letters, numbers and hyphens (e.g. CAM-A7IV-001)';
  }
  if (form.acquiredOn && form.acquiredOn > todayIso()) {
    errors.acquiredOn = 'Acquisition date cannot be in the future';
  }
  return errors;
}
