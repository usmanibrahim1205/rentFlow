import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthContext.js';
import { aiApi } from '../assistant.api.js';
import { AssistantChatContext } from './AssistantChatContext.js';
import {
  conversationDeleted,
  conversationUpdated,
  isConversationDeleted,
  isConversationGone,
  rememberedConversation as remembered,
  resetConversationLifecycle,
  subscribeConversations,
} from './conversationLifecycle.js';

const IDLE = { for: null, state: 'idle', data: null, error: null };
const isAssistantQuery = (q) =>
  q.queryKey[0] === 'resource' && String(q.queryKey[1] ?? '').startsWith('ai-');

/**
 * State and actions of the floating RentFlow AI chat. It reuses the customer
 * assistant API unchanged (status, conversations, messages): there is no
 * separate chat backend. It lives in CustomerShell, so minimising, reopening
 * and moving between customer pages keep the conversation, the draft and an
 * answer still on its way. Signing out or switching account clears it; going
 * from signed-out to signed-in keeps what the visitor had started typing.
 *
 * Conversation lifecycle (shared with the full /assistant page through
 * conversationLifecycle.js): a conversation deleted anywhere is dropped here at
 * once, a late answer or history load for it is ignored, its remembered id is
 * forgotten, and a message sent after the active conversation disappeared
 * starts a new conversation instead of failing with "Conversation not found".
 */
