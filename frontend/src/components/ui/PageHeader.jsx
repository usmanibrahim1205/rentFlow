import { Link } from 'react-router';

/** Page title row with optional back link, meta line and actions. */
export default function PageHeader({ title, back, meta, actions }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pt-8 pb-6">
      <div className="min-w-0">
        {back && (
          <Link
            to={back.to}
            className="text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
          >
            ← {back.label}
          </Link>
        )}
        <h1 className="mt-1 text-2xl font-semibold tracking-tight break-words">{title}</h1>
        {meta && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-soft">{meta}</div>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
