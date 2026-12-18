import { useId, useState } from 'react';
import Button from '../../../components/ui/Button.jsx';
import DataTable from '../../../components/ui/DataTable.jsx';

/**
 * A chart with its equivalent data table, framed as one vendor Card (Phase R5).
 *
 * The chart is decorative for assistive technology (aria-hidden); the table is
 * the accessible alternative and is always in the DOM. Collapsed, it sits in a
 * visually hidden WRAPPER — not on the <table> itself: a table ignores
 * `width: 1px` and keeps its content width, so an `sr-only` table widened the
 * whole page at phone sizes (the Phase 9D Analytics overflow). Expanded, it is
 * the shared DataTable, which scrolls inside its own region.
 *
 * `columns`: [key, label, format?]; the first column labels the row.
 */
export default function ChartFigure({
  title,
  description,
  data,
  columns,
  children,
  empty: emptyText,
}) {
  const [table, setTable] = useState(false);
  const titleId = useId();
  const empty = !data.length || data.every((d) => columns.slice(1).every(([k]) => !d[k]));
  const rows = data.map((d, i) => ({ ...d, __key: `${d[columns[0][0]] ?? ''}-${i}` }));
  const value = (row, key, fmt) =>
    row[key] === null || row[key] === undefined ? '—' : fmt ? fmt(row[key]) : row[key];

  return (
    <figure
      aria-labelledby={titleId}
      className="relative min-w-0 space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5"
    >
      <figcaption>
        <p id={titleId} className="text-base leading-6 font-semibold tracking-[-0.01em] text-ink">
          {title}
        </p>
        {description && (
          <p className="mt-0.5 max-w-reading text-[0.8125rem] leading-5 text-muted">
            {description}
          </p>
        )}
      </figcaption>
      {empty ? (
        <p className="rounded-lg border border-dashed border-line-strong/60 px-4 py-8 text-center text-sm text-muted">
          {emptyText ?? 'No activity in this period.'}
        </p>
      ) : (
        <>
          <div className="h-56 w-full min-w-0 sm:h-64" aria-hidden="true">
            {children}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="max-sm:min-h-11"
            aria-expanded={table}
            onClick={() => setTable((t) => !t)}
          >
            {table ? 'Hide data table' : 'Show data table'}
          </Button>
          {table ? (
            <DataTable
              caption={title}
              stackBelow="md"
              getRowKey={(r) => r.__key}
              rows={rows}
              columns={columns.map(([key, label, fmt], i) => ({
                key,
                header: label,
                numeric: i > 0,
                render: (row) => value(row, key, fmt),
              }))}
            />
          ) : (
            <div className="sr-only">
              <table>
                <caption>{title}</caption>
                <thead>
                  <tr>
                    {columns.map(([key, label]) => (
                      <th key={key} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.__key}>
                      {columns.map(([key, , fmt]) => (
                        <td key={key}>{value(row, key, fmt)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </figure>
  );
}
