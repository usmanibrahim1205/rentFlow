import {
  CalendarPlus,
  CheckCircle2,
  FileUp,
  MessageSquareWarning,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Wallet,
  ArchiveX,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import DateTimeField from '../../components/form/DateTimeField.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { useToast } from '../../components/ui/toast.js';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime, localInputToIso, toLocalInput } from '../../lib/time.js';
import { PAYMENT_STAGE, REFUND_METHODS, SET_ASIDE_KINDS } from './paymentLabels.js';
import { paymentsApi } from './payments.api.js';

/**
 * The decisions a vendor can take on one payment. Each one opens a dialog that
 * states its effect and requires a reason (kept in the audit history). Only the
 * actions the server allows right now are offered; the server checks everything again.
 */

function ReasonField({ value, onChange }) {
  return (
    <TextAreaField
      label="Reason for this decision"
      hint="Kept in the payment's audit history (not sent to the customer)."
      rows={2}
      required
      minLength={5}
      maxLength={1000}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function ActionDialog({ open, onClose, title, ...form }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title={title} dismissible={!busy}>
      {/* Mounted only while open, so every opening starts with an empty reason. */}
      {open && <ActionForm {...form} onClose={onClose} busy={busy} setBusy={setBusy} />}
    </Dialog>
  );
}

function ActionForm({
  effect,
  tone = 'primary',
  submitLabel,
  canSubmit,
  onSubmit,
  onClose,
  busy,
  setBusy,
  children,
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const ready = reason.trim().length >= 5 && canSubmit !== false;
  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await onSubmit(reason.trim());
          setBusy(false);
          onClose();
        } catch (caught) {
          setError(caught.message);
          setBusy(false);
        }
      }}
    >
      <p className="text-sm text-ink-soft">{effect}</p>
      {children}
      <ReasonField value={reason} onChange={setReason} />
      {error && <FormMessage>{error}</FormMessage>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy} className="max-sm:flex-1">
          Back
        </Button>
        <Button
          type="submit"
          variant={tone === 'danger' ? 'danger' : 'primary'}
          loading={busy}
          loadingLabel="Saving…"
          disabled={!ready}
          className="max-sm:flex-1"
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** Choose the booking the verified money is for (default: the one it was evaluated against). */
function BookingPicker({ caseId, amount, value, onChange, purpose = 'booking' }) {
  const balance = purpose === 'balance';
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState({ status: 'loading', items: [] });
  useEffect(() => {
    const controller = new AbortController();
    paymentsApi
      .candidates(caseId, query, { signal: controller.signal }, purpose)
      .then((res) => setState({ status: 'ready', items: res.items }))
      .catch((error) => {
        if (error.name !== 'AbortError') setState({ status: 'error', items: [], error });
      });
    return () => controller.abort();
  }, [caseId, query, purpose]);
  return (
    <div className="space-y-2">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setQuery(search.trim());
        }}
      >
        <SearchField
          label="Find the booking"
          placeholder="Reference or customer name"
          className="min-w-0 flex-1"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => {
            setSearch('');
            setQuery('');
          }}
        />
        <Button type="submit" variant="secondary">
          Find
        </Button>
      </form>
      {state.status === 'error' && <FormMessage>{state.error.message}</FormMessage>}
      {state.status === 'ready' && state.items.length === 0 && (
        <p className="text-sm text-muted">
          {balance
            ? 'No rental with an amount owed found.'
            : 'No open booking found. Only live holds can be confirmed.'}
        </p>
      )}
      <fieldset className="space-y-1.5">
        <legend className="sr-only">Booking</legend>
        {state.items.map((b) => (
          <label
            key={b.id}
            className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 ${
              value === b.id ? 'border-carbon bg-brand-soft/40' : 'border-line'
            } ${b.eligible ? '' : 'opacity-75'}`}
          >
            <input
              type="radio"
              name="booking"
              className="mt-1 size-4 shrink-0 accent-carbon"
              checked={value === b.id}
              disabled={!b.eligible}
              onChange={() => onChange(b.id)}
            />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono text-[0.8125rem] font-semibold text-ink">
                  {b.reference}
                </span>
                {PAYMENT_STAGE[b.paymentStage] && (
                  <StatusBadge tone={PAYMENT_STAGE[b.paymentStage].tone}>
                    {PAYMENT_STAGE[b.paymentStage].label}
                  </StatusBadge>
                )}
                {b.exactAmount && <StatusBadge tone="positive">Exact amount</StatusBadge>}
              </span>
              <span className="mt-0.5 block text-sm break-words text-ink-soft">
                {b.customer.name}
              </span>
              {balance ? (
                <span className="block text-xs text-muted tabular-nums">
                  Owes {formatPKR(b.payable.total)} · deposit {formatPKR(b.payable.deposit)} ·
                  charges {formatPKR(b.payable.charges)}
                </span>
              ) : (
                <span className="block text-xs text-muted tabular-nums">
                  Due {formatPKR(b.expectedAmount)} · at least {formatPKR(b.minimumAdvance)} · held
                  until {formatDateTime(b.holdExpiresAt)}
                </span>
              )}
              {!b.eligible && (
                <span className="mt-1 block text-xs text-danger-ink">
                  {String(b.problems[0]).replaceAll('_', ' ')}
                </span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-xs text-muted">
        {balance
          ? `${formatPKR(amount)} is applied to the deposit still due and the charges owed — only when that split is unambiguous.`
          : `${formatPKR(amount)} will be posted as a refundable security deposit (never revenue).`}
      </p>
    </div>
  );
}

export default function PaymentDecisions({ detail, onChanged }) {
  const toast = useToast();
  const [open, setOpen] = useState(null);
  const [bookingId, setBookingId] = useState(null);
  const [message, setMessage] = useState('');
  const [refund, setRefund] = useState({
    method: 'nayapay',
    reference: '',
    refundedAt: '',
    note: '',
  });
  const [period, setPeriod] = useState({ same: true, start: '', end: '' });
  const [kind, setKind] = useState('duplicate');
  const [proof, setProof] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);

  const c = detail.case;
  const a = detail.actions;
  const id = c.id;
  const close = () => setOpen(null);
  const run = (call, success) => async (reason) => {
    const res = await call(reason);
    onChanged(res.case);
    toast.show({ tone: 'success', title: res.result?.replayed ? 'Already recorded' : success });
  };
  const any = Object.values(a).some(Boolean);

  return (
    <Card aria-labelledby="decisions" className="p-4 sm:p-5">
      <CardHeader
        id="decisions"
        title="Your decision"
        description="Confirmation always uses the verified NayaPay money, never a receipt alone."
      />
      {!any && (
        <p className="mt-3 text-sm text-ink-soft">
          Nothing to decide: this payment is{' '}
          {c.status === 'matched' ? 'verified' : c.status.replaceAll('_', ' ')}.
        </p>
      )}
      {!c.authenticated && (
        <Notice tone="danger" icon={ShieldAlert} className="mt-3">
          The NayaPay email was not authenticated. It cannot confirm a booking.
        </Notice>
      )}
      <div className="mt-3 grid gap-2">
        {a.confirm && (
          <Button
            icon={CheckCircle2}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => {
              setBookingId(
                detail.booking && detail.eligibility.length === 0 ? detail.booking.id : null,
              );
              setOpen('confirm');
            }}
          >
            Confirm booking with this payment
          </Button>
        )}
        {a.applyToBalance && (
          <Button
            variant="secondary"
            icon={Wallet}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => {
              setBookingId(null);
              setOpen('balance');
            }}
          >
            Apply to a rental’s balance
          </Button>
        )}
        {a.replace && (
          <Button
            variant="secondary"
            icon={CalendarPlus}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => setOpen('replace')}
          >
            Create a replacement booking
          </Button>
        )}
        {a.requestCorrection && (
          <Button
            variant="secondary"
            icon={MessageSquareWarning}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => setOpen('correction')}
          >
            Ask the customer for a corrected receipt
          </Button>
        )}
        {a.markRefundDue && (
          <Button
            variant="secondary"
            icon={Undo2}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => setOpen('refundDue')}
          >
            Mark as refund due
          </Button>
        )}
        {a.recordRefund && (
          <Button
            icon={Undo2}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => {
              setRefund({
                method: 'nayapay',
                reference: '',
                refundedAt: toLocalInput(new Date()),
                note: '',
              });
              setOpen('refund');
            }}
          >
            Record the refund you sent
          </Button>
        )}
        {a.setAside && (
          <Button
            variant="ghost"
            icon={ArchiveX}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => setOpen('setAside')}
          >
            Set aside (duplicate or not a rental payment)
          </Button>
        )}
        {a.reopen && (
          <Button
            variant="ghost"
            icon={RotateCcw}
            className="w-full min-w-0 justify-start py-2 text-left whitespace-normal!"
            onClick={() => setOpen('reopen')}
          >
            Reopen for review
          </Button>
        )}
      </div>

      {a.attachRefundEvidence && (
        <form
          className="mt-4 space-y-2 border-t border-line pt-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!proof) return;
            setUploading(true);
            setUploadError(null);
            try {
              const res = await paymentsApi.attachRefundEvidence(id, proof);
              onChanged(res.case);
              setProof(null);
              toast.show({ tone: 'success', title: 'Refund proof saved' });
            } catch (error) {
              setUploadError(error.message);
            } finally {
              setUploading(false);
            }
          }}
        >
          <label className="block text-sm font-medium text-ink" htmlFor="refund-proof">
            Refund proof (optional screenshot or PDF)
          </label>
          <input
            id="refund-proof"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="block w-full text-sm text-ink-soft file:mr-3 file:min-h-9 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:text-ink"
            onChange={(event) => setProof(event.target.files?.[0] ?? null)}
          />
          {uploadError && <FormMessage>{uploadError}</FormMessage>}
          <Button
            type="submit"
            variant="secondary"
            icon={FileUp}
            disabled={!proof}
            loading={uploading}
            loadingLabel="Uploading…"
          >
            Save proof
          </Button>
        </form>
      )}

      <ActionDialog
        open={open === 'confirm'}
        onClose={close}
        title="Confirm a booking with this payment"
        effect={`Checks the booking's hold, its equipment and the required advance again, then confirms it and posts ${formatPKR(c.amount)} as its refundable deposit, all at once.`}
        submitLabel="Confirm booking"
        canSubmit={Boolean(bookingId)}
        onSubmit={run(
          (reason) => paymentsApi.confirm(id, { reservationId: bookingId, reason }),
          'Booking confirmed',
        )}
      >
        {open === 'confirm' && (
          <BookingPicker caseId={id} amount={c.amount} value={bookingId} onChange={setBookingId} />
        )}
      </ActionDialog>

      <ActionDialog
        open={open === 'balance'}
        onClose={close}
        title="Apply this payment to a rental's balance"
        effect={`Posts ${formatPKR(c.amount)} to the remaining deposit and/or the rental, extension or other charges owed, in one step — the same postings an automatic match makes. Nothing else needs entering in Finance.`}
        submitLabel="Apply payment"
        canSubmit={Boolean(bookingId)}
        onSubmit={run(
          (reason) => paymentsApi.applyToBalance(id, { reservationId: bookingId, reason }),
          'Payment applied',
        )}
      >
        {open === 'balance' && (
          <BookingPicker
            caseId={id}
            amount={c.amount}
            value={bookingId}
            onChange={setBookingId}
            purpose="balance"
          />
        )}
      </ActionDialog>

      <ActionDialog
        open={open === 'replace'}
        onClose={close}
        title="Create a replacement booking"
        effect={`${detail.booking?.reference ?? 'The booking'} stays ${detail.booking?.status ?? 'closed'}. A new booking for the same equipment is created only if it is free, takes over this payment and is confirmed.`}
        submitLabel="Create and confirm"
        canSubmit={
          period.same || Boolean(localInputToIso(period.start) && localInputToIso(period.end))
        }
        onSubmit={run(
          (reason) =>
            paymentsApi.replacement(id, {
              reason,
              ...(!period.same && {
                startAt: localInputToIso(period.start),
                endAt: localInputToIso(period.end),
              }),
            }),
          'Replacement booking confirmed',
        )}
      >
        <label className="flex min-h-10 items-center gap-3 text-sm text-ink">
          <input
            type="checkbox"
            className="size-4 accent-carbon"
            checked={period.same}
            onChange={(event) => setPeriod((p) => ({ ...p, same: event.target.checked }))}
          />
          Keep the original period
          {detail.booking && (
            <span className="text-muted tabular-nums">
              ({formatDateTime(detail.booking.startAt)} → {formatDateTime(detail.booking.endAt)})
            </span>
          )}
        </label>
        {!period.same && (
          <div className="grid gap-3 sm:grid-cols-2">
            <DateTimeField
              label="New pickup"
              value={period.start}
              onChange={(e) => setPeriod((p) => ({ ...p, start: e.target.value }))}
              required
            />
            <DateTimeField
              label="New return"
              value={period.end}
              onChange={(e) => setPeriod((p) => ({ ...p, end: e.target.value }))}
              required
            />
          </div>
        )}
      </ActionDialog>

      <ActionDialog
        open={open === 'correction'}
        onClose={close}
        title="Ask for a corrected receipt"
        effect="The customer is notified and can upload a clearer receipt while the hold lasts. A new receipt is evidence only; you still decide here."
        submitLabel="Send request"
        canSubmit={message.trim().length >= 10}
        onSubmit={run(
          (reason) => paymentsApi.requestCorrection(id, { message: message.trim(), reason }),
          'Request sent to the customer',
        )}
      >
        <TextAreaField
          label="Message to the customer"
          rows={3}
          maxLength={500}
          required
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          hint="For example: upload the receipt that shows the sender's full name."
        />
      </ActionDialog>

      <ActionDialog
        open={open === 'refundDue'}
        onClose={close}
        tone="danger"
        title="Mark this payment as refund due"
        effect={`${formatPKR(c.amount)} is tracked as owed back to the sender. Nothing is sent automatically: record the refund once you have made it.`}
        submitLabel="Mark refund due"
        onSubmit={run(
          (reason) => paymentsApi.markRefundDue(id, { reason }),
          'Marked as refund due',
        )}
      />

      <ActionDialog
        open={open === 'refund'}
        onClose={close}
        title="Record the refund you sent"
        effect={`Only record a refund you have actually sent. The full ${formatPKR(c.refund?.amount ?? c.amount)} must be returned; its reference can be used once.`}
        submitLabel="Record refund"
        canSubmit={
          refund.reference.trim().length >= 4 && Boolean(localInputToIso(refund.refundedAt))
        }
        onSubmit={run(
          (reason) =>
            paymentsApi.recordRefund(id, {
              amount: c.refund?.amount ?? c.amount,
              method: refund.method,
              reference: refund.reference.trim(),
              refundedAt: localInputToIso(refund.refundedAt),
              note: refund.note.trim(),
              reason,
            }),
          'Refund recorded',
        )}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Sent by"
            options={REFUND_METHODS}
            value={refund.method}
            onChange={(e) => setRefund((r) => ({ ...r, method: e.target.value }))}
          />
          <TextField
            label="Refund transaction reference"
            required
            maxLength={80}
            value={refund.reference}
            onChange={(e) => setRefund((r) => ({ ...r, reference: e.target.value }))}
          />
          <DateTimeField
            label="Sent at"
            required
            value={refund.refundedAt}
            onChange={(e) => setRefund((r) => ({ ...r, refundedAt: e.target.value }))}
          />
          <TextField
            label="Note (optional)"
            maxLength={500}
            value={refund.note}
            onChange={(e) => setRefund((r) => ({ ...r, note: e.target.value }))}
          />
        </div>
      </ActionDialog>

      <ActionDialog
        open={open === 'setAside'}
        onClose={close}
        title="Set this payment aside"
        effect="It leaves the review queue but is never deleted; you can reopen it later."
        submitLabel="Set aside"
        onSubmit={run((reason) => paymentsApi.setAside(id, { kind, reason }), 'Payment set aside')}
      >
        <SelectField
          label="Why"
          options={SET_ASIDE_KINDS}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        />
      </ActionDialog>

      <ActionDialog
        open={open === 'reopen'}
        onClose={close}
        title="Reopen for review"
        effect="The payment returns to the review queue. Its history is kept."
        submitLabel="Reopen"
        onSubmit={run((reason) => paymentsApi.reopen(id, { reason }), 'Reopened')}
      />
    </Card>
  );
}
