import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useToast } from '../../components/ui/toast.js';
import { useAuth } from '../auth/AuthContext.js';
import { recentApi } from './browsing.api.js';
import { clearGuestRecent, readGuestRecent, takePendingSave } from './browsingStorage.js';
import { RECENT_KEY } from './useRecentlyViewed.js';
import { useWishlist } from './useWishlist.js';

/**
 * Runs once per signed-in customer (Batch A), renders nothing:
 *  1. completes a wishlist save a guest started before signing in;
 *  2. moves this browser's guest history into the account, then deletes it from the
 *     browser — so it can never show up for a different account on a shared device.
 */
export default function BrowsingSync() {
  const { status, user } = useAuth();
  const { save } = useWishlist();
  const queryClient = useQueryClient();
  const toast = useToast();
  const handled = useRef(null);
  const userId = status === 'authenticated' && user?.role === 'customer' ? user.id : null;

  useEffect(() => {
    if (!userId || handled.current === userId) return;
    handled.current = userId;

    const pending = takePendingSave();
    if (pending) {
      save(pending.kind, pending.slug, pending.name);
      toast.show({ title: 'Saved to your wishlist', message: pending.name || undefined });
    }

    const guest = readGuestRecent();
    if (guest.length > 0) {
      // Removed from the browser BEFORE the request: whatever happens to it, this history
      // can only ever reach the account that signed in now — never a later account on a
      // shared device. A failed merge loses a convenience list, not data.
      clearGuestRecent();
      recentApi
        .merge(guest.map(({ kind, slug, viewedAt }) => ({ kind, slug, viewedAt })))
        .then(() => queryClient.invalidateQueries({ queryKey: RECENT_KEY }))
        .catch(() => {});
    }
  }, [userId, save, queryClient, toast]);

  return null;
}
