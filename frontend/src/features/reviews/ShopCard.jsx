import { Store } from 'lucide-react';
import { useResource } from '../../lib/useResource.js';
import ContactShopButton from '../messaging/ContactShopButton.jsx';
import { RatingLine } from './ListingReviews.jsx';
import { reviewsApi } from './reviews.api.js';

/**
 * "Rented from" panel: the shop's own service rating (kept separate from product ratings)
 * and a way to ask the shop a question about this listing.
 */
export default function ShopCard({ context, about }) {
  const shop = useResource((signal) => reviewsApi.shop({ signal }), 'shop-summary');
  const data = shop.data?.shop;
  return (
    <section
      aria-labelledby="shop-card-heading"
      className="rounded-lg border border-linen bg-sf-sidebar px-4 py-3.5"
    >
      <h2
        id="shop-card-heading"
        className="flex items-center gap-2 text-[0.9375rem] font-bold text-forest"
      >
        <Store aria-hidden="true" className="size-4" />
        Rented from {data?.name ?? 'the shop'}
      </h2>
      {data && (
        <>
          <p className="mt-1 text-xs text-muted">Shop service rating</p>
          <RatingLine summary={data.rating} className="mt-0.5" />
        </>
      )}
      <div className="mt-3">
        <ContactShopButton context={context} about={about} size="sm" />
      </div>
    </section>
  );
}
