import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { openPayload, sealPayload, secretHash } from '../accountSecurity/secrets.js';

/**
 * Batch E secrets, built on the account-security key material (HKDF, AES-256-GCM):
 * keyed phone hashes for lookup, sealed phone numbers, link-code hashes, and WAHA
 * webhook HMAC verification.
 */

/** Lookup key for a WhatsApp number (E.164). Keyed: a database copy cannot enumerate it. */
export const phoneHash = (env, phone) => secretHash(env, 'whatsapp-phone', phone);
export const sealPhone = (env, phone) => sealPayload(env, { phone });
export const openPhone = (env, sealed) => openPayload(env, sealed)?.phone ?? null;

// Unambiguous alphabet (no 0/O, 1/I/L): 31^8 ≈ 8.5 × 10^11 codes.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** A link code such as "4K7Q-M2XP". */
export function newLinkCode() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += ALPHABET[randomInt(0, ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Canonical form of a code typed by a person ("4k7q m2xp" → "4K7Q-M2XP"), or null. */
export function canonicalLinkCode(value) {
  const compact = String(value ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
  if (!/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/.test(compact)) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

export const linkCodeHash = (env, code) => secretHash(env, 'whatsapp-link-code', code);

/**
 * WAHA webhook HMAC (`X-Webhook-Hmac`, hex HMAC-SHA512 of the raw body with the key set in
 * the WAHA webhook configuration). Constant-time comparison.
 */
export function verifyWahaHmac(rawBody, presented, key, algorithm = 'sha512') {
  if (!key || !presented || !Buffer.isBuffer(rawBody)) return false;
  if (algorithm !== 'sha512') return false;
  const expected = createHmac('sha512', key).update(rawBody).digest('hex');
  const a = Buffer.from(String(presented).trim().toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Correlation hash for audit records (never the raw value). */
export const correlation = (value) =>
  value ? createHash('sha256').update(String(value)).digest('hex').slice(0, 16) : null;
