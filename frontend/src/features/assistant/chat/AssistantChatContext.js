import { createContext, useContext } from 'react';

/**
 * The floating RentFlow AI chat (customer portal). Provided by CustomerShell,
 * so its conversation survives navigation between customer pages. Null outside
 * the customer portal: entry points then fall back to the `/assistant` page.
 */
export const AssistantChatContext = createContext(null);

export const useAssistantChat = () => useContext(AssistantChatContext);

/**
 * onClick for any link to `/assistant`: a plain left click opens the floating
 * chat (pre-filled when `prompt` is given) instead of leaving the page. Modified
 * clicks (new tab, etc.) and pages without the chat keep the normal link.
 */
export function useOpenAssistant() {
  const chat = useAssistantChat();
  return (event, options) => {
    if (!chat?.available || event.defaultPrevented) return false;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return false;
    }
    event.preventDefault();
    chat.openChat(options);
    return true;
  };
}
