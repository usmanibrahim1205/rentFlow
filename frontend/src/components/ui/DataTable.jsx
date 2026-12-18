/**
 * Data table for operational lists. Plain semantic <table> (no grid role), so
 * screen readers announce headers with every cell.
 *
 * `columns`: [{ key, header, render?(row), align?: 'left'|'right', numeric?,
 *   width?, hideBelow?: 'sm'|'md'|'lg' }] — numeric columns right-align and use
 *   tabular numerals.
 * `caption` is required (visually hidden unless `showCaption`): it names the
 *   table for assistive technology.
 * `density`: 'compact' (vendor default, 40px rows) | 'comfortable' (48px).
 * `variant`: 'rule' (default: flush, carbon header rule) | 'card' (Phase R3:
 *   edge-to-edge inside a vendor Card — tinted header strip, 16px side gutters).
 * Wide tables scroll horizontally inside a keyboard-focusable region, never
 * the page. Rows are not clickable as a whole: put a link in the primary cell
 * (keyboard and screen-reader users need a real link).
 * `stackBelow`: 'md' or 'lg' opts a list into labelled rows at narrower widths.
 */
const HIDE = { sm: 'hidden sm:table-cell', md: 'hidden md:table-cell', lg: 'hidden lg:table-cell' };
const STACK = { md: 'max-md:stack-table', lg: 'max-lg:stack-table' };

export default function DataTable({
  columns,
  rows,
  getRowKey = (row) => row.id,
  caption,
  showCaption = false,
  density = 'compact',
  empty = 'Nothing to show.',
  minWidth,
  variant = 'rule',
  stackBelow,
}) {
  const card = variant === 'card';
  const cellY = density === 'compact' ? 'py-2' : 'py-3';
  const cellClass = (column) =>
    [
      card ? `px-3 ${cellY} first:pl-4 last:pr-4` : `px-3 ${cellY} first:pl-0 last:pr-0`,
      column.numeric || column.align === 'right' ? 'text-right tabular-nums' : 'text-left',
      column.hideBelow ? HIDE[column.hideBelow] : '',
    ].join(' ');

  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      // `relative`: visually-hidden (absolutely positioned) cells must be clipped by
      // this scroll region, or they widen the whole page (found in Phase 9D).
      className={`relative min-w-0 overflow-x-auto focus-visible:outline-offset-4 ${STACK[stackBelow] ?? ''}`}
    >
      <table
        role="table"
        className="w-full min-w-(--table-min-width) border-collapse text-table"
        style={{ '--table-min-width': typeof minWidth === 'number' ? `${minWidth}px` : minWidth }}
      >
        <caption className={showCaption ? 'pb-2 text-left type-label text-ink' : 'sr-only'}>
          {caption}
        </caption>
        <thead role="rowgroup">
          <tr
            role="row"
            className={card ? 'border-b border-line bg-sunken/60' : 'border-b border-ink'}
          >
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                role="columnheader"
                style={{ width: column.width }}
                className={`${cellClass(column)} type-caption font-semibold tracking-wide text-ink-soft uppercase`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.length === 0 ? (
            <tr role="row">
              <td
                role="cell"
                colSpan={columns.length}
                className="py-8 text-center text-sm text-muted"
              >
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={getRowKey(row)}
                role="row"
                className="border-b border-line align-top last:border-b-0 hover:bg-hover"
              >
                {columns.map((column, index) => {
                  const content = column.render ? column.render(row) : row[column.key];
                  const label =
                    index > 0 && typeof column.header === 'string' ? column.header : null;
                  return (
                    <td key={column.key} role="cell" className={cellClass(column)}>
                      {stackBelow && label ? (
                        <>
                          <span aria-hidden="true" className="table-stack-label hidden">
                            {label}
                          </span>
                          <div className="table-stack-value contents">{content}</div>
                        </>
                      ) : (
                        content
                      )}
                    </td>
                  );
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
