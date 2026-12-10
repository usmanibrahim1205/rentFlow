import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Secrets for account-security challenges (automation Milestones A and C).
 *
 * - Link tokens: 256 random bits, base64url. Only an HMAC of the token is stored.
 * - One-time codes: 6 decimal digits from crypto.randomInt. Also stored as an HMAC
 *   (keyed with a server secret), so a database copy alone cannot be brute-forced
 *   offline against the small code space.
 * - Delivery payload: the raw token / code must reach the delivery mechanism (Express
 *   worker or n8n) once. It is kept AES-256-GCM encrypted on the delivery job and is
 *   deleted as soon as the job finishes, the challenge is used, superseded or expires.
 *
 * Keys are derived from ACCOUNT_SECURITY_KEY when set, otherwise from JWT_SECRET, with
 * HKDF-SHA256 under purpose labels of their own (never the signing key itself).
 */

const derive = (env, purpose) => {
  const material = env.ACCOUNT_SECURITY_KEY ?? env.JWT_SECRET;
  if (!material) throw new Error('No key material for account-security secrets');
  return Buffer.from(
    hkdfSync('sha256', material, `rentflow/account-security/${purpose}`, 'v1', 32),
  );
};

const cache = new WeakMap();
function keys(env) {
  let entry = cache.get(env);
  if (!entry) {
    const delivery = derive(env, 'delivery-payload');
    entry = {
      pepper: derive(env, 'challenge-hash'),
      delivery,
      deliveryKeyId: createHash('sha256').update(delivery).digest('hex').slice(0, 12),
    };
    cache.set(env, entry);
  }
  return entry;
}

export const TOKEN_BYTES = 32;
export const CODE_DIGITS = 6;

/** A URL-safe single-use link token (43 characters). */
export const newLinkToken = () => randomBytes(TOKEN_BYTES).toString('base64url');

/** A uniformly random 6-digit code ("000000"–"999999"). */
export const newCode = () => String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, '0');

/** What is stored instead of the secret: HMAC-SHA256(purpose|secret), hex. */
export function secretHash(env, purpose, secret) {
  return createHmac('sha256', keys(env).pepper)
    .update(`${purpose}|${String(secret)}`)
    .digest('hex');
}

export function hashesEqual(a, b) {
  const x = Buffer.from(String(a ?? ''), 'hex');
  const y = Buffer.from(String(b ?? ''), 'hex');
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

/** Well-formed link token (exactly what newLinkToken produces). */
export const isLinkToken = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const isCode = (value) => typeof value === 'string' && /^\d{6}$/.test(value);

/** Encrypts the delivery payload ({ token } or { code }) for the job. */
export function sealPayload(env, payload) {
  const { delivery, deliveryKeyId } = keys(env);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', delivery, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    keyId: deliveryKeyId,
  };
}

/** The payload, or null when it is missing, was wiped, or cannot be authenticated. */
export function openPayload(env, sealed) {
  if (!sealed?.ciphertext || !sealed.iv || !sealed.tag) return null;
  const { delivery, deliveryKeyId } = keys(env);
  if (sealed.keyId && sealed.keyId !== deliveryKeyId) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', delivery, Buffer.from(sealed.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8'),
    );
  } catch {
    return null;
  }
}

/** Correlation hash for audit records (never the raw value): first 16 hex of SHA-256. */
export const auditHash = (value) =>
  value ? createHash('sha256').update(String(value)).digest('hex').slice(0, 16) : null;
