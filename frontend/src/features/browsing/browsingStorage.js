/**
 * Browser storage for browsing features (Batch A). Holds listing kinds and slugs only —
 * never names, prices, stock or anything about an account.
 *
 * - Guest recently viewed (localStorage `rentflow.recent`): used ONLY while nobody is
 *   signed in. A signed-in customer's views go to their account and never touch this
 *   list. On sign-in the list is sent to the account once and then deleted, so the next
 *   person to sign in on this device cannot see it. Bounded: 20 entries, 30 days.
 * - Pending wishlist save (sessionStorage `rentflow.pendingSave`): the item a guest tried
 *   to save, kept through the sign-in redirect for at most 30 minutes in this tab.
 * - Legacy device-only saved list (localStorage `rentflow.saved`, before Batch A): read
 *   only to offer an explicit import; never merged automatically.
 */

export const GUEST_RECENT_KEY = 'rentflow.recent';
export const GUEST_RECENT_MAX = 20;
export const GUEST_RECENT_DAYS = 30;
const PENDING_SAVE_KEY = 'rentflow.pendingSave';
const PENDING_SAVE_TTL_MS = 30 * 60 * 1000;
const LEGACY_SAVED_KEY = 'rentflow.saved';
const DAY_MS = 24 * 60 * 60 * 1000;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KINDS = new Set(['equipment', 'package']);

const validEntry = (e) =>
  e && KINDS.has(e.kind) && typeof e.slug === 'string' && SLUG.test(e.slug) && e.slug.length <= 80;

function readJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function writeJson(storage, key, value) {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable (private mode, quota): the feature simply remembers nothing.
  }
}
const local = () => (typeof localStorage === 'undefined' ? null : localStorage);
const session = () => (typeof sessionStorage === 'undefined' ? null : sessionStorage);

// ---- guest recently viewed ----------------------------------------------------------------

const listeners = new Set();
let cachedRaw;
let cached = [];

/** Guest history, newest first, expired and malformed entries dropped (stable snapshot). */
export function readGuestRecent(now = Date.now()) {
  const store = local();
  let raw;
  try {
    raw = store?.getItem(GUEST_RECENT_KEY) ?? null;
  } catch {
    return cached;
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  const parsed = readJson(store, GUEST_RECENT_KEY);
  cached = (Array.isArray(parsed) ? parsed : [])
    .filter(validEntry)
    .filter((e) => {
      const t = Date.parse(e.viewedAt);
      return Number.isFinite(t) && t > now - GUEST_RECENT_DAYS * DAY_MS;
    })
    .slice(0, GUEST_RECENT_MAX);
  return cached;
}

function writeGuestRecent(list) {
  const store = local();
  if (store) writeJson(store, GUEST_RECENT_KEY, list.length ? list : null);
  listeners.forEach((listener) => listener());
}

export function addGuestRecent(kind, slug, now = new Date()) {
  if (!validEntry({ kind, slug })) return;
  const rest = readGuestRecent().filter((e) => !(e.kind === kind && e.slug === slug));
  writeGuestRecent(
    [{ kind, slug, viewedAt: now.toISOString() }, ...rest].slice(0, GUEST_RECENT_MAX),
  );
}

export function removeGuestRecent(kind, slug) {
  writeGuestRecent(readGuestRecent().filter((e) => !(e.kind === kind && e.slug === slug)));
}

export const clearGuestRecent = () => writeGuestRecent([]);

export function subscribeGuestRecent(listener) {
  listeners.add(listener);
  const onStorage = (event) => {
    if (event.key === GUEST_RECENT_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

// ---- pending wishlist save -----------------------------------------------------------------

export function setPendingSave({ kind, slug, name }, now = Date.now()) {
  const store = session();
  if (store && validEntry({ kind, slug })) {
    writeJson(store, PENDING_SAVE_KEY, {
      kind,
      slug,
      name: String(name ?? '').slice(0, 120),
      at: now,
    });
  }
}

/** Returns and removes the pending save (null when none, malformed or expired). */
export function takePendingSave(now = Date.now()) {
  const store = session();
  if (!store) return null;
  const value = readJson(store, PENDING_SAVE_KEY);
  writeJson(store, PENDING_SAVE_KEY, null);
  if (!validEntry(value) || typeof value.at !== 'number' || now - value.at > PENDING_SAVE_TTL_MS) {
    return null;
  }
  return value;
}

// ---- legacy device-only saved list -----------------------------------------------------------

export function readLegacySaved() {
  const store = local();
  const parsed = store ? readJson(store, LEGACY_SAVED_KEY) : null;
  return (Array.isArray(parsed) ? parsed : [])
    .filter((slug) => typeof slug === 'string' && SLUG.test(slug))
    .slice(0, 60);
}

export function clearLegacySaved() {
  const store = local();
  if (store) writeJson(store, LEGACY_SAVED_KEY, null);
}
