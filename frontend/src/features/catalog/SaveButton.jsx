import { Heart } from 'lucide-react';
import { useAuth } from '../auth/AuthContext.js';
import { useWishlist } from '../browsing/useWishlist.js';

/**
 * Heart toggle for the account wishlist (Batch A) — equipment or packages. Every heart
 * for the same listing shares one cached wishlist, so they stay in sync. Guests are sent
 * to sign in and the item is saved right after. Vendor accounts have no wishlist, so the
 * button is not shown to them. `variant="overlay"` sits on a product photo;
 * `variant="outline"` sits next to a primary action. aria-pressed carries the state.
 */
export default function SaveButton({
  kind = 'equipment',
  slug,
  name,
  variant = 'overlay',
  className = '',
}) {
  const { user } = useAuth();
  const { isSaved, toggle } = useWishlist();
  if (user?.role === 'vendor') return null;
  const saved = isSaved(kind, slug);
  const look =
    variant === 'overlay'
      ? 'size-8 rounded-full bg-porcelain/95 shadow-[0_1px_2px_rgb(16_39_31/0.12)] hover:bg-white'
      : 'size-12 rounded-lg border border-linen bg-porcelain hover:border-forest/40 hover:bg-white';
  return (
    <button
      type="button"
      aria-pressed={saved}
      aria-label={saved ? `Remove ${name} from your wishlist` : `Save ${name} to your wishlist`}
      title={saved ? 'In your wishlist' : 'Save to your wishlist'}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle(kind, slug, name);
      }}
      className={`z-10 inline-flex shrink-0 items-center justify-center text-forest transition-[background-color,border-color,transform] duration-200 active:scale-90 ${look} ${className}`}
    >
      <Heart
        aria-hidden="true"
        strokeWidth={1.8}
        className={`${variant === 'overlay' ? 'size-4' : 'size-5'} transition-[fill,color] duration-200 ${
          saved ? 'fill-forest' : 'fill-transparent'
        }`}
      />
    </button>
  );
}
