import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import PasswordField from '../../components/form/PasswordField.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formErrorsFrom } from '../../lib/forms.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { authApi } from '../auth/auth.api.js';
import { GoogleMark } from '../auth/google/GoogleButton.jsx';
import { googleErrorMessage, useStartGoogle } from '../auth/google/useGoogleSignIn.js';

const METHODS_KEY = ['auth', 'methods'];
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });

/**
 * Sign-in methods (Batch A): password and Google. Linking re-asks for the password and
 * leaves the page for Google; unlinking is refused by the API while Google is the only
 * way in. The result of a link attempt arrives as `?google=linked` or `?google_error=`.
 */
export default function SignInMethodsSection() {
  const queryClient = useQueryClient();
  const [params, setParams] = useUrlSearchParams();
  const methods = useQuery({
    queryKey: METHODS_KEY,
    queryFn: ({ signal }) => authApi.methods({ signal }).then((r) => r.methods),
  });
  const { start, pending, error: startError } = useStartGoogle();
  const [linking, setLinking] = useState(false);
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState(null);

  const returned = params.get('google');
  const returnedError = googleErrorMessage(params.get('google_error'));
  const dismissReturn = () => {
    const next = new URLSearchParams(params);
    next.delete('google');
    next.delete('google_error');
    setParams(next, { replace: true });
  };

  if (methods.isPending) return <p className="text-sm text-muted">Loading sign-in methods…</p>;
  if (methods.isError) return <FormMessage>{formErrorsFrom(methods.error).message}</FormMessage>;
  const { password: hasPassword, google, googleAvailable } = methods.data;
  if (!googleAvailable && !google.linked) return null;

  async function unlink() {
    setNotice(null);
    try {
      const { methods: next } = await authApi.unlinkGoogle();
      queryClient.setQueryData(METHODS_KEY, next);
      setNotice({ tone: 'success', text: 'Google is no longer linked to your account.' });
    } catch (caught) {
      setNotice({ tone: 'error', text: formErrorsFrom(caught).message });
    }
  }

  const startErrors = startError ? formErrorsFrom(startError) : null;

  return (
    <div className="space-y-4">
      {returned === 'linked' && (
        <FormMessage tone="success">Your Google account is now linked.</FormMessage>
      )}
      {returnedError && <FormMessage>{returnedError}</FormMessage>}
      {(returned || returnedError) && (
        <button type="button" className="text-xs text-muted underline" onClick={dismissReturn}>
          Dismiss
        </button>
      )}
      {notice && <FormMessage tone={notice.tone}>{notice.text}</FormMessage>}

      <ul className="divide-y divide-line border-y border-line text-sm">
        <li className="flex flex-wrap items-center justify-between gap-3 py-3">
          <span className="font-medium">Password</span>
          <StatusBadge tone={hasPassword ? 'positive' : 'neutral'}>
            {hasPassword ? 'Set' : 'Not set'}
          </StatusBadge>
        </li>
        <li className="flex flex-wrap items-center justify-between gap-3 py-3">
          <span className="flex items-center gap-2 font-medium">
            <GoogleMark />
            Google
            {google.linked && (
              <span className="font-normal text-ink-soft">
                {google.email} · linked {dateFormat.format(new Date(google.linkedAt))}
              </span>
            )}
          </span>
          {google.linked ? (
            hasPassword ? (
              <ConfirmButton
                variant="danger"
                prompt="Unlink Google? You will sign in with your password."
                confirmLabel="Yes, unlink"
                onConfirm={unlink}
              >
                Unlink
              </ConfirmButton>
            ) : (
              <StatusBadge tone="neutral">Only sign-in method</StatusBadge>
            )
          ) : (
            !linking && (
              <Button variant="secondary" size="sm" onClick={() => setLinking(true)}>
                Link Google
              </Button>
            )
          )}
        </li>
      </ul>
      {google.linked && !hasPassword && (
        <p className="text-xs text-muted">
          To unlink Google, first set a password with “Forgot your password?” on the sign-in page.
        </p>
      )}

      {linking && !google.linked && (
        <form
          noValidate
          className="max-w-sm space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            start({ intent: 'link', currentPassword: password, returnTo: '/account' });
          }}
        >
          <p className="text-sm text-ink-soft">
            Confirm your password, then choose the Google account to link. You can then sign in with
            either.
          </p>
          {startErrors && !startErrors.fieldErrors.currentPassword && (
            <FormMessage>{startErrors.message}</FormMessage>
          )}
          <PasswordField
            label="Current password"
            name="linkPassword"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={startErrors?.fieldErrors.currentPassword}
            required
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={pending} loadingLabel="Opening Google…">
              Continue to Google
            </Button>
            <Button variant="ghost" onClick={() => setLinking(false)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
