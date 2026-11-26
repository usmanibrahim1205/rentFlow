import { createContext, useContext } from 'react';

export const ToastContext = createContext(null);

/**
 * `const toast = useToast(); toast.show({ tone: 'success', title: 'Saved' })`.
 * Outside a <ToastProvider> it is a no-op, so components stay testable.
 */
export function useToast() {
  return useContext(ToastContext) ?? { show: () => {}, dismiss: () => {} };
}
