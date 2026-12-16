import { useEffect, useRef, useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import Link from '../../components/ui/Link.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { sfButton } from '../../components/storefront/styles.js';
import { linkTo } from '../../lib/routing.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { authApi } from './auth.api.js';
import { useAuth } from './AuthContext.js';
import CustomerAuthLayout from './CustomerAuthLayout.jsx';
import { useFragmentToken } from './useFragmentToken.js';

const linkClass = 'font-medium text-ink underline underline-offset-4';

/**
 * `/verify-email#token=…` — confirms an email address from the emailed link. Works signed
 * in or not (the link may be opened on another device). The token is used exactly once.
 */
export default function VerifyEmailPage() {
  const token = useFragmentToken();
  const { status: session, user, refresh } = useAuth();
  const [state, setState] = useState(token ? { status: 'verifying' } : { status: 'missing' });
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    authApi
      .verifyEmail(token)
      .then((result) => {
        setState({ status: 'verified', email: result.email, changed: result.changed });
        refresh();
      })
      .catch((error) => setState({ status: 'failed', message: formErrorsFrom(error).message }));
  }, [token, refresh]);

  const next =
    session === 'authenticated' ? (
      <Link
        {...linkTo(user?.role === 'vendor' ? '/vendor/account' : '/account')}
        className={`${sfButton()} w-full`}
      >
        Go to your account
      </Link>
    ) : (
      <Link {...linkTo('/login')} className={`${sfButton()} w-full`}>
        Sign in
      </Link>
    );
  const reaction = { verifying: 'searching', verified: 'success' }[state.status] ?? 'mail';

  let content;
  if (state.status === 'verifying') {
    content = <LoadingState label="Confirming your email address" />;
  } else if (state.status === 'verified') {
    content = (
      <div className="space-y-5">
        <FormMessage tone="success">
          {state.changed ? `Your account now uses ${state.email}.` : `${state.email} is confirmed.`}
        </FormMessage>
        <p className="text-sm text-ink-soft">{next}</p>
      </div>
    );
  } else {
    content = (
      <div className="space-y-5">
        <Notice tone="warning" title={state.message ?? 'This confirmation link is incomplete.'}>
          Confirmation links work once and expire. You can ask for a new one from your account page.
        </Notice>
        <p className="text-sm text-ink-soft">
          {session === 'authenticated' ? (
            <Link
              {...linkTo(user?.role === 'vendor' ? '/vendor/account' : '/account')}
              className={linkClass}
            >
              Send a new link from your account
            </Link>
          ) : (
            next
          )}
        </p>
      </div>
    );
  }

  return (
    <CustomerAuthLayout
      title={state.status === 'verified' ? 'Email verified' : 'Verify your email'}
      description={
        state.status !== 'verified'
          ? 'Confirm your address so account and rental emails reach you.'
          : undefined
      }
      reaction={reaction}
    >
      {content}
    </CustomerAuthLayout>
  );
}
