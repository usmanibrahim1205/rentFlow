import { useSyncExternalStore } from 'react';

/**
 * One conversation lifecycle for BOTH Ask RentFlow interfaces (the floating
 * mini chat and the full `/assistant` page).
 *
 * The bug this fixes: each interface kept its own copy of the active
 * conversation. Deleting a conversation on the full page left the mini chat
 * holding the deleted id and its messages (also remembered in sessionStorage),
 * so the next message failed with "Conversation not found".
 *
 * Now every deletion goes through `conversationDeleted()`, which
 *   - tombstones the id (stale requests and late answers for it are ignored,
 *     and a remembered id can never restore it),
 *   - clears the remembered id from sessionStorage,
 *   - notifies every subscriber (the mini chat provider resets at once).
 *
 * The store is per signed-in customer: `resetConversationLifecycle()` runs when
 * the account changes or signs out, so nothing crosses accounts.
 */

const STORAGE_PREFIX = 'rentflow.assistant.conversation:';
let owner = null;
const deleted = new Set();
const listeners = new Set();

function emit(event) {
  for (const listener of [...listeners]) listener(event);
}

/** Persisted active conversation id (per customer, per tab). Never a deleted one. */
export const rememberedConversation = {
  get(userId) {
    if (!userId) return null;
    try {
      const id = sessionStorage.getItem(STORAGE_PREFIX + userId);
      return id && !deleted.has(id) ? id : null;
    } catch {
      return null;
    }
  },
  set(userId, id) {
    if (!userId) return;
    try {
      if (id && !deleted.has(id)) sessionStorage.setItem(STORAGE_PREFIX + userId, id);
      else sessionStorage.removeItem(STORAGE_PREFIX + userId);
    } catch {
      // Storage unavailable (private mode): state lives in memory only.
    }
  },
  clear(userId) {
    if (!userId) return;
    try {
      sessionStorage.removeItem(STORAGE_PREFIX + userId);
    } catch {
      // ignore
    }
  },
};

export function isConversationDeleted(id) {
  return Boolean(id) && deleted.has(id);
}

/**
 * Records that a conversation no longer exists (deleted here, elsewhere, or a
 * genuine 404 from the API) and tells both interfaces.
 */
export function conversationDeleted(id, { userId = owner } = {}) {
  if (!id) return;
  deleted.add(id);
  try {
    if (userId && sessionStorage.getItem(STORAGE_PREFIX + userId) === id) {
      sessionStorage.removeItem(STORAGE_PREFIX + userId);
    }
  } catch {
    // ignore
  }
  emit({ type: 'deleted', id });
}

/** The full page switched to (or started) a conversation: the mini chat follows. */
export function conversationActivated(id, messages = null) {
  if (id && deleted.has(id)) return;
  emit({ type: 'activated', id: id ?? null, messages });
}

/** Messages were added to a conversation by one interface: the other refreshes them. */
export function conversationUpdated(id, messages) {
  if (!id || deleted.has(id)) return;
  emit({ type: 'updated', id, messages });
}

