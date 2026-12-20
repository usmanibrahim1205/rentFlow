import { CircleAlert, CircleCheck, LoaderCircle, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Button from '../../components/ui/Button.jsx';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { customerOperationsApi } from '../operations/operations.api.js';

const KIND_LABELS = {
  deposit: 'Refundable deposit',
  rental: 'Rental',
  extension: 'Extension',
  late_fee: 'Late fee',
  damage: 'Damage (approved by the shop)',
  missing_accessory: 'Missing accessories',
  loss: 'Lost equipment',
  adjustment: 'Adjustment',
  balance: 'Balance',
};

/**
 * Phase 2: pay what is still owed — the remaining deposit, the rental, an extension or a
 * balance after the rental — by NayaPay, verified the same way as the booking advance
 * (the shop's NayaPay email plus your receipt). Nothing is approved from the receipt alone.
 */
export default function OnlinePayment({ reservation: r, onPaid }) {
  const resource = useResource(
    (signal) => customerOperationsApi.payments(r.reference, { signal }),
    `online-payment:${r.reference}:${r.status}:${r.endAt}:${r.updatedAt ?? ''}`,
  );
  const view = resource.data;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const input = useRef(null);
  const state = view?.intent?.state;
  const { reload } = resource;

  // While the payment is being verified, refresh every few seconds.
  useEffect(() => {
    if (state !== 'verifying') return undefined;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [state, reload]);
  const confirmed = state === 'confirmed';
  useEffect(() => {
    if (confirmed) onPaid?.();
  }, [confirmed, onPaid]);

  if (!view || !view.available) return null;
  const owed = view.payable.total;
  const intent = view.intent;
  const open = intent && ['awaiting_payment', 'verifying'].includes(intent.state);
  if (owed === 0 && !open && !confirmed) return null;

  async function act(call) {
    setBusy(true);
    setProblem('');
    try {
      const next = await call();
      resource.setData(next);
    } catch (error) {
      setProblem(error?.message ?? 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function upload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await act(() => customerOperationsApi.uploadPaymentReceipt(r.reference, file));
  }

  return (
    <section aria-labelledby="pay-online-heading" className="rf-panel">
      <h2 id="pay-online-heading" className="type-section">
        Pay online
      </h2>
      {!open && owed > 0 && (
        <>
          <ul className="mt-3 divide-y divide-line text-sm">
            {view.payable.deposit > 0 && (
              <li className="flex justify-between py-1.5">
                <span>{KIND_LABELS.deposit}</span>
                <span className="tabular-nums">{formatPKR(view.payable.deposit)}</span>
              </li>
            )}
            {view.payable.chargeComponents.map((c) => (
              <li key={c.kind} className="flex justify-between py-1.5">
                <span>{KIND_LABELS[c.kind] ?? c.kind}</span>
                <span className="tabular-nums">{formatPKR(c.amount)}</span>
              </li>
            ))}
            <li className="flex justify-between py-1.5 font-medium">
              <span>Still to pay</span>
              <span className="tabular-nums">{formatPKR(owed)}</span>
            </li>
          </ul>
          {view.payable.coveredByDeposit > 0 && (
            <p className="mt-2 rounded-md bg-sunken/60 px-3 py-2 text-xs text-ink-soft">
              {view.payable.coveredByDeposit === owed
                ? `Nothing more to send: ${formatPKR(owed)} will be taken from your refundable deposit when the rental is settled.`
                : `${formatPKR(view.payable.coveredByDeposit)} of this can be taken from your refundable deposit when the rental is settled.`}
            </p>
          )}
          <p className="mt-2 text-xs text-muted">
            Pay by NayaPay and upload the receipt — it is credited once the shop’s payment record
            matches it. You can also pay at the shop.
          </p>
          <Button
            className="mt-3"
            variant={view.payable.coveredByDeposit === owed ? 'secondary' : 'primary'}
            disabled={busy}
            onClick={() => act(() => customerOperationsApi.startPayment(r.reference))}
          >
            {busy ? 'Preparing…' : `Pay ${formatPKR(owed)} online`}
          </Button>
        </>
      )}
      {open && (
        <div className="mt-3 space-y-3 text-sm">
          <div className="rounded-lg bg-sunken/60 p-3">
            <p>
              Send exactly <strong className="tabular-nums">{formatPKR(intent.amount)}</strong> to{' '}
              <strong>{intent.payee?.title}</strong> ({intent.payee?.account}) by{' '}
              {formatTime(intent.deadline)}.
            </p>
            {intent.identificationShortfall > 0 && (
              <p className="mt-1 text-xs text-ink-soft">
                This is Rs {intent.identificationShortfall} less than the{' '}
                {formatPKR(intent.owedCovered)} owed, so your payment can be told apart from others.{' '}
                {intent.shortfallFrom === 'deposit'
                  ? 'The difference stays on your deposit and can be paid at pickup.'
                  : 'The difference is covered by your refundable deposit when the rental is settled.'}{' '}
                Nothing extra is charged.
              </p>
            )}
            {intent.purpose === 'extension' && (
              <p className="mt-1 text-xs text-ink-soft">
                Your extension is held for you and approved as soon as this payment is verified.
              </p>
            )}
          </div>
          {intent.state === 'verifying' ? (
            <p className="flex items-center gap-2 text-ink-soft" role="status">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              Receipt received — verifying the payment. This page updates by itself.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <input
                ref={input}
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                className="sr-only"
                onChange={upload}
                aria-label="Upload payment receipt"
              />
              <Button disabled={busy} onClick={() => input.current?.click()}>
                <Upload aria-hidden="true" className="size-4" />
                {busy ? 'Uploading…' : 'Upload receipt'}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => act(() => customerOperationsApi.cancelPayment(r.reference))}
              >
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}
      {confirmed && !open && (
        <p className="mt-3 flex items-center gap-2 text-sm text-success-ink" role="status">
          <CircleCheck aria-hidden="true" className="size-4" />
          Payment of {formatPKR(intent.amount)} verified{' '}
          {intent.confirmedAt ? `on ${formatDateTime(intent.confirmedAt)}` : ''}.
        </p>
      )}
      {intent?.state === 'needs_review' && (
        <p className="mt-3 flex items-start gap-2 text-sm text-warning-ink" role="status">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          The shop is checking your payment by hand. You don’t need to pay again.
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-3 text-sm text-danger-ink">
          {problem}
        </p>
      )}
    </section>
  );
}
