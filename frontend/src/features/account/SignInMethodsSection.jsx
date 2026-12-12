import { useQueryClient } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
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
import ProfileCard from './ProfileCard.jsx';
import { METHODS_KEY, useSignInMethods } from './profileData.js';

const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });

/**
 * Google account linking (Batch A). Linking re-asks for the password and leaves the
 * page for Google; unlinking is refused by the API while Google is the only way in.
 * The result of a link attempt arrives as `?google=linked` or `?google_error=`.
 * The card is not shown while Google sign-in is unavailable and nothing is linked.
 */
export default function GoogleAccountCard(props) {
  const queryClient = useQueryClient();
  const [params, setParams] = useUrlSearchParams();
  const methods = useSignInMethods();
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

  const card = (content, extra = {}) => (
    <ProfileCard
      mark={
        <span
          aria-hidden="true"
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface [&_svg]:size-5"
        >
          <GoogleMark />
        </span>
      }
      title="Google account"
      description="Sign in to RentFlow with your Google account as well as your password."
      {...extra}
      {...props}
    >
      {content}
    </ProfileCard>
  );

  if (methods.isPending) {
    return card(<p className="text-sm text-muted">Loading sign-in methods…</p>);
  }
  if (methods.isError)
    return card(<FormMessage>{formErrorsFrom(methods.error).message}</FormMessage>);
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
  const status = google.linked ? (
    <StatusBadge tone="positive">Linked</StatusBadge>
  ) : linking ? (
    <StatusBadge tone="info">Linking…</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">Not linked</StatusBadge>
  );
  const action =
    !google.linked && !linking ? (
      <Button variant="primary" size="sm" icon={Link2} onClick={() => setLinking(true)}>
        Link Google
      </Button>
    ) : null;

  return card(
    <div className="space-y-4">
      {(returned === 'linked' || returnedError) && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          {returned === 'linked' && (
            <FormMessage tone="success">Your Google account is now linked.</FormMessage>
          )}
          {returnedError && <FormMessage>{returnedError}</FormMessage>}
          <button
            type="button"
            className="min-h-8 text-xs text-muted underline underline-offset-2"
            onClick={dismissReturn}
          >
            Dismiss
          </button>
        </div>
      )}
      {notice && <FormMessage tone={notice.tone}>{notice.text}</FormMessage>}

      {google.linked ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sunken/60 px-4 py-3">
          <p className="min-w-0 text-sm">
            <span className="block font-medium break-all text-ink">{google.email}</span>
            <span className="text-[0.8125rem] text-muted">
              Linked {dateFormat.format(new Date(google.linkedAt))}
            </span>
          </p>
          {hasPassword ? (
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
          )}
        </div>
      ) : (
        !linking && (
          <p className="text-sm text-ink-soft">
            Not linked. Once linked, you can sign in with either your password or Google.
          </p>
        )
      )}
      {google.linked && !hasPassword && (
        <p className="text-xs text-muted">
          To unlink Google, first set a password with “Forgot your password?” on the sign-in page.
        </p>
      )}

      {linking && !google.linked && (
        <form
          noValidate
          className="rf-reveal max-w-sm space-y-3"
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
    </div>,
    { status, action },
  );
}
