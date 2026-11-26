/**
 * Heading for a section within a page: a rule above (the section separator,
 * instead of a card around it), the title, optional description and actions.
 * `as` picks the heading level so the outline stays correct (default h2).
 */
export default function SectionHeader({
  title,
  description,
  actions,
  as: Heading = 'h2',
  id,
  rule = true,
}) {
  return (
    <div
      className={`flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pb-3 ${
        rule ? 'border-t border-line pt-6' : ''
      }`}
    >
      <div className="min-w-0">
        <Heading id={id} className="type-section">
          {title}
        </Heading>
        {description && <p className="mt-1 max-w-reading text-sm text-ink-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
