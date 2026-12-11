/** Page title row for customer account pages (Space Grotesk, calmer than the storefront). */
export default function AccountHeader({ title, description, actions, overline }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-line pb-5 sm:gap-y-4 sm:pb-6">
      <div className="min-w-0">
        {overline && <p className="type-overline text-muted">{overline}</p>}
        <h1 className="mt-1 font-display text-[1.75rem] leading-tight font-semibold tracking-tight break-words sm:text-[2.125rem]">
          {title}
        </h1>
        {description && (
          <p className="mt-1.5 max-w-reading text-[0.9375rem] text-ink-soft sm:mt-2 sm:text-base">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
