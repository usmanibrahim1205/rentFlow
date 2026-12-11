/**
 * Batch C: normalises user-written plain text (reviews, responses, messages, reports).
 * The text is stored and served as plain text and the frontend renders it as text (never
 * as HTML), so markup such as `<script>` is harmless and is kept verbatim. What is
 * removed: control characters (except line breaks and tabs), bidirectional override /
 * isolate characters (used to disguise text), and runs of blank lines.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const BIDI = /[‪-‮⁦-⁩‎‏]/g;

export function cleanText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(BIDI, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** "Casey Customer" → "Casey C." (privacy-safe public name). */
export function publicDisplayName(fullName) {
  const words = cleanText(fullName).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'RentFlow customer';
  const first = words[0].slice(0, 40);
  if (words.length === 1) return first;
  const initial = Array.from(words[words.length - 1])[0]?.toUpperCase() ?? '';
  return initial ? `${first} ${initial}.` : first;
}
