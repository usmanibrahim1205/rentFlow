/**
 * Phone numbers are stored in E.164 form: "+" then 8–15 digits, no spaces.
 *
 * Accepted input (spaces, dashes, dots and brackets are ignored):
 *   03001234567      Pakistani mobile, national format  → +923001234567
 *   923001234567     Pakistani mobile without "+"       → +923001234567
 *   00923001234567   international "00" prefix           → +923001234567
 *   +923001234567    already E.164 (any country)         → unchanged
 * Anything else is rejected (returns null).
 */
export function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim().replace(/[\s\-.()]/g, '');
  if (value === '') return null;
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  if (/^03\d{9}$/.test(value)) value = `+92${value.slice(1)}`;
  else if (/^923\d{9}$/.test(value)) value = `+${value}`;
  if (!/^\+[1-9]\d{7,14}$/.test(value)) return null;
  // Pakistani numbers must be mobile numbers (+92 3xx xxxxxxx) for WhatsApp.
  if (value.startsWith('+92') && !/^\+923\d{9}$/.test(value)) return null;
  return value;
}

/** "+923001234567" → "+92•••••••567" (for logs and the vendor automation view). */
export function maskPhone(phone) {
  if (!phone) return '';
  return `${phone.slice(0, 3)}${'•'.repeat(Math.max(0, phone.length - 6))}${phone.slice(-3)}`;
}

/** "casey@example.com" → "c•••@example.com" */
export function maskEmail(email) {
  if (!email) return '';
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain ?? ''}`;
}
