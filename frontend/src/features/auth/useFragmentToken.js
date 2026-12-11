import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';

/**
 * Reads a single-use token from the URL fragment (`#token=…`) once, then removes it from
 * the address bar and history. The fragment is never sent to a server, so the token
 * cannot reach access logs or Referer headers; removing it keeps it out of bookmarks and
 * screenshots. Returns the token, or '' when the link carried none.
 */
export function useFragmentToken() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => {
    const hash = String(location.hash ?? '').replace(/^#/, '');
    return new URLSearchParams(hash).get('token') ?? '';
  });
  useEffect(() => {
    if (location.hash) navigate({ to: location.pathname, hash: '', replace: true });
    // Only once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return token;
}
