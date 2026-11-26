import { CircleAlert } from 'lucide-react';

/** Page-level error (route errors, not found, access denied). `as` sets the heading level. */
export default function ErrorState({
  title = 'Something went wrong',
  message,
  action,
  as: Heading = 'h1',
}) {
  return (
    <div role="alert" className="max-w-xl py-16">
      <p className="inline-flex items-center gap-1.5 type-overline text-danger-ink">
        <CircleAlert aria-hidden="true" className="size-4" />
        Error
      </p>
      <Heading className="mt-3 type-title">{title}</Heading>
      {message && <p className="mt-3 text-ink-soft">{message}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
