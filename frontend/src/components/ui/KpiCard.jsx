import { ArrowUpRight } from 'lucide-react';
import Link from './Link.jsx';
import { linkTo } from '../../lib/routing.js';
import Card from './Card.jsx';
import IconTile from './IconTile.jsx';
import { Skeleton } from '../feedback/LoadingState.jsx';

/*
 * A semantic icon tone also marks the card: a short accent bar on the left
 * edge, and (for warning / danger) the value in the tone's ink. Neutral and
 * lime cards stay calm, so the bar only appears when the figure needs action
 * or confirms something — never as decoration.
 */
const ACCENTS = {
  success: { bar: 'bg-success', value: 'text-ink' },
  info: { bar: 'bg-info', value: 'text-ink' },
  warning: { bar: 'bg-warning', value: 'text-warning-ink' },
  danger: { bar: 'bg-danger', value: 'text-danger-ink' },
};

/**
 * Headline figure (Phase R1): icon tile, label, value (30px tabular numerals),
 * one supporting line and an optional visual (sparkline, ring) on the right.
 *
 * With `to`, the whole card is one link to the list behind the figure; its
 * accessible name is "label: value" so the number is announced with its
 * meaning. `loading` keeps the card's exact height with skeleton bars.
 * `children` is the supporting line (comparison, context) — always text.
 */
export default function KpiCard({
  icon,
  iconTone = 'neutral',
  label,
  value,
  to,
  visual,
  loading = false,
  testId,
  children,
}) {
  const accent = ACCENTS[iconTone];
  const body = (
    <div className="flex h-full items-start gap-3 p-4 max-sm:flex-col max-sm:gap-2 max-sm:p-3 2xl:gap-3.5 2xl:p-5">
      <IconTile icon={icon} tone={iconTone} size="sm" className="2xl:size-10 2xl:rounded-full" />
      <div className="min-w-0 flex-1 max-sm:w-full">
        <p className="text-[0.8125rem] leading-5 font-medium text-ink-soft">{label}</p>
        {loading ? (
          <>
            <Skeleton className="mt-2 h-7 w-24 max-w-full" />
            <Skeleton className="mt-2.5 h-3.5 w-32 max-w-full" />
          </>
        ) : (
          <>
            <p
              data-testid={testId}
              title={
                typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
              }
              className={`mt-1 text-[1.625rem] leading-9 font-semibold tracking-[-0.02em] tabular-nums max-sm:text-xl max-sm:leading-tight max-sm:wrap-anywhere sm:truncate 2xl:text-[1.875rem] ${
                accent?.value ?? 'text-ink'
              }`}
            >
              {value}
            </p>
            {children && (
              <div className="mt-0.5 text-[0.8125rem] leading-5 text-muted">{children}</div>
            )}
          </>
        )}
      </div>
      {!loading && visual && (
        <div className="hidden self-center sm:block xl:hidden 2xl:block">{visual}</div>
      )}
    </div>
  );

  return (
    <Card
      as="div"
      className={`relative ${
        to
          ? 'group transition-[box-shadow,border-color] duration-(--duration-base) ease-standard hover:border-line-strong/50 hover:shadow-card-hover'
          : ''
      }`}
    >
      {accent && !loading && (
        <span
          aria-hidden="true"
          className={`absolute top-4 bottom-4 left-0 w-[3px] rounded-r-full ${accent.bar}`}
        />
      )}
      {to && !loading && (
        <ArrowUpRight
          aria-hidden="true"
          strokeWidth={1.75}
          className="pointer-events-none absolute top-3 right-3 size-4 text-line-strong transition-colors duration-(--duration-fast) group-hover:text-ink"
        />
      )}
      {to && !loading ? (
        <Link {...linkTo(to)} className="block h-full rounded-2xl focus-visible:outline-offset-2">
          {body}
        </Link>
      ) : (
        body
      )}
    </Card>
  );
}
