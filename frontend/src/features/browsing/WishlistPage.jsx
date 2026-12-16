import { useQueryClient } from '@tanstack/react-query';
import { Heart } from 'lucide-react';
import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Button from '../../components/ui/Button.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formErrorsFrom } from '../../lib/forms.js';
import AccountHeader from '../account/AccountHeader.jsx';
import { useAuth } from '../auth/AuthContext.js';
import EquipmentTile from '../catalog/EquipmentTile.jsx';
import PackageTile from '../rental/PackageTile.jsx';
import { wishlistApi } from './browsing.api.js';
import { clearLegacySaved, readLegacySaved } from './browsingStorage.js';
import RecentlyViewedSection from './RecentlyViewedSection.jsx';
import { useWishlist, WISHLIST_KEY, wishlistKey } from './useWishlist.js';

/**
 * Items saved on this device before wishlists moved to accounts. Imported only when the
 * customer asks — never automatically, since this device may be shared.
 */
function LegacyImport() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [slugs, setSlugs] = useState(readLegacySaved);
  const [state, setState] = useState({ busy: false, error: null });
  if (slugs.length === 0) return null;

  async function importAll() {
    setState({ busy: true, error: null });
    try {
      const result = await wishlistApi.importItems(
        slugs.map((slug) => ({ kind: 'equipment', slug })),
      );
      queryClient.setQueryData(wishlistKey(user?.id), (old) => ({
        ...(old ?? {}),
        items: result.items,
      }));
      clearLegacySaved();
      setSlugs([]);
    } catch (error) {
      setState({ busy: false, error });
    }
  }

  return (
    <Notice
      tone="info"
      title={`${slugs.length} item${slugs.length === 1 ? ' was' : 's were'} saved on this device`}
    >
      <p>
        Before wishlists were kept in accounts, saved items stayed in this browser. Add them to your
        wishlist only if you saved them yourself.
      </p>
      {state.error && <p className="mt-2 text-danger-ink">{formErrorsFrom(state.error).message}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={importAll} loading={state.busy}>
          Add to my wishlist
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={state.busy}
          onClick={() => {
            clearLegacySaved();
            setSlugs([]);
          }}
        >
          Discard
        </Button>
      </div>
    </Notice>
  );
}

/** A saved listing that is no longer in the catalogue (archived, unpublished or deleted). */
function UnavailableRow({ entry }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
      <span>
        <span className="font-medium">{entry.name ?? 'A saved listing'}</span>
        <span className="block text-xs text-muted">
          {entry.state === 'removed'
            ? 'No longer in the catalogue.'
            : 'Not available to rent right now.'}
        </span>
      </span>
      <Button
        size="sm"
        variant="secondary"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await wishlistApi.removeEntry(entry.id);
          } finally {
            await queryClient.invalidateQueries({ queryKey: WISHLIST_KEY });
            setBusy(false);
          }
        }}
      >
        Remove
      </Button>
    </li>
  );
}

/** `/account/wishlist` — the customer's saved equipment and packages (Batch A). */
export default function WishlistPage() {
  const wishlist = useWishlist();
  const available = wishlist.items.filter((i) => i.state === 'available' || i.state === 'pending');
  const equipment = available.filter((i) => i.kind === 'equipment' && i.listing);
  const packages = available.filter((i) => i.kind === 'package' && i.listing);
  const gone = wishlist.items.filter((i) => i.state === 'unavailable' || i.state === 'removed');

  return (
    <div className="space-y-8 pb-4">
      <AccountHeader
        overline="Account"
        title="Wishlist"
        description="Equipment and packages you saved. Prices and availability are always current — saving holds nothing and does not fix a price."
      />
      <LegacyImport />
      {wishlist.status === 'error' ? (
        <LoadError error={wishlist.error} onRetry={wishlist.reload} what="your wishlist" />
      ) : wishlist.status === 'loading' ? (
        <LoadingState label="Loading your wishlist" />
      ) : wishlist.items.length === 0 ? (
        <EmptyState
          icon={Heart}
          title="Your wishlist is empty"
          action={
            <Link to="/equipment" className={buttonClass('secondary')}>
              Browse equipment
            </Link>
          }
        >
          Tap the heart on equipment or a package to save it here, on any device.
        </EmptyState>
      ) : (
        <>
          {equipment.length > 0 && (
            <section aria-labelledby="wishlist-equipment">
              <h2 id="wishlist-equipment" className="type-section">
                Equipment <span className="text-muted">({equipment.length})</span>
              </h2>
              <ul className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3">
                {equipment.map((entry) => (
                  <EquipmentTile key={entry.id} item={entry.listing} as="h3" />
                ))}
              </ul>
            </section>
          )}
          {packages.length > 0 && (
            <section aria-labelledby="wishlist-packages">
              <h2 id="wishlist-packages" className="type-section">
                Packages <span className="text-muted">({packages.length})</span>
              </h2>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                {packages.map((entry) => (
                  <PackageTile key={entry.id} pkg={entry.listing} as="h3" />
                ))}
              </ul>
            </section>
          )}
          {gone.length > 0 && (
            <section aria-labelledby="wishlist-unavailable">
              <h2 id="wishlist-unavailable" className="type-section">
                No longer available
              </h2>
              <ul className="mt-2 divide-y divide-line border-y border-line">
                {gone.map((entry) => (
                  <UnavailableRow key={entry.id} entry={entry} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      <RecentlyViewedSection limit={6} className="border-t border-line pt-8" />
    </div>
  );
}
