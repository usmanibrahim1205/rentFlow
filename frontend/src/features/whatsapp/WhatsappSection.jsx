import { Link2, MessageCircle, Unlink } from 'lucide-react';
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
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import ProfileCard from '../account/ProfileCard.jsx';
import { whatsappApi } from './whatsapp.api.js';

/** The branded frame of the section: Soft Sage wash and Flo as its mark. */
function FloCard({ status, action, children, ...props }) {
  return (
    <ProfileCard
      tone="flo"
      mark={
        <span className="relative shrink-0">
          <AssistantAvatar size="lg" state="welcome" className="size-11! rounded-xl!" />
          <span
            aria-hidden="true"
            className="absolute -right-1 -bottom-1 inline-flex size-5 items-center justify-center rounded-full border-2 border-surface bg-success text-white"
          >
            <MessageCircle strokeWidth={2.25} className="size-2.5" />
          </span>
        </span>
      }
      title="Flo on WhatsApp"
      description="Ask Flo about your own rentals, extension estimates and documents on WhatsApp."
      status={status}
      action={action}
      {...props}
    >
      {children}
    </ProfileCard>
  );
}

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
export default function WhatsappSection(props) {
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
    return (
      <FloCard {...props}>
        <LoadingState label="Loading WhatsApp" />
      </FloCard>
    );
  if (resource.status === 'error') {
    return (
      <FloCard {...props}>
        <FormMessage tone="error">We could not load your WhatsApp connection.</FormMessage>
      </FloCard>
    );
  }
  const status = resource.data;
  if (!status?.enabled) {
    return (
      <FloCard status={<StatusBadge tone="neutral">Unavailable</StatusBadge>} {...props}>
        <p className="text-sm text-ink-soft">Flo on WhatsApp is not available at the moment.</p>
      </FloCard>
    );
  }
  const { link, pending } = status;
  const awaiting =
    !link && (pending?.status === 'claimed' || (code && pending?.status === 'issued'));

  const start = async () => {
    const result = await run('start', () => whatsappApi.start());
    if (result?.challenge) setCode(result.challenge);
  };

  const badge = link ? (
    <StatusBadge tone="positive">Connected</StatusBadge>
  ) : awaiting ? (
    <StatusBadge tone="warning">Pending</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">Not connected</StatusBadge>
  );

  return (
    <FloCard status={badge} {...props}>
      <div className="space-y-4">
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
        <p className="text-sm text-ink-soft">
          Flo is RentFlow’s AI assistant. Once connected, Flo can answer questions about your own
          rentals, extension estimates and documents on WhatsApp. Bookings, extensions and payments
          are still confirmed here on the website — Flo cannot submit or approve anything.
        </p>

        {link ? (
          <div className="space-y-3 rounded-xl border border-sage/50 bg-surface/80 px-4 py-3.5">
            <p className="text-sm">
              Connected to <span className="font-medium">{link.phone}</span> since{' '}
              {formatDateTime(link.linkedAt)}. The connection ends on{' '}
              {formatDateTime(link.expiresAt)}, when you reset your password, or when you
              disconnect.
            </p>
            <Button
              size="sm"
              variant="danger"
              icon={Unlink}
              onClick={() => setConfirmingDisconnect(true)}
            >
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
            <span
              className="mt-1 block font-mono text-lg tracking-wider"
              data-testid="whatsapp-code"
            >
              {code.message}
            </span>
            It works once and expires at {formatDateTime(code.expiresAt)}. Never share it with
            anyone. After you send it, come back here to confirm the number.
            <span className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => resource.reload()}>
                I have sent it
              </Button>
            </span>
          </Notice>
        ) : (
          <Button
            size="sm"
            variant="primary"
            icon={Link2}
            loading={busy === 'start'}
            onClick={start}
          >
            Connect WhatsApp
          </Button>
        )}
      </div>
    </FloCard>
  );
}
