import { QrCode, RefreshCw } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useId, useState } from 'react';
import Button from '../../components/ui/Button.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { customerOperationsApi } from '../operations/operations.api.js';
import { OperationError } from '../operations/shared.jsx';

const remaining = (expiresAt, now) => Math.max(0, new Date(expiresAt).getTime() - now);
const mmss = (ms) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Batch B pickup / return pass. The customer shows a short-lived QR code (or
 * reads out the manual code) at the counter; staff scan it, check the details
 * and confirm the handover. The secret exists only in this component's memory:
 * it is never stored, and generating a new one invalidates the previous one.
 * The QR holds only an opaque token — no name, phone or rental details.
 */
export default function HandoverPass({ reservation, embedded = false }) {
  const reference = reservation.reference;
  const status = useResource(
    (signal) => customerOperationsApi.handoverStatus(reference, { signal }),
    ['handover-status', reference, reservation.status],
  );
  const [credential, setCredential] = useState(null);
  const [qr, setQr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  // Unique per instance: the pass can also appear inside a Flo chat card.
  const headingId = useId();

  useEffect(() => {
    if (!credential) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [credential]);

  const purpose = status.data?.purpose;
  if (status.status === 'error') {
    return <LoadError error={status.error} onRetry={status.reload} what="the handover code" />;
  }
  if (!purpose) return null;

  const left = credential ? remaining(credential.expiresAt, now) : 0;
  const live = credential && left > 0;
  const label = purpose === 'pickup' ? 'Pickup code' : 'Return code';

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const result = await customerOperationsApi.issueHandover(reference);
      // The QR holds only the opaque token. Rendered locally — nothing is sent elsewhere.
      const svg = await QRCode.toString(result.credential.token, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 1,
      }).catch(() => null);
      setNow(Date.now());
      setQr(svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null);
      setCredential(result.credential);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id={embedded ? undefined : 'handover'}
      aria-labelledby={headingId}
      className="rf-panel scroll-mt-24"
    >
      <h2 id={headingId} className="type-section">
        {label}
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        {purpose === 'pickup'
          ? 'Show this at the counter when you collect the equipment. Staff check the rental before handing it over.'
          : 'Show this when you bring the equipment back. Staff confirm what is returned.'}{' '}
        Each code works once and expires after a few minutes. Never share it with anyone else.
      </p>

      {live ? (
        <div className="mt-4 flex flex-wrap items-start gap-6 rounded-2xl border border-line bg-surface p-4">
          {qr ? (
            <img
              src={qr}
              alt={`${label} QR code for ${reference}`}
              className="size-48 bg-white p-1"
              data-testid="handover-qr"
            />
          ) : (
            <div className="grid size-48 place-items-center bg-sunken text-xs text-muted">
              QR unavailable — use the code
            </div>
          )}
          <div className="min-w-0 space-y-3 text-sm">
            <div>
              <p className="type-caption text-muted">Manual code</p>
              <p
                className="font-mono text-2xl font-semibold tracking-[0.2em]"
                data-testid="handover-code"
              >
                {credential.code}
              </p>
              <p className="text-xs text-muted">Reference {reference}</p>
            </div>
            <p role="timer" aria-live="off" className="tabular-nums text-ink-soft">
              Expires in <strong className="font-medium text-ink">{mmss(left)}</strong> (
              {formatDateTime(credential.expiresAt)})
            </p>
            <Button
              size="sm"
              variant="secondary"
              icon={RefreshCw}
              loading={busy}
              loadingLabel="Generating…"
              onClick={generate}
            >
              New code
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-2">
          {credential && (
            <p role="status" className="text-sm text-ink-soft">
              That code has expired. Generate a new one when you are at the counter.
            </p>
          )}
          {!credential && status.data?.active && (
            <p className="text-sm text-ink-soft">
              A code issued earlier is valid until {formatDateTime(status.data.active.expiresAt)}.
              Showing a new one replaces it.
            </p>
          )}
          <Button icon={QrCode} loading={busy} loadingLabel="Generating…" onClick={generate}>
            Show {label.toLowerCase()}
          </Button>
        </div>
      )}
      <div className="mt-3">
        <OperationError error={error} />
      </div>
    </section>
  );
}
