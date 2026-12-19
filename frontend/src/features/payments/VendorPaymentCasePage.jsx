import { useParams } from '@tanstack/react-router';
import { ArrowLeft, Clock, ShieldAlert, ShieldCheck } from 'lucide-react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatPKR, RESERVATION_STATUS_LABELS } from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import PrivateFileThumb from '../../components/ui/PrivateFileThumb.jsx';
import PaymentDecisions from './PaymentDecisions.jsx';
import { CASE_STATUS, CATEGORY_LABELS, PAYMENT_STAGE, VERDICT } from './paymentLabels.js';
import { paymentsApi } from './payments.api.js';

/** One labelled fact; values that are absent say so in words. */
function Fact({ label, children, mono = false }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd
        className={`mt-0.5 text-sm break-words text-ink ${mono ? 'font-mono text-[0.8125rem]' : ''}`}
      >
        {children ?? <span className="text-muted">Not shown</span>}
      </dd>
    </div>
  );
}

const authWord = (value) => (value ? String(value).split(':')[0] : 'none');

/** Money that actually arrived, as NayaPay reported it: the authoritative record. */
function MoneyReceived({ payment, reasons }) {
  const auth = payment.authentication;
  return (
    <Card aria-labelledby="money" className="p-4 sm:p-5">
      <CardHeader
        id="money"
        title="Money received"
        description="From NayaPay's own email: the authoritative record of this payment."
        badge={
          <StatusBadge tone={auth.verified ? 'positive' : 'negative'}>
            {auth.verified ? 'Authenticated' : 'Not authenticated'}
          </StatusBadge>
        }
      />
      <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
        <Fact label="Amount received">
          <span className="text-lg font-semibold tabular-nums">{formatPKR(payment.amount)}</span>
        </Fact>
        <Fact label="Service fee">
          {payment.serviceFee ? formatPKR(payment.serviceFee) : 'None'}
        </Fact>
        <Fact label="Transaction time (PKT)">
          {payment.transactionAt ? formatDateTime(payment.transactionAt) : null}
        </Fact>
        <Fact label="Paid by">{payment.sender.name}</Fact>
        <Fact label="From bank or wallet">{payment.sender.institution}</Fact>
        <Fact label="Sender account">{payment.sender.account}</Fact>
        <Fact label="Paid to">{payment.destination.name}</Fact>
        <Fact label="Channel">{payment.channel}</Fact>
        <Fact label="NayaPay transaction ID" mono>
          {payment.providerTxnId}
        </Fact>
        <Fact label="Email received (PKT)">{formatDateTime(payment.receivedAt)}</Fact>
        <Fact label="Email checks">
          <span className="tabular-nums">
            DKIM {authWord(auth.dkim)} · SPF {authWord(auth.spf)} · DMARC {authWord(auth.dmarc)}
          </span>
        </Fact>
        <Fact label="Sender address">{auth.from || null}</Fact>
      </dl>
      {payment.email?.problems?.length > 0 && (
        <p className="mt-3 text-xs text-warning-ink">
          Reading problems: {payment.email.problems.join(', ').replaceAll('_', ' ')}
        </p>
      )}
      {reasons.length > 0 && (
        <div className="mt-4 border-t border-line pt-3">
          <h3 className="text-sm font-semibold text-ink">Why it needs a person</h3>
          <ul className="mt-1.5 space-y-1 text-sm text-ink-soft">
            {reasons.map((r) => (
              <li key={r.code} className="flex gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 size-1.5 shrink-0 rounded-full bg-warning"
                />
                <span className="min-w-0 break-words">{r.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function BookingExpected({ booking, expected, eligibility, replacement }) {
  if (!booking) {
    return (
      <Card aria-labelledby="booking" className="p-4 sm:p-5">
        <CardHeader id="booking" title="Booking" />
        <p className="mt-2 text-sm text-ink-soft">
          No booking expects this amount. Find the booking it is for when confirming, or refund it.
        </p>
      </Card>
    );
  }
  const stage = PAYMENT_STAGE[booking.paymentStage];
  return (
    <Card aria-labelledby="booking" className="p-4 sm:p-5">
      <CardHeader
        id="booking"
        title="Booking it was checked against"
        badge={
          <StatusBadge tone={booking.status === 'confirmed' ? 'positive' : 'neutral'}>
            {RESERVATION_STATUS_LABELS[booking.status] ?? booking.status}
          </StatusBadge>
        }
      />
      <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
        <Fact label="Reference">
          <Link
            to={`/vendor/reservations/${booking.id}`}
            className="font-mono font-semibold underline-offset-4 hover:underline"
          >
            {booking.reference}
          </Link>
        </Fact>
        <Fact label="Customer">{booking.customer.name}</Fact>
        <Fact label="Payment stage">
          {stage?.label ??
            (booking.status === 'pending_confirmation' ? '' : 'Not confirmed by payment')}
        </Fact>
        {expected && (
          <>
            <Fact label="Amount due (unique)">
              <span className="tabular-nums">{formatPKR(expected.amount)}</span>
            </Fact>
            <Fact label="Minimum advance">
              <span className="tabular-nums">{formatPKR(expected.minimumAdvance)}</span>
            </Fact>
            <Fact label="Deposit required / collected">
              <span className="tabular-nums">
                {formatPKR(expected.depositRequired)} / {formatPKR(expected.depositCollected)}
              </span>
            </Fact>
            <Fact label="Payment window (PKT)">
              <span className="tabular-nums">
                {formatDateTime(expected.windowOpenedAt)} →{' '}
                {formatDateTime(expected.graceUntil ?? expected.expiresAt)}
              </span>
              {expected.graceUntil && (
                <span className="block text-xs text-muted">Includes the one-time grace</span>
              )}
            </Fact>
            <Fact label="Pay to">{expected.payee.name}</Fact>
            {booking.holdExpiresAt && (
              <Fact label="Hold ends (PKT)">{formatDateTime(booking.holdExpiresAt)}</Fact>
            )}
          </>
        )}
      </dl>
      {replacement && (
        <Notice tone="info" className="mt-3">
          Replacement booking:{' '}
          <Link
            to={`/vendor/reservations/${replacement.id}`}
            className="font-mono font-semibold underline"
          >
            {replacement.reference}
          </Link>
        </Notice>
      )}
      {eligibility.length > 0 && !['matched'].includes(booking.status) && (
        <Notice
          tone="warning"
          className="mt-3"
          title="This booking cannot take the payment as it is"
        >
          <ul className="mt-1 list-disc pl-5">
            {eligibility.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}
      {expected?.correctionRequests?.length > 0 && (
        <p className="mt-3 text-xs text-muted">
          Corrections requested:{' '}
          {expected.correctionRequests.map((c) => formatDateTime(c.at)).join(', ')}
        </p>
      )}
    </Card>
  );
}

const show = (value) => {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return formatPKR(value);
  if (/^\d{4}-\d{2}-\d{2}T/.test(String(value))) return formatDateTime(value);
  return String(value);
};
const Missing = () => <span className="text-muted">Not shown</span>;

const COMPARE_COLUMNS = [
  {
    key: 'label',
    header: 'Detail',
    render: (r) => <span className="font-medium text-ink">{r.label}</span>,
  },
  {
    key: 'email',
    header: 'NayaPay email (verified)',
    render: (r) => <span className="break-words tabular-nums">{show(r.email) ?? <Missing />}</span>,
  },
  {
    key: 'required',
    header: 'Booking expects',
    render: (r) =>
      r.required && typeof r.required === 'object' ? (
        <span className="text-xs tabular-nums">
          {formatDateTime(r.required.from)} → {formatDateTime(r.required.until)}
        </span>
      ) : (
        <span className="break-words tabular-nums">{show(r.required) ?? '—'}</span>
      ),
  },
  {
    key: 'receipt',
    header: 'Receipt (Gemini reading)',
    render: (r) => (
      <span className="break-words">
        {show(r.receipt) ?? <Missing />}
        {r.receiptPrinted && String(r.receiptPrinted) !== String(r.receipt) && (
          <span className="block text-xs text-muted">Printed: {r.receiptPrinted}</span>
        )}
      </span>
    ),
  },
  {
    key: 'correction',
    header: 'Customer says (unverified)',
    render: (r) => <span className="break-words text-ink-soft">{r.correction ?? '—'}</span>,
  },
  {
    key: 'verdict',
    header: 'Result',
    render: (r) => (
      <StatusBadge tone={VERDICT[r.verdict].tone}>{VERDICT[r.verdict].label}</StatusBadge>
    ),
  },
];

function ReceiptEvidence({ caseId, receipt, index }) {
  const url = paymentsApi.receiptFileUrl(caseId, receipt.id);
  const isPdf = receipt.contentType === 'application/pdf';
  const x = receipt.extraction;
  return (
    <section
      aria-labelledby={`receipt-${receipt.id}`}
      className="border-t border-line pt-4 first:border-t-0 first:pt-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={`receipt-${receipt.id}`} className="text-sm font-semibold text-ink">
          Receipt {index + 1}
          <span className="ml-2 font-normal text-muted">
            uploaded {formatDateTime(receipt.submittedAt)}
          </span>
        </h3>
        <StatusBadge tone={x?.status === 'completed' ? 'info' : 'neutral'}>
          {x ? `Reading ${x.status}` : 'Not read yet'}
        </StatusBadge>
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-[11rem_minmax(0,1fr)]">
        <div className="w-36 overflow-hidden rounded-lg border border-line sm:w-44 lg:w-full">
          <PrivateFileThumb
            url={url}
            contentType={receipt.contentType}
            alt={`Receipt ${index + 1} as uploaded`}
            label={isPdf ? `Download receipt ${index + 1} (PDF)` : `Open receipt ${index + 1}`}
            fit="contain"
            className="aspect-[3/4] w-full"
          />
        </div>
        <div className="min-w-0 space-y-3">
          {x?.documentKind && x.documentKind !== 'payment_receipt' && (
            <Notice tone="warning">
              Gemini read this as: {x.documentKind.replaceAll('_', ' ')}
            </Notice>
          )}
          {x?.error && <p className="text-sm text-ink-soft">{x.error}</p>}
          {receipt.problems.length > 0 && (
            <ul className="space-y-0.5 text-sm text-danger-ink">
              {receipt.problems.map((p) => (
                <li key={p.code}>{p.label}</li>
              ))}
            </ul>
          )}
          <div className="-mx-4 sm:-mx-5 lg:mx-0">
            <DataTable
              caption={`Receipt ${index + 1} compared with the NayaPay email`}
              columns={COMPARE_COLUMNS}
              rows={receipt.comparison.map((row) => ({ ...row, id: row.field }))}
              minWidth="48rem"
              stackBelow="lg"
              variant="card"
            />
          </div>
          {receipt.corrections && (
            <p className="text-xs text-muted">
              The customer corrected details on {formatDateTime(receipt.corrections.at)}.
              Corrections are their own statement: they never change a result or confirm a booking.
            </p>
          )}
          {(receipt.duplicateKeys.senderTxnId || receipt.duplicateKeys.providerTxnId) && (
            <p className="text-xs text-muted">
              Sender transaction ID on receipt:{' '}
              <span className="font-mono">{receipt.duplicateKeys.senderTxnId ?? '—'}</span> (checked
              against every other receipt for reuse)
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function History({ detail }) {
  const rows = [
    ...detail.history.map((h) => ({ ...h, source: 'Payment' })),
    ...detail.bookingHistory.map((h) => ({ ...h, source: 'Booking payment' })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));
  return (
    <Card aria-labelledby="history" className="p-4 sm:p-5">
      <CardHeader
        id="history"
        title="Audit history"
        description="Every change, who made it and why. Nothing is deleted."
      />
      <ol className="mt-3 divide-y divide-line">
        {rows.map((h, i) => (
          <li
            key={`${h.source}-${i}`}
            className="grid gap-1 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]"
          >
            <span className="text-xs text-muted tabular-nums">{formatDateTime(h.at)}</span>
            <span className="min-w-0 text-sm text-ink">
              <span className="font-medium">{h.source}</span>:{' '}
              {h.event
                ? h.event.replaceAll('_', ' ')
                : `${(h.from ?? 'new').replaceAll('_', ' ')} → ${h.to.replaceAll('_', ' ')}`}
              <span className="text-muted"> · {h.actorType}</span>
              {h.reason && (
                <span className="block text-[0.8125rem] break-words text-ink-soft">{h.reason}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {detail.ledger.length > 0 && (
        <p className="mt-3 border-t border-line pt-3 text-sm text-ink-soft">
          Ledger:{' '}
          {detail.ledger
            .map((e) => `${e.type.replaceAll('_', ' ')} ${formatPKR(e.amount)}`)
            .join(', ')}{' '}
          (refundable deposit, not revenue)
        </p>
      )}
    </Card>
  );
}

function RefundSummary({ refund }) {
  if (!refund) return null;
  return (
    <Card aria-labelledby="refund" className="p-4 sm:p-5">
      <CardHeader id="refund" title="Refund" />
      <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <Fact label="Amount owed back">{formatPKR(refund.amount)}</Fact>
        <Fact label="Marked due">{formatDateTime(refund.dueAt)}</Fact>
        <Fact label="Sent">
          {refund.refundedAt ? formatDateTime(refund.refundedAt) : 'Not yet'}
        </Fact>
        <Fact label="Refund reference" mono>
          {refund.reference}
        </Fact>
        <Fact label="Method">{refund.method?.replaceAll('_', ' ')}</Fact>
        <Fact label="Proof">{refund.hasEvidence ? 'Attached' : 'None'}</Fact>
      </dl>
    </Card>
  );
}

/** `/vendor/payments/:caseId`: everything needed to decide one payment. */
export default function VendorPaymentCasePage() {
  const { caseId } = useParams({ strict: false });
  const detail = useResource((signal) => paymentsApi.get(caseId, { signal }), ['payment', caseId]);

  if (detail.status === 'error') {
    return (
      <div className="pt-6">
        <LoadError error={detail.error} onRetry={detail.reload} what="this payment" />
      </div>
    );
  }
  if (!detail.data) return <LoadingState label="Loading payment" />;
  const d = detail.data;
  const c = d.case;
  return (
    <div className="space-y-4 pt-5 pb-10 sm:pt-6">
      <Link
        to="/vendor/payments"
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Payments
      </Link>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-[1.5rem] leading-8 font-semibold tracking-[-0.02em] text-ink tabular-nums sm:text-[1.75rem]">
          {formatPKR(c.amount)}
          <span className="font-normal text-ink-soft">
            {' '}
            from {c.sender.name ?? 'an unknown sender'}
          </span>
        </h1>
        <StatusBadge tone={CASE_STATUS[c.status]?.tone}>{CASE_STATUS[c.status]?.label}</StatusBadge>
        {CATEGORY_LABELS[c.category] !== CASE_STATUS[c.status]?.label && (
          <StatusBadge tone="neutral">{CATEGORY_LABELS[c.category]}</StatusBadge>
        )}
        {c.authenticated ? (
          <ShieldCheck aria-label="Authenticated NayaPay email" className="size-5 text-success" />
        ) : (
          <ShieldAlert aria-label="Not authenticated" className="size-5 text-danger" />
        )}
      </header>
      {c.holdWarning && (
        <Notice
          tone="danger"
          icon={Clock}
          title={`The booking hold ends at ${formatTime(c.holdWarning.endsAt)} PKT (${c.holdWarning.minutesLeft} min left)`}
        >
          Decide before then. Holds are not extended automatically; once it ends, only a refund or a
          replacement booking (if the equipment is still free) remains.
        </Notice>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <MoneyReceived payment={d.payment} reasons={c.reasons} />
          {/* On phones the decision comes right after the money it is about. */}
          <div className="lg:hidden">
            <PaymentDecisions detail={d} onChanged={detail.setData} />
          </div>
          <BookingExpected
            booking={d.booking}
            expected={d.expected}
            eligibility={d.eligibility}
            replacement={d.replacement}
          />
          <Card aria-labelledby="evidence" className="p-4 sm:p-5">
            <CardHeader
              id="evidence"
              title="Customer evidence"
              description="Receipts and Gemini's reading support the email; they never confirm a booking by themselves."
            />
            <div className="mt-4 space-y-5">
              {d.receipts.length === 0 ? (
                <p className="text-sm text-ink-soft">The customer has not uploaded a receipt.</p>
              ) : (
                d.receipts.map((r, i) => (
                  <ReceiptEvidence key={r.id} caseId={c.id} receipt={r} index={i} />
                ))
              )}
            </div>
          </Card>
          <RefundSummary refund={c.refund} />
          <History detail={d} />
        </div>
        <aside className="hidden lg:sticky lg:top-20 lg:block">
          <PaymentDecisions detail={d} onChanged={detail.setData} />
        </aside>
      </div>
    </div>
  );
}
