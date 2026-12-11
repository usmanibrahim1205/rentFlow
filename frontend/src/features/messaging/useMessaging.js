import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext.js';
import { MESSAGES_CHANGED, messagingApi } from './messaging.api.js';

const POLL_MS = 30_000;
const FALLBACK_POLL_MS = 20_000;
const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/**
 * Unread message total for the signed-in account's portal. Polls every 30 s while the tab
 * is visible (like the notification bell) and refreshes at once on MESSAGES_CHANGED.
 * Resets to 0 when the account changes, so one account's count is never shown to another.
 */
export function useUnreadMessages(portal) {
  const { status, user } = useAuth();
  const [unread, setUnread] = useState({ messages: 0, conversations: 0, owner: null });
  const signedIn = status === 'authenticated' && user?.role === portal;
  const owner = signedIn ? user.id : null;

  useEffect(() => {
    if (!owner) return undefined;
    const api = messagingApi(portal);
    const controller = new AbortController();
    const load = () => {
      if (!visible()) return;
      api
        .unread({ signal: controller.signal })
        .then((r) => setUnread({ ...r.unread, owner }))
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, POLL_MS);
    window.addEventListener(MESSAGES_CHANGED, load);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener(MESSAGES_CHANGED, load);
    };
  }, [owner, portal]);

  return unread.owner === owner && owner ? unread : { messages: 0, conversations: 0 };
}

/**
 * Live hints for the messages pages. Opens ONE Server-Sent Events stream for the signed-in
 * account (the server decides what it may hear) and calls `onEvent(type, data)`.
 * `onResync()` runs whenever the stream (re)connects after the first time, so anything
 * missed while disconnected is fetched again by sequence number.
 *
 * Without EventSource, or after repeated stream errors, it falls back to calling
 * `onResync()` every 20 s while the tab is visible. Returns 'live' | 'polling' | 'off'.
 */
export function useMessageStream(portal, { onEvent, onResync }) {
  const { status, user } = useAuth();
  const [mode, setMode] = useState('off');
  const handlers = useRef({ onEvent, onResync });
  useLayoutEffect(() => {
    handlers.current = { onEvent, onResync };
  });
  const owner = status === 'authenticated' && user?.role === portal ? user.id : null;

  useEffect(() => {
    if (!owner) return undefined;
    let source = null;
    let poller = null;
    let failures = 0;
    let connectedOnce = false;
    let stopped = false;

    const startPolling = () => {
      if (poller || stopped) return;
      setMode('polling');
      poller = setInterval(() => visible() && handlers.current.onResync?.(), FALLBACK_POLL_MS);
    };

    if (typeof EventSource === 'undefined') {
      startPolling();
    } else {
      source = new EventSource(messagingApi(portal).streamUrl(), { withCredentials: true });
      const forward = (type) => (event) => {
        let data;
        try {
          data = event.data ? JSON.parse(event.data) : null;
        } catch {
          return;
        }
        handlers.current.onEvent?.(type, data);
      };
      for (const type of ['message', 'read', 'conversation', 'message_hidden']) {
        source.addEventListener(type, forward(type));
      }
      source.addEventListener('ready', () => {
        failures = 0;
        setMode('live');
        if (poller) {
          clearInterval(poller);
          poller = null;
        }
        if (connectedOnce) handlers.current.onResync?.();
        connectedOnce = true;
      });
      source.addEventListener('closed', (event) => {
        let reason;
        try {
          reason = JSON.parse(event.data)?.reason;
        } catch {
          reason = undefined;
        }
        // Signed out elsewhere or the account changed: stop; the auth layer takes over.
        if (reason === 'session_ended') {
          source.close();
          setMode('off');
        }
      });
      source.onerror = () => {
        failures += 1;
        if (failures >= 3) startPolling();
      };
    }
    return () => {
      stopped = true;
      source?.close();
      if (poller) clearInterval(poller);
      setMode('off');
    };
  }, [owner, portal]);

  return mode;
}
