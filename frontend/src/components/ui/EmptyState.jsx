// Inside the customer workspace (account pages, `data-workspace="customer"`) the empty state
// is a designed surface: a white card, the icon in a sage medallion and a Manrope title.
// Elsewhere it stays the flat dashed rule. (Class names are written out in full so
// Tailwind can find them.)
const WORKSPACE_FULL =
  '[[data-workspace=customer]_&]:rounded-2xl [[data-workspace=customer]_&]:border-solid [[data-workspace=customer]_&]:border-line [[data-workspace=customer]_&]:bg-surface [[data-workspace=customer]_&]:py-14 [[data-workspace=customer]_&]:shadow-card';
const WORKSPACE_COMPACT =
  '[[data-workspace=customer]_&]:rounded-xl [[data-workspace=customer]_&]:border-line [[data-workspace=customer]_&]:bg-canvas/60';
const WORKSPACE_ICON =
  '[[data-workspace=customer]_&]:mb-4 [[data-workspace=customer]_&]:size-12 [[data-workspace=customer]_&]:rounded-full [[data-workspace=customer]_&]:bg-sf-tint [[data-workspace=customer]_&]:text-forest';
const WORKSPACE_TITLE =
  '[[data-workspace=customer]_&]:font-display [[data-workspace=customer]_&]:text-base [[data-workspace=customer]_&]:font-semibold';

/**
 * Nothing-to-show state: what is empty, why or what to do next, and at most
 * one action. Flat with a dashed rule — an empty list is not an error.
 * `icon` (a Lucide component) is optional and decorative. `compact` is the
 * in-card variant (Phase R1): shorter, so a quiet panel does not dominate.
 * Corners round only inside the vendor portal and the customer workspace; the
 * storefront keeps them square.
 */
export default function EmptyState({ title, children, action, icon: Icon, compact = false }) {
  return (
    <div
      className={`border border-dashed border-line-strong/60 text-center [[data-portal=vendor]_&]:rounded-lg ${
        compact ? `px-4 py-6 ${WORKSPACE_COMPACT}` : `px-6 py-12 ${WORKSPACE_FULL}`
      }`}
    >
      {Icon && (
        <span
          aria-hidden="true"
          className={`mx-auto flex items-center justify-center text-slate ${
            compact ? 'mb-2' : `mb-3 ${WORKSPACE_ICON}`
          }`}
        >
          <Icon strokeWidth={1.5} className={compact ? 'size-5' : 'size-6'} />
        </span>
      )}
      <p className={`text-sm font-medium text-ink ${compact ? '' : WORKSPACE_TITLE}`}>{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>}
      {action && (
        <div className={compact ? 'mt-3' : 'mt-4 [[data-workspace=customer]_&]:mt-5'}>{action}</div>
      )}
    </div>
  );
}
