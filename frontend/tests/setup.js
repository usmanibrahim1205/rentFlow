import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { clearConversationLifecycle } from '../src/features/assistant/chat/conversationLifecycle.js';

// Phase 10D: the first render in a file lazily imports its route chunks; with every
// test file running in parallel that import alone occasionally exceeded the 1 s
// default and failed `findBy…` (seen once in the 10D baseline). Only the waiting
// window changes; no assertion does.
configure({ asyncUtilTimeout: 5000 });

// jsdom does not implement scrolling; React Router's ScrollRestoration calls it.
window.scrollTo = () => {};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // The rental cart persists in sessionStorage; never leak it between tests.
  sessionStorage.clear();
  localStorage.clear();
  // Ask RentFlow's shared conversation lifecycle is module state (like a real tab).
  clearConversationLifecycle();
});
