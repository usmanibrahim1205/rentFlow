/**
 * Nothing-to-show state: what is empty, why or what to do next, and at most
 * one action. Flat with a dashed rule — an empty list is not an error.
 * `icon` (a Lucide component) is optional and decorative.
 */
export default function EmptyState({ title, children, action, icon: Icon }) {
  return (
    <div className="border border-dashed border-line-strong/60 px-6 py-12 text-center">
      {Icon && (
        <Icon aria-hidden="true" strokeWidth={1.5} className="mx-auto mb-3 size-6 text-slate" />
      )}
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
