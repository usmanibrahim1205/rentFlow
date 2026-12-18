import { Download, FileText } from 'lucide-react';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';

/**
 * Batch B: issued invoices and receipts for one rental. Documents are fixed
 * when issued (numbered, never edited); a later change gets its own
 * supplementary document. Downloads are plain links: the server checks the
 * session and serves the PDF as an attachment.
 */
export default function RentalDocuments({ load, urlFor, cacheKey }) {
  const documents = useResource(
    (signal) => load({ signal }).then((r) => r.items),
    ['rental-documents', ...cacheKey],
  );

  if (documents.status === 'loading' && !documents.data) {
    return <p className="text-sm text-muted">Loading documents…</p>;
  }
  if (documents.status === 'error') {
    return <LoadError error={documents.error} onRetry={documents.reload} what="the documents" />;
  }
  const items = documents.data ?? [];
  if (items.length === 0) {
    return (
      <EmptyState compact icon={FileText} title="No documents yet">
        The invoice is issued at pickup; receipts follow each recorded payment.
      </EmptyState>
    );
  }
  return (
    <ul className="divide-y divide-line border-y border-line text-sm" aria-label="Documents">
      {items.map((d) => (
        <li
          key={d.number}
          className="flex flex-wrap items-center justify-between gap-3 py-3 [[data-portal=vendor]_&]:max-sm:items-start"
        >
          <div className="min-w-0 wrap-anywhere [[data-portal=vendor]_&]:max-sm:flex-1">
            <p className="font-medium">{d.title}</p>
            <p className="text-xs text-muted tabular-nums">
              <span className="font-mono">{d.number}</span> · {formatDateTime(d.issuedAt)} ·{' '}
              {formatPKR(Math.abs(d.total))}
            </p>
          </div>
          <a
            href={urlFor(d.number)}
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline [[data-portal=vendor]_&]:max-sm:min-h-11 [[data-portal=vendor]_&]:max-sm:rounded-lg [[data-portal=vendor]_&]:max-sm:bg-brand-soft [[data-portal=vendor]_&]:max-sm:px-3 [[data-portal=vendor]_&]:max-sm:text-forest"
          >
            <Download aria-hidden="true" className="size-4" />
            PDF{' '}
            <span className="sr-only">
              — download {d.title} {d.number}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
