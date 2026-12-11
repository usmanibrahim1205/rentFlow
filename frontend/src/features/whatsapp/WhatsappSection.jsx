import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formErrorsFrom } from '../../lib/forms.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { whatsappApi } from './whatsapp.api.js';

const INELIGIBLE = {
  EMAIL_NOT_VERIFIED: 'Confirm your email address first, then you can connect WhatsApp.',
  ACCOUNT_NOT_ACTIVE: 'This account cannot connect WhatsApp.',
  NOT_A_CUSTOMER: 'Only customer accounts can connect WhatsApp.',
};

/**
 * Connects Flo on WhatsApp to this account (Batch E). Shows the connection status,
 * a one-time code to send from WhatsApp, the masked number that used it (to confirm
 * or reject), and disconnection. Connecting never signs anyone in to the website.
 */
export default function WhatsappSection() {
  const resource = useResource(
    (signal) => whatsappApi.status({ signal }).then((r) => r.whatsapp),
    'customer-whatsapp',
  );
  const [code, setCode] = useState(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState({ tone: 'success', text: '' });
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  async function run(kind, action, success) {
    setBusy(kind);
    setNotice({ tone: 'success', text: '' });
    try {
      const result = await action();
      if (result?.whatsapp) resource.setData(result.whatsapp);
      if (success) setNotice({ tone: 'success', text: success });
      return result;
    } catch (error) {
      setNotice({ tone: 'error', text: formErrorsFrom(error).message });
      resource.reload();
      return null;
    } finally {
      setBusy('');
    }
  }

  if (resource.status === 'loading' && !resource.data)
    return <LoadingState label="Loading WhatsApp" />;
  if (resource.status === 'error') {
    return <FormMessage tone="error">We could not load your WhatsApp connection.</FormMessage>;
  }
  const status = resource.data;
  if (!status?.enabled) {
    return <p className="text-sm text-ink-soft">Flo on WhatsApp is not available at the moment.</p>;
  }
  const { link, pending } = status;

  const start = async () => {
    const result = await run('start', () => whatsappApi.start());
    if (result?.challenge) setCode(result.challenge);
  };

  return (
    <div className="space-y-4">
      <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">WhatsApp</span>
        {link ? (
          <StatusBadge tone="positive">Connected</StatusBadge>
        ) : (
          <StatusBadge tone="neutral">Not connected</StatusBadge>
        )}
      </div>
      <p className="text-sm text-ink-soft">
        Flo is RentFlow’s AI assistant. Once connected, Flo can answer questions about your own
        rentals, extension estimates and documents on WhatsApp. Bookings, extensions and payments
        are still confirmed here on the website — Flo cannot submit or approve anything.
      </p>

      {link ? (
        <div className="space-y-3">
          <p className="text-sm">
            Connected to <span className="font-medium">{link.phone}</span> since{' '}
            {formatDateTime(link.linkedAt)}. The connection ends on {formatDateTime(link.expiresAt)}
            , when you reset your password, or when you disconnect.
          </p>
          <Button size="sm" variant="secondary" onClick={() => setConfirmingDisconnect(true)}>
            Disconnect WhatsApp
          </Button>
          <ConfirmDialog
            open={confirmingDisconnect}
            title="Disconnect WhatsApp?"
            confirmLabel="Disconnect"
            busyLabel="Disconnecting…"
            tone="danger"
            onClose={() => setConfirmingDisconnect(false)}
            onConfirm={async () => {
              const result = await whatsappApi.disconnect();
              if (result?.whatsapp) resource.setData(result.whatsapp);
              setNotice({ tone: 'success', text: 'WhatsApp was disconnected.' });
              setCode(null);
            }}
          >
            Flo will no longer see your rentals or documents from that WhatsApp number.
          </ConfirmDialog>
        </div>
      ) : pending?.status === 'claimed' ? (
        <Notice tone="warning" title={`Is ${pending.phone} your WhatsApp number?`}>
          Your code was sent from the WhatsApp number ending {pending.phone}. Connect it only if
          that is your number. If it is not, reject it — someone else may have seen your code.
          <span className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={busy === 'confirm'}
              onClick={() =>
                run(
                  'confirm',
                  () => whatsappApi.confirm(pending.id),
                  'WhatsApp is connected. You can now ask Flo about your rentals.',
                ).then(() => setCode(null))
              }
            >
              Yes, connect it
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'reject'}
              onClick={() =>
                run(
                  'reject',
                  () => whatsappApi.reject(pending.id),
                  'The request was rejected.',
                ).then(() => setCode(null))
              }
            >
              Not my number
            </Button>
          </span>
        </Notice>
      ) : !status.eligible ? (
        <Notice tone="info" title="WhatsApp cannot be connected yet">
          {INELIGIBLE[status.ineligibleReason] ?? 'This account cannot connect WhatsApp.'}
        </Notice>
      ) : code && pending?.status === 'issued' ? (
        <Notice tone="info" title="Send this message to Flo on WhatsApp">
          <span className="mt-1 block font-mono text-lg tracking-wider" data-testid="whatsapp-code">
            {code.message}
          </span>
          It works once and expires at {formatDateTime(code.expiresAt)}. Never share it with anyone.
          After you send it, come back here to confirm the number.
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => resource.reload()}>
              I have sent it
            </Button>
          </span>
        </Notice>
      ) : (
        <Button size="sm" variant="secondary" loading={busy === 'start'} onClick={start}>
          Connect WhatsApp
        </Button>
      )}
    </div>
  );
}
