import { Box, Pencil, Plus, Tag, Wrench } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR, RECORD_STATUS_LABELS } from '../../lib/format.js';
import { primaryImage } from './images.js';
import { EquipmentImage } from './ui.jsx';

/**
 * One equipment model in the inventory grid (Phase R4): compact photo, name,
 * brand · model, category, daily rate, operational unit counts, status, and the
 * Edit / Add unit actions. Image and name both open the details page (the image
 * link is hidden from assistive tech so the name is announced once).
 */
export default function EquipmentCard({ item }) {
  const href = `/vendor/inventory/${item.id}`;
  const brandModel = [item.brand, item.model].filter(Boolean).join(' · ');
  const { available, maintenance, retired } = item.unitCounts;

  return (
    <article
      aria-labelledby={`equipment-${item.id}`}
      className="group flex min-w-0 flex-col rounded-xl border border-line bg-surface p-2.5 shadow-card transition-[box-shadow,border-color] duration-(--duration-base) ease-standard hover:border-line-strong/50 hover:shadow-card-hover"
    >
      <div className="relative">
        <Link to={href} tabIndex={-1} aria-hidden="true" className="block">
          <EquipmentImage
            image={primaryImage(item.images)}
            className="aspect-[16/10] rounded-lg"
            iconClassName="size-7"
          />
        </Link>
        <span className="absolute top-2 right-2">
          <StatusBadge status={item.status}>{RECORD_STATUS_LABELS[item.status]}</StatusBadge>
        </span>
      </div>

      <div className="flex flex-1 flex-col px-1.5 pt-3 pb-1">
        <h3 id={`equipment-${item.id}`} className="min-w-0">
          <Link
            to={href}
            className="line-clamp-2 text-[0.9375rem] leading-5 font-semibold tracking-[-0.01em] break-words text-ink underline-offset-4 hover:underline"
          >
            {item.name}
          </Link>
        </h3>
        <p className="mt-0.5 truncate text-[0.8125rem] text-muted">{brandModel || '—'}</p>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-sunken px-2 py-0.5 text-xs font-medium text-ink-soft">
            <Tag aria-hidden="true" strokeWidth={1.75} className="size-3.5 shrink-0" />
            <span className="truncate">{item.category.name}</span>
          </span>
          <p className="text-sm whitespace-nowrap text-ink tabular-nums">
            <span className="font-semibold">{formatPKR(item.pricing.dailyRate)}</span>
            <span className="text-muted"> / day</span>
          </p>
        </div>
        {item.category.status === 'archived' && (
          <p className="mt-2">
            <StatusBadge status="archived" tone="warning">
              Category archived
            </StatusBadge>
          </p>
        )}

        {/* Batch F closure: dl > div > dt + dd (valid grouping; the icon sits inside the dt). */}
        <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3">
          <div className="relative flex flex-col-reverse justify-center pl-6">
            <dt className="text-xs leading-4 text-muted">
              <Box
                aria-hidden="true"
                strokeWidth={1.75}
                className="absolute top-1/2 left-0 size-4 -translate-y-1/2 text-slate"
              />
              Units in service
            </dt>
            <dd
              className={`text-sm leading-5 font-semibold tabular-nums ${
                available ? 'text-ink' : 'text-danger-ink'
              }`}
            >
              {available}
            </dd>
          </div>
          <div className="relative flex flex-col-reverse justify-center pl-6">
            <dt className="text-xs leading-4 text-muted">
              <Wrench
                aria-hidden="true"
                strokeWidth={1.75}
                className="absolute top-1/2 left-0 size-4 -translate-y-1/2 text-slate"
              />
              Maintenance
            </dt>
            <dd
              className={`text-sm leading-5 font-semibold tabular-nums ${
                maintenance ? 'text-warning-ink' : 'text-ink'
              }`}
            >
              {maintenance}
            </dd>
          </div>
        </dl>
        {retired > 0 && <p className="mt-1.5 text-xs text-muted">{retired} retired</p>}

        <div className="mt-auto grid grid-cols-2 gap-2 pt-3">
          <Link
            to={`/vendor/inventory/${item.id}/edit`}
            className={`${buttonClass('secondary', 'sm')} min-h-9`}
            aria-label={`Edit ${item.name}`}
          >
            <Pencil aria-hidden="true" />
            Edit
          </Link>
          <Link
            to={`/vendor/inventory/${item.id}/units/new`}
            className={`${buttonClass('secondary', 'sm')} min-h-9`}
            aria-label={`Add unit to ${item.name}`}
          >
            <Plus aria-hidden="true" />
            Add unit
          </Link>
        </div>
      </div>
    </article>
  );
}
