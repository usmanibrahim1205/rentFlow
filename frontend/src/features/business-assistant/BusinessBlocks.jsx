import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react';
import { lazy, Suspense } from 'react';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { chartIsDrawable, comparisonText, formatBlockValue, safeLink } from './format.js';

const BusinessChart = lazy(() => import('./BusinessCharts.jsx'));

/**
 * Server-built answer cards: metrics, charts, tables and operational summaries. Every value
 * was computed and validated by RentFlow; the model only chose which cards to show and a
 * chart type among the allowed ones. Cards are re-checked here before drawing (a malformed
 * chart falls back to its table).
 */

const TONE = {
  positive: 'text-success-ink',
  negative: 'text-danger-ink',
  neutral: 'text-ink-soft',
  warning: 'text-warning-ink',
};

function CardFrame({ block, children, className = '' }) {
  const period = block.period;
  return (
    <section
      aria-label={block.title}
      className={`relative rounded-2xl border border-line bg-surface ${className}`}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pt-3.5 pb-2 sm:px-5">
        <h3 className="font-display text-[0.9375rem] font-semibold text-ink">{block.title}</h3>
        {period?.label && (
          <p className="text-xs text-muted">
            {period.label}
            {period.comparedWith?.label && <span> · vs {period.comparedWith.label}</span>}
          </p>
        )}
      </header>
      {children}
      {block.note && <p className="px-4 pb-3 text-xs leading-5 text-muted sm:px-5">{block.note}</p>}
      <BlockLinks links={block.links} />
    </section>
  );
}

function BlockLinks({ links }) {
  const safe = (links ?? []).map(safeLink).filter(Boolean);
  if (!safe.length) return null;
  return (
    <div className="flex flex-wrap gap-2 border-t border-line px-4 py-2.5 sm:px-5">
      {safe.map((l) => (
        <Link
          key={l.to}
          {...linkTo(l.to)}
          className="inline-flex items-center gap-1 rounded-full text-sm font-medium text-forest underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
        >
          {l.label}
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Link>
      ))}
    </div>
  );
}

function Delta({ comparison, format }) {
  const text = comparisonText(comparison, format);
  if (!text) return null;
  const Icon =
    comparison.direction === 'up'
      ? ArrowUpRight
      : comparison.direction === 'down'
        ? ArrowDownRight
        : Minus;
  return (
    <p
      className={`mt-1 inline-flex items-center gap-1 text-xs font-medium tabular-nums ${TONE[comparison.tone] ?? TONE.neutral}`}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      <span>{text}</span>
      <span className="sr-only">
        compared with the earlier period ({formatBlockValue(comparison.previous, format)})
      </span>
    </p>
  );
}

export function MetricsBlock({ block }) {
  const items = block.items ?? [];
  return (
    <CardFrame block={block}>
      <dl className="grid grid-cols-2 border-t border-line sm:grid-cols-3">
        {items.map((m) => (
          <div
            key={m.key}
            className="border-b border-line px-4 py-3 sm:px-5 [&:nth-child(2n)]:border-l sm:[&:nth-child(2n)]:border-l-0 sm:[&:not(:nth-child(3n+1))]:border-l"
          >
            <dt className="text-xs text-muted">{m.label}</dt>
            <dd className="mt-1 font-display text-lg font-semibold tracking-tight wrap-anywhere text-ink tabular-nums">
              {formatBlockValue(m.value, m.format)}
            </dd>
            {m.comparison && (
              <dd>
                <Delta comparison={m.comparison} format={m.format} />
              </dd>
            )}
            {m.hint && <dd className="mt-0.5 text-[0.6875rem] leading-4 text-muted">{m.hint}</dd>}
          </div>
        ))}
      </dl>
      {block.contact && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 pb-1 text-sm wrap-anywhere text-ink-soft sm:px-5">
          {block.contact.email && <span>{block.contact.email}</span>}
          {block.contact.phone && <span>{block.contact.phone}</span>}
          {block.contact.memberSince && (
            <span className="text-muted">Customer since {block.contact.memberSince}</span>
          )}
        </p>
      )}
    </CardFrame>
  );
}

