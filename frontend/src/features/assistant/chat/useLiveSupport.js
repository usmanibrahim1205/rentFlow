import { useCallback, useEffect, useRef, useState } from 'react';
import { aiApi } from '../assistant.api.js';

const NONE = { available: false, active: false, until: null, humanActive: false };
// While the support team has the conversation, their replies show up within a few seconds.
const ACTIVE_POLL_MS = 4_000;
// Otherwise a slow check, so a team member who steps in unasked is still seen.
const IDLE_POLL_MS = 30_000;

/**
 * Human support in an Ask Flo conversation (Chatwoot handoff), shared by the mini chat
 * and the full page. The server reports `handoff` with every history load and answer;
 * `note()` records it. While a conversation is open this hook re-reads it, more often
 * while the team is handling it, and hands newer messages to `onMessages` (a reply
 * typed by a team member in the support desk). Nothing runs while a message is on its
 * way, while the tab is hidden, or when live support is not offered.
 */
export function useLiveSupport({
  conversationId,
  count,
  busy,
  onMessages,
  enabled = true,
  supported = false,
}) {
  const [state, setState] = useState({ for: null, handoff: NONE });
  const handoff = state.for === conversationId ? state.handoff : NONE;
  const latest = useRef({ count, busy, onMessages });
  useEffect(() => {
    latest.current = { count, busy, onMessages };
  });

  const note = useCallback((forId, value) => {
    if (!forId || !value) return;
    setState({ for: forId, handoff: { ...NONE, ...value } });
  }, []);

  const interval = handoff.active || handoff.humanActive ? ACTIVE_POLL_MS : IDLE_POLL_MS;
  const watching = enabled && Boolean(conversationId) && (handoff.available || supported);

  useEffect(() => {
    if (!watching) return undefined;
    let stopped = false;
    let controller = null;
    const tick = async () => {
      if (stopped || latest.current.busy || document.visibilityState === 'hidden') return;
      controller = new AbortController();
      try {
        const r = await aiApi.get(conversationId, { signal: controller.signal });
        if (stopped || latest.current.busy) return;
        if (r.handoff) setState({ for: conversationId, handoff: { ...NONE, ...r.handoff } });
        if (Array.isArray(r.messages) && r.messages.length > latest.current.count) {
          latest.current.onMessages?.(conversationId, r.messages);
        }
      } catch {
        // Polling is best-effort: the next tick (or the next answer) catches up.
      }
    };
    const timer = setInterval(tick, interval);
    const onVisible = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [watching, conversationId, interval]);

  return { handoff, note };
}

const untilFormat = new Intl.DateTimeFormat('en-PK', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Karachi',
});

/** "until 4:30 pm", or null. */
export function pausedUntil(handoff) {
  if (!handoff?.until) return null;
  const date = new Date(handoff.until);
  return Number.isNaN(date.getTime()) ? null : untilFormat.format(date);
}