export function subscribeConversations(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Account changed or signed out: forget everything from the previous account. */
export function resetConversationLifecycle(nextOwner = null) {
  if (owner === nextOwner) return;
  if (owner) rememberedConversation.clear(owner);
  owner = nextOwner;
  deleted.clear();
  proposals.clear();
  eventPlans.clear();
  actions.clear();
  emitProposals();
}

/** Forgets everything (a fresh tab). Used by tests between cases. */
export function clearConversationLifecycle() {
  owner = null;
  deleted.clear();
  proposals.clear();
  eventPlans.clear();
  actions.clear();
  emitProposals();
}

/** A 404 for a conversation the customer believed was theirs: it is gone. */
export function isConversationGone(error) {
  return error?.status === 404 && (error.code === 'NOT_FOUND' || !error.code);
}

// ---- rental proposal cards (shared live state) -------------------------------------------

// A proposal card can be on screen twice (mini chat and full page). Its live
// state after confirm / change / cancel is shared so both show the same thing.
const proposals = new Map();
const proposalListeners = new Set();
let proposalVersion = 0;

function emitProposals() {
  proposalVersion += 1;
  for (const listener of [...proposalListeners]) listener();
}

export function publishProposal(id, state) {
  if (!id) return;
  proposals.set(id, { ...(proposals.get(id) ?? {}), ...state });
  emitProposals();
}

function subscribeProposals(listener) {
  proposalListeners.add(listener);
  return () => proposalListeners.delete(listener);
}

/** Live state of a proposal card ({ proposal, submission, replacedBy }) or null. */
export function useProposalState(id) {
  useSyncExternalStore(
    subscribeProposals,
    () => proposalVersion,
    () => 0,
  );
  return id ? (proposals.get(id) ?? null) : null;
}

// ---- event plans (shared live state) ------------------------------------------------------

// An event plan card can also be on screen twice. Each change returns a NEW plan
// (the old one is superseded on the server), so the live state is keyed by the
// plan id first shown in the message: { plan, proposal } is the latest version.
// Uses the proposal listeners: one store, one version counter.
const eventPlans = new Map();

export function publishEventPlan(id, state) {
  if (!id) return;
  eventPlans.set(id, { ...(eventPlans.get(id) ?? {}), ...state });
  emitProposals();
}

/** Live state of an event plan card ({ plan, proposal }) or null. */
export function useEventPlanState(id) {
  useSyncExternalStore(
    subscribeProposals,
    () => proposalVersion,
    () => 0,
  );
  return id ? (eventPlans.get(id) ?? null) : null;
}

// ---- Batch AI-1: rental action cards (shared live state) ------------------------------------

// A confirmation card (cancel, extension request, revised terms) can also be on screen in both
// chats. Keyed by the action id first shown: { action, replacedBy, notice }.
const actions = new Map();

export function publishAction(id, state) {
  if (!id) return;
  actions.set(id, { ...(actions.get(id) ?? {}), ...state });
  emitProposals();
}

/** Live state of an action card or null. */
export function useActionState(id) {
  useSyncExternalStore(
    subscribeProposals,
    () => proposalVersion,
    () => 0,
  );
  return id ? (actions.get(id) ?? null) : null;
}

const OPEN = new Set(['proposed', 'unavailable']);

/**
 * Batch AI-1: when a reply brings a newer rental request card, the server has already
 * superseded every older open request in that conversation (and older action cards for the
 * same action on the same rental). Mirror that at once in both chats, so an outdated card
 * never offers its Confirm button until the next reload. Cards with live state (submitted,
 * replaced after a terms change) are left alone.
 */
export function retireSupersededCards(previous = [], incoming = []) {
  const fresh = incoming.map((m) => m?.structured).filter(Boolean);
  const newProposal = fresh.some((s) => s.rentalProposal?.id);
  const newActions = fresh
    .map((s) => s.actionProposal)
    .filter((a) => a?.id && a.kind && a.reference)
    .map((a) => `${a.kind}:${a.reference}`);
  if (!newProposal && !newActions.length) return;
  let changed = false;
  for (const m of previous) {
    const p = m?.structured?.rentalProposal;
    if (newProposal && p?.id && OPEN.has(p.status) && !proposals.has(p.id)) {
      proposals.set(p.id, {
        proposal: { ...p, status: 'superseded', confirmable: false },
      });
      changed = true;
    }
    const a = m?.structured?.actionProposal;
    if (
      a?.id &&
      a.status === 'proposed' &&
      !actions.has(a.id) &&
      newActions.includes(`${a.kind}:${a.reference}`)
    ) {
      actions.set(a.id, { action: { ...a, status: 'superseded', confirmable: false } });
      changed = true;
    }
  }
  if (changed) emitProposals();
}