function ChartData({ block, visible = false }) {
  return (
    <div className={visible ? 'overflow-x-auto border-t border-line' : 'sr-only'}>
      <table className="w-full text-sm">
        <caption className="sr-only">{block.title}</caption>
        <thead>
          <tr className="text-left text-xs text-muted">
            <th scope="col" className="px-4 py-2 font-medium sm:px-5">
              Label
            </th>
            {block.series.map((s) => (
              <th key={s.key} scope="col" className="px-4 py-2 text-right font-medium">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.data.map((row) => (
            <tr key={row.label} className="border-t border-line">
              <th scope="row" className="px-4 py-2 text-left font-normal text-ink sm:px-5">
                {row.label}
              </th>
              {block.series.map((s) => (
                <td key={s.key} className="px-4 py-2 text-right tabular-nums">
                  {formatBlockValue(row[s.key], block.format)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ChartBlock({ block }) {
  if (!chartIsDrawable(block)) {
    return (
      <CardFrame block={block}>
        {Array.isArray(block.data) && block.data.length && Array.isArray(block.series) ? (
          <ChartData block={block} visible />
        ) : (
          <p className="px-4 pb-3 text-sm text-muted sm:px-5">No data to chart for this period.</p>
        )}
      </CardFrame>
    );
  }
  const height =
    block.chart === 'hbar'
      ? Math.min(360, 48 + block.data.length * 30)
      : block.chart === 'donut'
        ? 220
        : 240;
  return (
    <CardFrame block={block}>
      <figure className="relative m-0 px-2 pb-3 sm:px-3">
        <div style={{ height }} aria-hidden="true" data-chart-type={block.chart}>
          <Suspense
            fallback={
              <div className="size-full animate-pulse rounded-xl bg-sf-skeleton motion-reduce:animate-none" />
            }
          >
            <BusinessChart block={block} />
          </Suspense>
        </div>
        <ChartData block={block} />
      </figure>
    </CardFrame>
  );
}

export function TableBlock({ block }) {
  const columns = block.columns ?? [];
  const rows = block.rows ?? [];
  return (
    <CardFrame block={block}>
      {rows.length === 0 ? (
        <p className="px-4 pb-3 text-sm text-muted sm:px-5">Nothing to list.</p>
      ) : (
        <div className="overflow-x-auto border-t border-line max-md:stack-table">
          <table role="table" className="w-full min-w-[32rem] text-sm">
            <caption className="sr-only">{block.title}</caption>
            <thead role="rowgroup" className="bg-sf-canvas">
              <tr role="row">
                {columns.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    role="columnheader"
                    className={`px-4 py-2 text-xs font-medium whitespace-nowrap text-muted first:pl-4 sm:first:pl-5 ${c.align === 'end' || ['pkr', 'count', 'percent', 'hours'].includes(c.format) ? 'text-right' : 'text-left'}`}
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((row, i) => {
                const target = safeLink(row.link);
                return (
                  <tr key={i} role="row" className="border-t border-line align-top">
                    {columns.map((c, ci) => {
                      const text = formatBlockValue(row.cells?.[c.key], c.format ?? 'text');
                      const numeric =
                        c.align === 'end' ||
                        ['pkr', 'count', 'percent', 'hours'].includes(c.format);
                      return (
                        <td
                          key={c.key}
                          role="cell"
                          className={`px-4 py-2 first:pl-4 sm:first:pl-5 ${numeric ? 'text-right tabular-nums whitespace-nowrap' : 'text-ink'}`}
                        >
                          {ci > 0 && (
                            <span className="table-stack-label hidden" aria-hidden="true">
                              {c.label}
                            </span>
                          )}
                          {ci === 0 && target ? (
                            <Link
                              {...linkTo(target.to)}
                              className="font-medium text-forest underline-offset-4 hover:underline"
                            >
                              {text}
                            </Link>
                          ) : (
                            <span className="table-stack-value contents">{text}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {block.truncated && (
        <p className="border-t border-line px-4 py-2 text-xs text-muted sm:px-5">
          Showing {block.truncated.shown} of {block.truncated.total}.
        </p>
      )}
    </CardFrame>
  );
}

const SECTION_TONE = {
  negative: 'bg-danger-soft text-danger-ink',
  warning: 'bg-warning-soft text-warning-ink',
  positive: 'bg-success-soft text-success-ink',
  neutral: 'bg-sf-tint text-forest',
};

export function SummaryBlock({ block }) {
  const sections = block.sections ?? [];
  return (
    <CardFrame block={block}>
      <ul className="border-t border-line">
        {sections.map((s) => {
          const target = safeLink(s.link);
          return (
            <li key={s.key} className="border-b border-line px-4 py-2.5 last:border-b-0 sm:px-5">
              <div className="flex items-center gap-3">
                <span
                  className={`inline-flex min-w-8 justify-center rounded-full px-2 py-0.5 text-sm font-semibold tabular-nums ${s.count === 0 ? 'bg-sunken text-muted' : (SECTION_TONE[s.tone] ?? SECTION_TONE.neutral)}`}
                >
                  {s.count}
                </span>
                <span className="min-w-0 flex-1 text-sm text-ink">{s.label}</span>
                {target && s.count > 0 && (
                  <Link
                    {...linkTo(target.to)}
                    className="shrink-0 text-sm font-medium text-forest underline-offset-4 hover:underline"
                  >
                    Open<span className="sr-only"> {s.label}</span>
                  </Link>
                )}
              </div>
              {s.items?.length > 0 && (
                <ul className="mt-1.5 ml-11 space-y-1">
                  {s.items.slice(0, 4).map((item, i) => {
                    const l = safeLink(item.link);
                    return (
                      <li key={i} className="text-sm text-ink-soft">
                        {l ? (
                          <Link
                            {...linkTo(l.to)}
                            className="text-forest underline-offset-4 hover:underline"
                          >
                            {item.label}
                          </Link>
                        ) : (
                          item.label
                        )}
                        {item.detail && <span className="text-muted"> · {item.detail}</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </CardFrame>
  );
}

const RENDERERS = {
  metrics: MetricsBlock,
  chart: ChartBlock,
  table: TableBlock,
  summary: SummaryBlock,
};

export default function BusinessBlocks({ blocks }) {
  const shown = (blocks ?? []).filter((b) => RENDERERS[b?.type]);
  if (!shown.length) return null;
  return (
    <div className="mt-3 space-y-3">
      {shown.map((b) => {
        const Block = RENDERERS[b.type];
        return <Block key={b.id} block={b} />;
      })}
    </div>
  );
}
