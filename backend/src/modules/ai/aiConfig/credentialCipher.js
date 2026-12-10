import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Authenticated encryption for provider credentials stored in MongoDB
 * (AES-256-GCM, a fresh 96-bit IV per value, 128-bit tag).
 *
 * The 256-bit key comes from AI_CONFIG_ENCRYPTION_KEY when set, otherwise it
 * is derived from JWT_SECRET with HKDF-SHA256 under a purpose label of its own
 * (so it is never the signing key itself). `keyId` is a short fingerprint of
 * the key, stored next to each value: after a key rotation RentFlow can say
 * "the saved key was encrypted with a different key — enter it again" instead
 * of failing obscurely. Nothing here logs or returns plaintext.
 */
const ALGORITHM = 'aes-256-gcm';
const SALT = 'rentflow/ai-provider-credentials';
const INFO = 'v1';

export function deriveCredentialKey(env) {
  const material = env.AI_CONFIG_ENCRYPTION_KEY ?? env.JWT_SECRET;
  if (!material) throw new Error('No key material for credential encryption');
  return Buffer.from(hkdfSync('sha256', material, SALT, INFO, 32));
}

export function createCredentialCipher(env) {
  const key = deriveCredentialKey(env);
  const keyId = createHash('sha256').update(key).digest('hex').slice(0, 12);
  return {
    keyId,
    source: env.AI_CONFIG_ENCRYPTION_KEY ? 'AI_CONFIG_ENCRYPTION_KEY' : 'JWT_SECRET',
    encrypt(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
      return {
        ciphertext: ciphertext.toString('base64'),
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        keyId,
      };
    },
    /** Returns the plaintext, or null when the value cannot be authenticated with this key. */
    decrypt(secret) {
      if (!secret?.ciphertext || !secret.iv || !secret.tag) return null;
      if (secret.keyId && secret.keyId !== keyId) return null;
      try {
        const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(secret.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
        return Buffer.concat([
          decipher.update(Buffer.from(secret.ciphertext, 'base64')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        return null;
      }
    },
  };
}

/** "••••wxyz": the last four characters only, never more. */
export function maskKey(last4) {
  return last4 ? `••••${last4}` : null;
}
