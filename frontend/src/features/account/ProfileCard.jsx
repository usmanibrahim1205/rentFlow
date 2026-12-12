import { useId } from 'react';
import Card from '../../components/ui/Card.jsx';

/**
 * One section of the customer profile: its own white surface on the Warm Ivory
 * page, with a section icon, a title and a one-line description, its status on
 * the right (a StatusBadge, the text carries the meaning) and the section's
 * main action beside it. The content sits below; nothing in it is another card.
 *
 * `tone="flo"` is the branded treatment of the WhatsApp + Flo section: a Soft
 * Sage wash, a sage hairline and Flo in place of the icon (`mark`).
 */
export default function ProfileCard({
  icon: Icon,
  mark,
  title,
  description,
  status,
  action,
  tone = 'default',
  className = '',
  children,
  ...props
}) {
  const headingId = useId();
  const flo = tone === 'flo';
  return (
    <Card
      aria-labelledby={headingId}
      data-tone={tone}
      className={`rf-profile-card relative overflow-hidden p-5 sm:p-6 ${
        flo
          ? 'border-sage/60 bg-[linear-gradient(160deg,var(--color-sf-lime-wash)_0%,var(--color-surface)_58%)]'
          : ''
      } ${className}`}
      {...props}
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-3.5">
          {mark ?? (
            <span
              aria-hidden="true"
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-sf-lime-soft text-forest"
            >
              <Icon strokeWidth={1.75} className="size-[1.125rem]" />
            </span>
          )}
          <div className="min-w-0">
            <h2
              id={headingId}
              className="font-manrope text-[1.0625rem] leading-6 font-bold tracking-[-0.01em] text-ink"
            >
              {title}
            </h2>
            {description && (
              <p className="mt-0.5 text-[0.8125rem] leading-5 text-muted">{description}</p>
            )}
          </div>
        </div>
        {(status || action) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:pl-[3.375rem]">
            {status}
            {action}
          </div>
        )}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </Card>
  );
}

/** A labelled value row inside a profile card's <dl> (icon, label, value). */
export function ProfileField({ icon: Icon, label, children }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center">
      <dt className="flex items-center gap-2.5 text-[0.8125rem] text-muted">
        <Icon aria-hidden="true" strokeWidth={1.75} className="size-4 shrink-0" />
        {label}
      </dt>
      <dd className="pl-[1.625rem] text-sm font-medium break-all text-ink sm:pl-0">{children}</dd>
    </div>
  );
}
