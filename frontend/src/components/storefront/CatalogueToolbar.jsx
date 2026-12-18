export default function CatalogueToolbar({ search, count, view, children }) {
  return (
    <div className="mb-3.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[1.125rem] border border-linen bg-porcelain/65 p-2.5 shadow-card sm:px-4 lg:flex lg:flex-wrap lg:justify-between lg:gap-x-4">
      {search && (
        <div className="col-span-2 min-w-0 lg:order-1 lg:max-w-lg lg:flex-1">{search}</div>
      )}
      <p aria-live="polite" className="min-w-0 text-sm font-extrabold text-ink tabular-nums">
        {count}
      </p>
      <div className="contents lg:order-2 lg:flex lg:shrink-0 lg:items-center lg:gap-3">
        {view && <div className="justify-self-end lg:order-1">{view}</div>}
        <div className="col-span-2 flex min-w-0 items-center gap-2">{children}</div>
      </div>
    </div>
  );
}
