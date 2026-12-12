import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * The outgoing message of an Ask Flo conversation, shared by the floating mini
 * chat (AssistantChatProvider) and the full /assistant page, so both send the
 * same way:
 *
 *  - `submit(text, context)` shows the message at once (optimistic `pending`)
 *    and returns true when it was accepted. The caller then clears its composer
 *    straight away, so the text never sits in two places.
 *  - Only one message is on its way at a time. A synchronous guard (not React
 *    state, which updates a render later) rejects a double click, a repeated
 *    Enter or a second message typed while Flo is still answering.
 *  - A failure keeps the message as `failure` ({ text, context, error }): it is
 *    shown on the message itself with Retry, and never written back into the
 *    composer over whatever the customer has typed since.
 *
 * `deliver(text, context)` performs the request and applies the answer. It may
 * resolve to anything; throwing marks the message as failed. A deliver that
 * finds its request stale (account changed, conversation replaced) should just
 * return: stale requests never become failures.
 */
export function useOutgoingMessage(deliver) {
  const [pending, setPending] = useState(null); // { text, context, startedAt }
  const [failure, setFailure] = useState(null); // { text, context, error }
  const active = useRef(null); // token of the request on its way
  const deliverRef = useRef(deliver);
  useLayoutEffect(() => {
    deliverRef.current = deliver;
  });

  const submit = useCallback((text, context = null) => {
    const clean = String(text ?? '').trim();
    if (!clean || active.current) return false;
    const token = {};
    active.current = token;
    setFailure(null);
    setPending({ text: clean, context, startedAt: Date.now() });
    Promise.resolve()
      .then(() => deliverRef.current(clean, context))
      .catch((error) => {
        if (active.current === token) setFailure({ text: clean, context, error });
      })
      .finally(() => {
        if (active.current !== token) return; // reset meanwhile
        active.current = null;
        setPending(null);
      });
    return true;
  }, []);

  const retry = useCallback(() => {
    if (!failure) return false;
    return submit(failure.text, failure.context);
  }, [failure, submit]);

  const dismissFailure = useCallback(() => setFailure(null), []);

  /** Forget the message on its way and any failure (account change, new conversation). */
  const reset = useCallback(() => {
    active.current = null;
    setPending(null);
    setFailure(null);
  }, []);

  return { pending, failure, submit, retry, dismissFailure, reset };
}

/** Errors in plain words: technical failures never reach the customer verbatim. */
export function friendlyError(error) {
  if (!error) return null;
  if (error.code === 'AI_DISABLED') {
    return 'The assistant isn’t available right now. Everything else in RentFlow works as usual.';
  }
  if (error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error.status === 0) {
    return 'We couldn’t reach RentFlow. Check your connection and try again.';
  }
  if (error.status === 401) return 'Your session has ended. Sign in again to continue.';
  if (/^AI_/.test(error.code ?? '') || (error.status >= 400 && error.status < 500)) {
    return error.message;
  }
  return 'Something went wrong on our side. Please try again in a moment.';
}

/** Whether a failed message can be sent again as it is. */
export function canRetry(error) {
  return error?.details?.[0]?.retryable !== false && error?.status !== 401;
}
