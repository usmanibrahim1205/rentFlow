import Link from '../../components/ui/Link.jsx';
import { formatPKR } from '../../lib/format.js';
import ProductImage from './ProductImage.jsx';
import StockIndicator from './StockIndicator.jsx';

/**
 * The customer-facing equipment tile (catalogue grid, homepage selection).
 * One component for every storefront product listing. Shows operational
 * stock only — never date-specific availability, which needs a check.
 * `as` is the heading level for the name, so each page keeps its outline.
 */
export default function EquipmentTile({ item, as: Heading = 'h2', priority = false }) {
  const meta = [item.category?.name, item.brand].filter(Boolean).join(' · ');
  return (
    <li className="group relative flex flex-col">
      <ProductImage
        image={item.primaryImage}
        alt={item.name}
        priority={priority}
        className="[&_img]:group-hover:scale-[1.03]"
      />
      <div className="mt-3 flex flex-1 flex-col">
        {meta && <p className="type-caption text-muted">{meta}</p>}
        <Heading className="mt-1 text-[0.9375rem] leading-snug font-medium text-ink">
          <Link
            to={`/equipment/${item.slug}`}
            className="after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4"
          >
            {item.name}
          </Link>
        </Heading>
        <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pt-2">
          <p className="text-sm">
            <span className="font-semibold tabular-nums">{formatPKR(item.pricing.dailyRate)}</span>
            <span className="text-muted"> / day</span>
          </p>
          <StockIndicator availability={item.availability} />
        </div>
      </div>
    </li>
  );
}
