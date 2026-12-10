/**
 * Nothing-to-show state: what is empty, why or what to do next, and at most
 * one action. Flat with a dashed rule — an empty list is not an error.
 * `icon` (a Lucide component) is optional and decorative. `compact` is the
 * in-card variant (Phase R1): shorter, so a quiet panel does not dominate.
 * Corners round only inside the vendor portal; the storefront keeps them square.
 */
export default function EmptyState({ title, children, action, icon: Icon, compact = false }) {
  return (
    <div
      className={`border border-dashed border-line-strong/60 text-center [[data-portal=vendor]_&]:rounded-lg ${
        compact ? 'px-4 py-6' : 'px-6 py-12'
      }`}
    >
      {Icon && (
        <Icon
          aria-hidden="true"
          strokeWidth={1.5}
          className={`mx-auto text-slate ${compact ? 'mb-2 size-5' : 'mb-3 size-6'}`}
        />
      )}
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>}
      {action && <div className={compact ? 'mt-3' : 'mt-4'}>{action}</div>}
    </div>
  );
}
