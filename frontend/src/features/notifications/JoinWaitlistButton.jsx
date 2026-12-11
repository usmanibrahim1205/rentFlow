import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { useAuth } from '../auth/AuthContext.js';
import { waitlistApi } from './notifications.api.js';

/**
 * "Notify me when available" (Batch A availability alerts, built on the waitlist) for a
 * selection that is not (fully) available. Nothing is reserved or paid: the customer is
 * told when the whole selection is free for their dates. In-app is always on; email and
 * WhatsApp are chosen per alert (WhatsApp also needs the account's opt-in and a verified
 * number, checked by the server when a message is sent).
 */
export default function JoinWaitlistButton({ selection }) {
  const { status, user } = useAuth();
  const location = useLocation();
  const [state, setState] = useState({ busy: false, joined: false, error: null });
  const [channels, setChannels] = useState({ email: true, whatsapp: false });

  if (user?.role === 'vendor') return null;
  if (status !== 'authenticated') {
    return (
      <p className="text-sm text-ink-soft">
        <Link
          to="/login"
          state={{ from: { pathname: location.pathname } }}
          className="font-medium text-ink underline underline-offset-4"
        >
          Sign in to get an availability alert
        </Link>{' '}
        — we’ll tell you if it becomes available.
      </p>
    );
  }
  if (state.joined) {
    return (
      <p role="status" className="text-sm text-success-ink">
        Alert set. We’ll notify you if everything becomes available for these dates —{' '}
        <Link to="/account/waitlist" className="underline underline-offset-2">
          view your alerts
        </Link>
        .
      </p>
    );
  }

  async function join() {
    setState({ busy: true, joined: false, error: null });
    try {
      await waitlistApi.join({ ...selection, channels });
      setState({ busy: false, joined: true, error: null });
    } catch (error) {
      setState({ busy: false, joined: false, error });
    }
  }

  const toggle = (channel) => (event) =>
    setChannels((current) => ({ ...current, [channel]: event.target.checked }));

  return (
    <div className="space-y-2">
      <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-soft">
        <legend className="mb-1 text-xs text-muted">
          Also tell me by (you always get an in-app notification):
        </legend>
        <label className="flex min-h-9 items-center gap-2">
          <input type="checkbox" checked={channels.email} onChange={toggle('email')} />
          Email
        </label>
        <label className="flex min-h-9 items-center gap-2">
          <input type="checkbox" checked={channels.whatsapp} onChange={toggle('whatsapp')} />
          WhatsApp
        </label>
      </fieldset>
      {channels.whatsapp && (
        <p className="text-xs text-muted">
          WhatsApp messages need WhatsApp turned on and a confirmed number in{' '}
          <Link to="/account/notifications" className="underline underline-offset-2">
            your notification settings
          </Link>
          .
        </p>
      )}
      <button
        type="button"
        className={buttonClass('secondary')}
        onClick={join}
        disabled={state.busy}
      >
        {state.busy ? 'Setting alert…' : 'Notify me when available'}
      </button>
      <p className="text-xs text-muted">
        No payment and no hold — availability is only confirmed when you submit a reservation.
        Alerts end when your requested start time passes.
      </p>
      {state.error && (
        <FormMessage>
          {state.error.message}
          {['WAITLIST_DUPLICATE', 'ALERT_LIMIT'].includes(state.error.code) && (
            <>
              {' '}
              <Link to="/account/waitlist" className="underline">
                View your alerts
              </Link>
            </>
          )}
        </FormMessage>
      )}
    </div>
  );
}
