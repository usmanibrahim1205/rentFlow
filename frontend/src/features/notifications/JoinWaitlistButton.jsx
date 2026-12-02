import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { useAuth } from '../auth/AuthContext.js';
import { waitlistApi } from './notifications.api.js';

/**
 * "Join waitlist" for a selection that is not (fully) available. Nothing is
 * reserved or paid: the customer is told when the whole selection is free.
 */
export default function JoinWaitlistButton({ selection }) {
  const { status, user } = useAuth();
  const location = useLocation();
  const [state, setState] = useState({ busy: false, joined: false, error: null });

  if (user?.role === 'vendor') return null;
  if (status !== 'authenticated') {
    return (
      <p className="text-sm text-ink-soft">
        <Link
          to="/login"
          state={{ from: { pathname: location.pathname } }}
          className="font-medium text-ink underline underline-offset-4"
        >
          Sign in to join the waitlist
        </Link>{' '}
        — we’ll tell you if it becomes available.
      </p>
    );
  }
  if (state.joined) {
    return (
      <p role="status" className="text-sm text-success-ink">
        You’re on the waitlist. We’ll notify you if everything becomes available —{' '}
        <Link to="/account/waitlist" className="underline underline-offset-2">
          view your waitlist
        </Link>
        .
      </p>
    );
  }

  async function join() {
    setState({ busy: true, joined: false, error: null });
    try {
      await waitlistApi.join(selection);
      setState({ busy: false, joined: true, error: null });
    } catch (error) {
      setState({ busy: false, joined: false, error });
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        className={buttonClass('secondary')}
        onClick={join}
        disabled={state.busy}
      >
        {state.busy ? 'Joining…' : 'Join waitlist'}
      </button>
      <p className="text-xs text-muted">
        No payment and no hold — availability is only confirmed when you submit a reservation.
      </p>
      {state.error && (
        <FormMessage>
          {state.error.message}
          {state.error.code === 'WAITLIST_DUPLICATE' && (
            <>
              {' '}
              <Link to="/account/waitlist" className="underline">
                View your waitlist
              </Link>
            </>
          )}
        </FormMessage>
      )}
    </div>
  );
}