export default function AssistantChatProvider({ hidden = false, children }) {
  const { status: authStatus, user } = useAuth();
  const queryClient = useQueryClient();
  const vendor = user?.role === 'vendor';
  const customerId = authStatus === 'authenticated' && user?.role === 'customer' ? user.id : null;

  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [owner, setOwner] = useState(customerId);
  const [conversationId, setConversationId] = useState(() => remembered.get(customerId));
  const [messages, setMessages] = useState([]);
  const [history, setHistory] = useState(IDLE);
  const [draft, setDraft] = useState('');
  const [context, setContext] = useState(null);
  const [pending, setPending] = useState(null);
  const [failure, setFailure] = useState(null);
  const [aiStatus, setAiStatus] = useState(IDLE);
  const [focusToken, setFocusToken] = useState(0);
  const requested = useRef({ status: null, history: null });
  // Bumped whenever the active conversation is replaced (switch, delete, new,
  // account change): any request started before then is stale.
  const generation = useRef(0);
  const current = useRef({ conversationId, customerId, messages });
  useLayoutEffect(() => {
    current.current = { conversationId, customerId, messages };
  });

  // Account changed: reset during render (no stale frame with the old conversation).
  if (authStatus !== 'loading' && owner !== customerId) {
    setOwner(customerId);
    setConversationId(remembered.get(customerId));
    setMessages([]);
    setHistory(IDLE);
    setPending(null);
    setFailure(null);
    setAiStatus(IDLE);
    if (owner) {
      setDraft('');
      setContext(null);
      setOpen(false);
    }
  }

  // The lifecycle store and query cache follow the account (sign-out included).
  const lastOwner = useRef(customerId);
  useEffect(() => {
    if (authStatus === 'loading') return;
    resetConversationLifecycle(customerId); // no-op while the owner is unchanged
    if (lastOwner.current !== customerId) {
      generation.current += 1; // anything in flight belonged to the previous account
      requested.current.history = null;
      // Signing out or switching account: drop the previous account's cached assistant
      // data (reset also refetches what is on screen, for the new account).
      if (lastOwner.current) queryClient?.resetQueries({ predicate: isAssistantQuery });
      lastOwner.current = customerId;
    }
  }, [authStatus, customerId, queryClient]);

  const clearActive = useCallback(() => {
    generation.current += 1;
    requested.current.history = null;
    setConversationId(null);
    setMessages([]);
    setHistory(IDLE);
    setFailure(null);
  }, []);

  // Deletions / switches made by the full page (or anywhere else).
  useEffect(
    () =>
      subscribeConversations((event) => {
        const active = current.current.conversationId;
        if (event.type === 'deleted') {
          if (active === event.id) clearActive();
        } else if (event.type === 'activated') {
          if (event.id === active && !event.messages) return;
          generation.current += 1;
          setConversationId(event.id);
          remembered.set(current.current.customerId, event.id);
          setFailure(null);
          if (event.messages) {
            requested.current.history = event.id;
            setMessages(event.messages);
            setHistory(event.id ? { ...IDLE, for: event.id, state: 'ready' } : IDLE);
          } else {
            requested.current.history = null;
            setMessages([]);
            setHistory(IDLE);
          }
        } else if (event.type === 'updated' && event.id === active) {
          setMessages(event.messages);
        }
      }),
    [clearActive],
  );

  const fetchStatus = useCallback((forId) => {
    requested.current.status = forId;
    aiApi
      .status()
      .then((r) => setAiStatus({ for: forId, state: 'ready', data: r.status, error: null }))
      .catch((error) => setAiStatus({ for: forId, state: 'error', data: null, error }));
  }, []);

  const fetchHistory = useCallback(
    (forUser, id) => {
      requested.current.history = id;
      const gen = generation.current;
      aiApi
        .get(id)
        .then((r) => {
          // A late answer for a conversation that was deleted or replaced is ignored.
          if (gen !== generation.current || isConversationDeleted(id)) return;
          setMessages((list) => (list.length > r.messages.length ? list : r.messages));
          setHistory({ for: id, state: 'ready', data: null, error: null });
        })
        .catch((error) => {
          if (gen !== generation.current) return;
          if (isConversationGone(error)) {
            // Deleted elsewhere (another tab, the full page): drop it everywhere.
            conversationDeleted(id, { userId: forUser });
            clearActive();
            return;
          }
          setHistory({ for: id, state: 'error', data: null, error });
        });
    },
    [clearActive],
  );

  // The first time the chat opens for this customer: provider state, then the
  // remembered conversation (both from the existing customer AI endpoints).
  useEffect(() => {
    if (!open || !customerId) return;
    if (requested.current.status !== customerId) fetchStatus(customerId);
    if (conversationId && requested.current.history !== conversationId && messages.length === 0) {
      fetchHistory(customerId, conversationId);
    }
  }, [open, customerId, conversationId, messages.length, fetchStatus, fetchHistory]);

  const rememberConversation = useCallback(
    (id) => {
      requested.current.history = id; // nothing to load for a conversation made here
      current.current = { ...current.current, conversationId: id };
      setConversationId(id);
      remembered.set(customerId, id);
    },
    [customerId],
  );

  const openChat = useCallback((options = {}) => {
    setOpen(true);
    setEverOpened(true);
    if (options.prompt !== undefined) {
      setDraft(options.prompt ?? '');
      setContext(options.context ?? null);
    }
    setFocusToken((n) => n + 1);
  }, []);

  const closeChat = useCallback(() => setOpen(false), []);

  const send = useCallback(
    async (text = draft, ctx = context) => {
      const clean = String(text ?? '').trim();
      if (!clean || pending || !customerId) return; // one request at a time
      setFailure(null);
      setPending({ text: clean });
      let gen = generation.current;
      const startedFor = customerId;
      let id = conversationId && !isConversationDeleted(conversationId) ? conversationId : null;
      let base = id ? current.current.messages : [];
      try {
        let result;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (!id) {
            const created = await aiApi.create({});
            id = created.conversation.id;
            if (current.current.customerId !== startedFor) return; // signed out meanwhile
            rememberConversation(id);
            setMessages([]);
            setHistory({ for: id, state: 'ready', data: null, error: null });
          }
          try {
            result = await aiApi.send(id, { text: clean, ...(ctx && { context: ctx }) });
            break;
          } catch (error) {
            // The conversation was deleted (here, on the full page or in another tab):
            // forget it everywhere and send the message in a fresh conversation.
            if (attempt === 0 && isConversationGone(error)) {
              conversationDeleted(id, { userId: startedFor });
              clearActive();
              gen = generation.current; // this request itself moves on to a new conversation
              id = null;
              base = [];
              continue;
            }
            throw error;
          }
        }
        // Stale: the account changed, or this conversation was deleted/replaced meanwhile.
        if (
          current.current.customerId !== startedFor ||
          isConversationDeleted(id) ||
          (gen !== generation.current && current.current.conversationId !== id)
        ) {
          return;
        }
        const next = [...base, ...result.messages];
        setMessages(next);
        conversationUpdated(id, next);
        queryClient?.invalidateQueries({ predicate: isAssistantQuery });
        setDraft((value) => (value.trim() === clean ? '' : value));
        setContext(null);
      } catch (error) {
        if (current.current.customerId !== startedFor) return;
        setFailure({ error, text: clean, context: ctx });
      } finally {
        setPending(null);
      }
    },
    [
      draft,
      context,
      pending,
      customerId,
      conversationId,
      rememberConversation,
      clearActive,
      queryClient,
    ],
  );

  const newConversation = useCallback(() => {
    if (pending) return;
    generation.current += 1;
    rememberConversation(null);
    setMessages([]);
    setHistory(IDLE);
    setFailure(null);
    setDraft('');
    setContext(null);
    setFocusToken((n) => n + 1);
  }, [pending, rememberConversation]);

  const currentStatus = useMemo(
    () => (aiStatus.for === customerId ? aiStatus : IDLE),
    [aiStatus, customerId],
  );
  const awaitingHistory = Boolean(conversationId) && messages.length === 0;
  const currentHistory = useMemo(
    () =>
      conversationId && history.for === conversationId
        ? history
        : { ...IDLE, state: awaitingHistory ? 'loading' : 'idle' },
    [conversationId, history, awaitingHistory],
  );

  const value = useMemo(
    () => ({
      // The chat exists for visitors and customers, never for staff accounts.
      enabled: !vendor && authStatus !== 'loading',
      available: !vendor && authStatus !== 'loading' && !hidden,
      hidden,
      open,
      everOpened,
      openChat,
      closeChat,
      signedIn: Boolean(customerId),
      user,
      aiStatus: currentStatus,
      reloadStatus: () => {
        setAiStatus({ ...IDLE, for: customerId, state: 'loading' });
        fetchStatus(customerId);
      },
      conversationId,
      messages,
      history: currentHistory,
      reloadHistory: () => {
        if (!conversationId) return;
        setHistory({ ...IDLE, for: conversationId, state: 'loading' });
        fetchHistory(customerId, conversationId);
      },
      draft,
      setDraft,
      context,
      setContext,
      pending,
      failure,
      dismissFailure: () => setFailure(null),
      send,
      retry: () => failure && send(failure.text, failure.context),
      newConversation,
      focusToken,
    }),
    [
      vendor,
      authStatus,
      hidden,
      open,
      everOpened,
      openChat,
      closeChat,
      customerId,
      user,
      currentStatus,
      fetchStatus,
      conversationId,
      messages,
      currentHistory,
      fetchHistory,
      draft,
      context,
      pending,
      failure,
      send,
      newConversation,
      focusToken,
    ],
  );

  return <AssistantChatContext.Provider value={value}>{children}</AssistantChatContext.Provider>;
}
