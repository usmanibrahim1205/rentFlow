import {
  CircleAlert,
  FileText,
  ImagePlus,
  LoaderCircle,
  PencilLine,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Button from '../../components/ui/Button.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { rentalApi } from './rental.api.js';
import PrivateFileThumb from '../../components/ui/PrivateFileThumb.jsx';

const PANEL = 'rounded-xl border border-linen bg-porcelain p-4 sm:p-5';
const READING = new Set(['queued', 'pending']);

/** Fields shown back to the customer, in reading order. */
const FIELDS = [
  ['amount', 'Amount sent'],
  ['senderAccountTitle', 'Sent from'],
  ['sourceInstitution', 'Bank or wallet'],
  ['senderTxnId', 'Transaction ID'],
  ['transactionAt', 'Date and time'],
  ['receiverAccountTitle', 'Paid to'],
  ['receiverAccount', 'Receiving account'],
  ['transactionStatus', 'Status'],
  ['reference', 'Reference or remarks'],
];

const kb = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

function shownValue(key, field) {
  if (!field) return null;
  if (key === 'amount' && typeof field.value === 'number') return formatPKR(field.value);
  if (key === 'transactionAt' && field.value) return `${formatDateTime(field.value)} PKT`;
  return field.printed;
}

/** Local selection before submitting: preview, remove, replace. Nothing is sent yet. */
function Picker({ upload, onSubmitted }) {
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [progress, setProgress] = useState(null); // 0…1 while uploading
  const [problem, setProblem] = useState('');

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  function choose(event) {
    const next = event.target.files?.[0];
    event.target.value = ''; // the same file can be chosen again after removal
    if (!next) return;
    setProblem('');
    if (!upload.accepts.includes(next.type)) {
      setProblem('Choose a JPEG, PNG or WebP image, or a PDF receipt.');
      return;
    }
    if (next.size > upload.maxBytes) {
      setProblem(`Receipts must be ${kb(upload.maxBytes)} or smaller.`);
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(next);
    setPreview(next.type.startsWith('image/') ? URL.createObjectURL(next) : null);
  }

  function remove() {
    if (preview) URL.revokeObjectURL(preview);
    setFile(null);
    setPreview(null);
    setProblem('');
  }

  async function submit() {
    if (!file || progress !== null) return; // one submission at a time
    setProblem('');
    setProgress(0);
    try {
      const { payment } = await rentalApi.uploadReceipt(upload.reference, file, {
        onProgress: setProgress,
      });
      remove();
      onSubmitted(payment);
    } catch (error) {
      setProblem(error.message);
    } finally {
      setProgress(null);
    }
  }

  const busy = progress !== null;
  return (
    <div className="mt-3 space-y-3">
      <input
        ref={input}
        type="file"
        accept={upload.accepts.join(',')}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={choose}
      />
      {!file ? (
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong/70 bg-sf-lime-wash/60 px-4 py-6 text-center transition-colors hover:border-forest hover:bg-sf-lime-wash"
        >
          <ImagePlus aria-hidden="true" className="size-6 text-forest" />
          <span className="text-sm font-semibold text-ink">Choose your receipt</span>
          <span className="text-xs text-muted">
            Screenshot, photo or PDF · up to {kb(upload.maxBytes)}
          </span>
        </button>
      ) : (
        <div className="flex items-center gap-3 rounded-lg border border-linen p-3">
          {preview ? (
            <img
              src={preview}
              alt="Selected receipt"
              className="size-20 shrink-0 rounded-md bg-sf-well object-cover"
            />
          ) : (
            <span className="inline-flex size-20 shrink-0 items-center justify-center rounded-md bg-sf-well">
              <FileText aria-hidden="true" className="size-7 text-muted" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-ink">{file.name}</p>
            <p className="text-xs text-muted">{kb(file.size)}</p>
            {!busy && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => input.current?.click()}
                  className={buttonClass('secondary', 'sm')}
                >
                  Replace
                </button>
                <button type="button" onClick={remove} className={buttonClass('ghost', 'sm')}>
                  <Trash2 aria-hidden="true" />
                  Remove
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {busy && (
        <div aria-live="polite">
          <div className="flex justify-between text-xs text-ink-soft">
            <span>{progress < 1 ? 'Uploading…' : 'Saving your receipt…'}</span>
            <span className="tabular-nums">{Math.round(progress * 100)}%</span>
          </div>
          <div
            className="mt-1 h-1.5 overflow-hidden rounded-full bg-linen"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            aria-label="Upload progress"
          >
            <div
              className="h-full rounded-full bg-forest transition-[width]"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
        </div>
      )}
      {problem && (
        <Notice tone="danger" icon={CircleAlert} role="alert">
          {problem}
        </Notice>
      )}
      {file && (
        <Button
          icon={Upload}
          className="w-full sm:w-auto"
          loading={busy}
          loadingLabel="Uploading…"
          onClick={submit}
        >
          Submit receipt
        </Button>
      )}
    </div>
  );
}

/** The customer's own corrections: stored beside the reading, never treated as verified. */
function Corrections({ reference, receipt, onSaved }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(() => receipt.corrections?.values ?? {});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setProblem('');
    try {
      const clean = Object.fromEntries(
        Object.entries(values).filter(([, v]) => typeof v === 'string' && v.trim()),
      );
      const { payment } = await rentalApi.correctReceipt(reference, receipt.id, clean);
      onSaved(payment);
      setOpen(false);
    } catch (error) {
      setProblem(error.message);
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold text-forest underline-offset-4 hover:underline"
      >
        <PencilLine aria-hidden="true" className="size-4" />
        {receipt.corrections ? 'Edit your corrections' : 'Something wrong? Correct it'}
      </button>
    );
  }
  return (
    <form onSubmit={save} className="space-y-3 rounded-lg bg-sunken/60 p-3">
      <p className="text-xs text-ink-soft">
        Your corrections are kept next to what the receipt shows. They help the rental team, but the
        payment is still verified from the money received.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {FIELDS.map(([key, label]) => (
          <label key={key} className="block text-xs font-medium text-ink-soft">
            {label}
            <input
              type="text"
              maxLength={160}
              value={values[key] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              className="mt-1 block min-h-10 w-full rounded-md border border-line-strong bg-surface px-2.5 text-sm text-ink"
            />
          </label>
        ))}
      </div>
      {problem && <p className="text-sm text-danger-ink">{problem}</p>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" loading={saving} loadingLabel="Saving…">
          Save corrections
        </Button>
        <button type="button" className={buttonClass('ghost', 'sm')} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ReceiptItem({ reference, receipt, expected, canEdit, onView }) {
  const x = receipt.extraction;
  const [retrying, setRetrying] = useState(false);
  const isImage = receipt.contentType.startsWith('image/');
  const fileUrl = rentalApi.receiptFileUrl(reference, receipt.id);

  async function retry() {
    setRetrying(true);
    try {
      const { payment } = await rentalApi.retryReceiptReading(reference, receipt.id);
      onView(payment);
    } finally {
      setRetrying(false);
    }
  }

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <PrivateFileThumb
          url={fileUrl}
          contentType={receipt.contentType}
          alt="Submitted receipt"
          label={isImage ? 'Open submitted receipt' : 'Download submitted PDF receipt'}
          className="size-14"
        />
        <div className="min-w-0 text-sm">
          <p className="font-medium text-ink">
            Receipt submitted at {formatTime(receipt.submittedAt)} PKT
          </p>
          <p className="text-xs text-muted">
            {isImage ? 'Image' : 'PDF'} · {kb(receipt.size)}
          </p>
        </div>
      </div>

      {READING.has(x.status) && (
        <p className="flex items-center gap-2 text-sm text-ink-soft" aria-live="polite">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin text-forest" />
          Reading the payment details from your receipt…
        </p>
      )}
      {x.status === 'failed' && (
        <Notice tone="warning" icon={CircleAlert}>
          {x.error?.message ?? 'The receipt could not be read automatically.'} Your receipt is
          saved.
          {x.retryable && (
            <button
              type="button"
              onClick={retry}
              disabled={retrying}
              className="ml-1 inline-flex items-center gap-1 font-semibold underline underline-offset-2"
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
              Try reading again
            </button>
          )}
        </Notice>
      )}
      {x.status === 'unavailable' && (
        <Notice tone="neutral" icon={CircleAlert}>
          Automatic reading is not available right now. Your receipt is saved and will be checked
          with your payment.
        </Notice>
      )}
      {x.status === 'unreadable' && (
        <Notice tone="warning" icon={CircleAlert}>
          {x.documentKind === 'not_a_receipt'
            ? 'This file does not look like a payment receipt.'
            : 'This receipt is hard to read.'}{' '}
          If you can, upload a clearer screenshot of the transfer confirmation.
        </Notice>
      )}

      {x.status === 'completed' && x.fields && (
        <div>
          <p className="text-xs font-medium text-muted">
            {canEdit
              ? 'Read from your receipt — not yet verified'
              : 'Read from your receipt (your payment itself is checked against the money received)'}
          </p>
          <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {FIELDS.map(([key, label]) => {
              const value = shownValue(key, x.fields[key]);
              const corrected = receipt.corrections?.values?.[key];
              return (
                <div key={key} className="min-w-0">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className="break-words text-ink">
                    {value ?? <span className="text-muted">Not shown</span>}
                    {corrected && (
                      <span className="block text-xs text-ink-soft">You said: {corrected}</span>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          {x.comparison?.amount &&
            x.comparison.amount !== 'match' &&
            x.comparison.amount !== 'missing' && (
              <Notice tone="warning" icon={CircleAlert} className="mt-3">
                The amount on this receipt differs from {formatPKR(expected)}. The rental team will
                check this payment by hand.
              </Notice>
            )}
        </div>
      )}
      {canEdit && ['completed', 'unreadable', 'failed', 'unavailable'].includes(x.status) && (
        <Corrections reference={reference} receipt={receipt} onSaved={onView} />
      )}
    </li>
  );
}

/**
 * Receipt evidence on the prepaid checkout. Submitting a receipt only records
 * evidence: the booking is confirmed by the server once the payment is
 * verified, never by this component.
 */
export default function ReceiptUpload({ view, onView }) {
  const items = view.receipts.items ?? [];
  const upload = { ...view.receiptUpload, reference: view.reference };
  const canEdit = ['awaiting_payment', 'verifying', 'needs_review'].includes(view.state);
  return (
    <section aria-labelledby="receipt-heading" className={PANEL}>
      <h2 id="receipt-heading" className="text-[0.9375rem] font-bold text-ink">
        {items.length ? 'Your payment receipt' : 'Upload your payment receipt'}
      </h2>
      {!items.length && (
        <p className="mt-1 text-sm text-ink-soft">
          After sending the payment, upload the confirmation screen or PDF from your bank or wallet.
        </p>
      )}
      {items.length > 0 && (
        <ul className="mt-3 divide-y divide-linen">
          {items.map((receipt) => (
            <ReceiptItem
              key={receipt.id}
              reference={view.reference}
              receipt={receipt}
              expected={view.amounts.payableNow}
              canEdit={canEdit}
              onView={onView}
            />
          ))}
        </ul>
      )}
      {upload.available && (
        <>
          {items.length > 0 && (
            <p className="mt-4 border-t border-linen pt-4 text-sm text-ink-soft">
              Wrong file or hard to read? You can add another receipt.
            </p>
          )}
          <Picker upload={upload} onSubmitted={onView} />
        </>
      )}
    </section>
  );
}
