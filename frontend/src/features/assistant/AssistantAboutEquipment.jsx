import { useState } from 'react';
import { filterSelectStyles } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import { useAuth } from '../auth/AuthContext.js';
import { catalogApi } from '../catalog/catalog.api.js';
import { useRentalCart } from '../rental/RentalCartContext.js';
import AssistantEntry from './AssistantEntry.jsx';
import { cartContext } from './assistant.api.js';

/** Equipment page: ask about this item, find alternatives, or compare it. */
export default function AssistantAboutEquipment({ item }) {
  const { user } = useAuth();
  const cart = useRentalCart();
  const [other, setOther] = useState('');
  const similar = useResource(
    (signal) =>
      catalogApi
        .equipmentList({ category: item.category.slug, limit: 12 }, { signal })
        .then((r) => r.items.filter((x) => x.slug !== item.slug)),
    `similar-${item.slug}`,
  );
  if (user?.role === 'vendor') return null;
  const selection = cartContext(cart);
  const period = selection.startAt ? { startAt: selection.startAt, endAt: selection.endAt } : {};

  return (
    <section aria-label="Ask the assistant" className="mt-5 border-t border-linen pt-4">
      <p className="text-[0.8125rem] font-bold text-ink">Ask RentFlow about this item</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <AssistantEntry
          prompt={`Is the ${item.name} right for `}
          context={{ equipment: [item.slug] }}
        >
          Ask about this
        </AssistantEntry>
        <AssistantEntry
          prompt={`Find alternatives to ${item.name}.`}
          context={{
            intent: 'alternatives',
            equipment: [item.slug],
            selection: { items: [{ equipment: item.slug, quantity: 1 }], ...period },
          }}
        >
          Find alternatives
        </AssistantEntry>
      </div>
      {similar.data?.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="compare-with" className="text-sm text-ink-soft">
            Compare with
          </label>
          <select
            id="compare-with"
            className={filterSelectStyles}
            value={other}
            onChange={(e) => setOther(e.target.value)}
          >
            <option value="">Choose an item…</option>
            {similar.data.map((x) => (
              <option key={x.slug} value={x.slug}>
                {x.name}
              </option>
            ))}
          </select>
          {other && (
            <AssistantEntry
              prompt={`Compare ${item.name} with ${similar.data.find((x) => x.slug === other)?.name}.`}
              context={{
                intent: 'compare',
                equipment: [item.slug, other],
                selection: { items: [], ...period },
              }}
            >
              Compare
            </AssistantEntry>
          )}
        </div>
      )}
    </section>
  );
}
