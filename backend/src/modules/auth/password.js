import argon2 from 'argon2';

// OWASP-recommended Argon2id baseline: 19 MiB memory, 2 iterations, 1 lane.
const HASH_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});

export function hashPassword(password) {
  return argon2.hash(password, HASH_OPTIONS);
}

export async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    // Malformed hash: treat as a failed verification, never as success.
    return false;
  }
}

// Verifying against a throwaway hash when an email is unknown keeps login
// timing similar for existing and non-existing accounts.
let dummyHashPromise;
export async function verifyAgainstDummy(password) {
  dummyHashPromise ??= hashPassword('rentflow-timing-equaliser-not-a-real-password');
  await verifyPassword(await dummyHashPromise, password);
  return false;
}
