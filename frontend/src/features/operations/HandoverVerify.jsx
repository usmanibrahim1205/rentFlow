import { Camera, CameraOff, CircleCheck, Keyboard, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { formatDateTime } from '../../lib/time.js';
import { operationsApi } from './operations.api.js';
import { OperationError, Panel } from './shared.jsx';

const TOKEN = /^RFH1\.[0-9a-f]{24}\.[A-Za-z0-9_-]{43}$/;

/**
 * Reads QR codes from the device camera. Uses the browser's BarcodeDetector
 * where it exists and falls back to jsQR (loaded only when needed). Stops the
 * camera as soon as a RentFlow handover token is read, or when unmounted.
 * Not verified on real devices in this batch (see the Batch B report).
 */
function QrScanner({ onToken, onError }) {
  const video = useRef(null);

  useEffect(() => {
    let stream = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');

    function stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        onError('This browser cannot use the camera. Enter the code instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
      } catch {
        onError('Camera access was refused or no camera is available. Enter the code instead.');
        return;
      }
      if (stopped) return stop();
      video.current.srcObject = stream;
      await video.current.play().catch(() => {});
      const detector =
        'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
      const jsQR = detector ? null : (await import('jsqr')).default;

      const tick = async () => {
        if (stopped) return;
        const v = video.current;
        if (v && v.readyState >= 2) {
          let value;
          if (detector) {
            const codes = await detector.detect(v).catch(() => []);
            value = codes[0]?.rawValue ?? null;
          } else {
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(v, 0, 0);
            const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
            value = jsQR(image.data, image.width, image.height)?.data ?? null;
          }
          if (value && TOKEN.test(value.trim())) {
            stop();
            onToken(value.trim());
            return;
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }

    start();
    return stop;
  }, [onToken, onError]);

  return (
    <video
      ref={video}
      muted
      playsInline
      aria-label="Camera preview"
      className="aspect-square w-full max-w-72 bg-ink object-cover"
    />
  );
}

/**
 * Batch B: verify a customer's pickup or return code before the handover.
 * Verification only reads — the code is used up when the checkout or return
 * form is submitted with it, inside the same transaction. The usual checkout
 * and return rules still apply; a code never skips them.
 */
export default function HandoverVerify({ reservation, purpose, verified, onVerified, onClear }) {
  const [mode, setMode] = useState(null); // 'scan' | 'code'
  const [code, setCode] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const label = purpose === 'pickup' ? 'pickup' : 'return';

  const verify = useCallback(async (body, proof) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await operationsApi.verifyHandover(body);
      setResult({ ...res, proof });
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }, []);
  const onToken = useCallback(
    (token) => {
      setMode(null);
      verify({ token }, { token });
    },
    [verify],
  );
  const onCameraError = useCallback((message) => setCameraError(message), []);

  const otherRental = result && result.reservation.id !== reservation.id;
  const wrongPurpose = result && !otherRental && result.purpose !== purpose;
  const usable = result && !otherRental && !wrongPurpose && result.problems.length === 0;

  if (verified) {
    return (
      <Notice tone="success" icon={CircleCheck} title={`Customer ${label} code verified`}>
        <p>
          Checked with the {verified.method === 'qr' ? 'QR code' : 'manual code'}; valid until{' '}
          {formatDateTime(verified.expiresAt)}. It is used when you submit the {label} below.
        </p>
        <Button className="mt-2" size="sm" variant="ghost" icon={X} onClick={onClear}>
          Clear verification
        </Button>
      </Notice>
    );
  }

  return (
    <Panel
      title={`Verify ${label} code`}
      id="handover-verify-heading"
      description={`Optional: scan the customer's QR code or type their manual code. You still confirm the ${label} below.`}
    >
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={mode === 'scan' ? 'primary' : 'secondary'}
          icon={mode === 'scan' ? CameraOff : Camera}
          onClick={() => {
            setCameraError('');
            setMode(mode === 'scan' ? null : 'scan');
          }}
        >
          {mode === 'scan' ? 'Stop camera' : 'Scan QR code'}
        </Button>
        <Button
          size="sm"
          variant={mode === 'code' ? 'primary' : 'secondary'}
          icon={Keyboard}
          onClick={() => setMode(mode === 'code' ? null : 'code')}
        >
          Enter code
        </Button>
      </div>

      {mode === 'scan' && (
        <div className="mt-4 space-y-2">
          {cameraError ? (
            <p role="alert" className="text-sm text-danger-ink">
              {cameraError}
            </p>
          ) : (
            <>
              <QrScanner onToken={onToken} onError={onCameraError} />
              <p className="text-xs text-muted">
                Point the camera at the code on the customer’s screen.
              </p>
            </>
          )}
        </div>
      )}

      {mode === 'code' && (
        <form
          aria-label="Enter handover code"
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const value = code.trim();
            if (value) verify({ reference: reservation.reference, code: value }, { code: value });
          }}
        >
          <TextField
            label={`Manual code for ${reservation.reference}`}
            placeholder="XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-[1_1_12rem]"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
          />
          <Button type="submit" variant="secondary" loading={busy} loadingLabel="Checking…">
            Check code
          </Button>
        </form>
      )}

      {busy && mode !== 'code' && <p className="mt-3 text-sm text-muted">Checking…</p>}
      <div className="mt-3">
        <OperationError error={error} />
      </div>

      {result && (
        <div className="mt-4 space-y-3 text-sm" role="status">
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Rental</dt>
              <dd className="font-mono font-medium">{result.reservation.reference}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Customer</dt>
              <dd>{result.reservation.customer?.fullName ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Code for</dt>
              <dd>{result.purpose === 'pickup' ? 'Pickup' : 'Return'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Valid until</dt>
              <dd className="tabular-nums">{formatDateTime(result.expiresAt)}</dd>
            </div>
          </dl>
          {otherRental && (
            <Notice tone="danger" icon={TriangleAlert} title="This code belongs to another rental">
              It is for {result.reservation.reference}. Open that rental to continue.
            </Notice>
          )}
          {wrongPurpose && (
            <Notice tone="danger" icon={TriangleAlert} title="Wrong kind of code">
              This is a {result.purpose} code; this rental needs a {label} code.
            </Notice>
          )}
          {!otherRental && result.problems.length > 0 && (
            <Notice tone="warning" icon={TriangleAlert} title={`Not ready for ${label}`}>
              <ul className="mt-1 list-disc pl-4">
                {result.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Notice>
          )}
          {usable && (
            <Button
              icon={CircleCheck}
              onClick={() =>
                onVerified({
                  proof: result.proof,
                  method: result.method,
                  expiresAt: result.expiresAt,
                })
              }
            >
              Details match — continue to {label}
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
}
