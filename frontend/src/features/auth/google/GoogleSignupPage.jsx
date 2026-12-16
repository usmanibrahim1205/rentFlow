import { useQuery } from '@tanstack/react-query';
import { UserRound } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import LoadingState from '../../../components/feedback/LoadingState.jsx';
import FormMessage from '../../../components/form/FormMessage.jsx';
import SubmitButton from '../../../components/form/SubmitButton.jsx';
import TextField from '../../../components/form/TextField.jsx';
import Button from '../../../components/ui/Button.jsx';
import Link from '../../../components/ui/Link.jsx';
import { resetCsrfToken } from '../../../lib/api/client.js';
import { checks, formErrorsFrom, validateFields } from '../../../lib/forms.js';
import { authApi } from '../auth.api.js';
import { useAuth } from '../AuthContext.js';
import CustomerAuthLayout from '../CustomerAuthLayout.jsx';

/**
 * `/register/google` — completing a first-time Google registration (Batch A). Google
 * has verified who the person is; RentFlow still asks them to confirm the name used on
 * reservations before any account exists. Phone number and WhatsApp consent stay where
 * they always were (profile → notifications), with their own verification.
 */
export default function GoogleSignupPage() {
  const navigate = useNavigate();
  const { refresh } = useAuth();
  const signup = useQuery({
    queryKey: ['auth', 'google-signup'],
    queryFn: ({ signal }) => authApi.googleSignup({ signal }).then((r) => r.signup),
    gcTime: 0,
  });
  const [fullName, setFullName] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);

  if (signup.isPending) return <LoadingState label="Loading your Google details" />;
  if (signup.isError) {
    return (
      <CustomerAuthLayout title="Finish signing up">
        <FormMessage>
          {signup.error?.code === 'GOOGLE_SIGNUP_EXPIRED'
            ? 'This Google sign-up has expired or was already completed.'
            : formErrorsFrom(signup.error).message}
        </FormMessage>
        <p className="mt-5 text-sm">
          <Link to="/register" className="font-medium text-ink underline underline-offset-4">
            Start again
          </Link>
        </p>
      </CustomerAuthLayout>
    );
  }

  const details = signup.data;
  const name = fullName ?? details.suggestedName ?? '';

  async function submit(event) {
    event.preventDefault();
    const errors = validateFields({ fullName: name }, { fullName: checks.fullName });
    setFieldErrors(errors);
    setMessage('');
    if (Object.keys(errors).length > 0) return;
    setPending(true);
    try {
      const result = await authApi.completeGoogleSignup({ fullName: name });
      resetCsrfToken(); // the server rotated it with the new session
      await refresh();
      navigate({ href: result.returnTo ?? '/account', replace: true });
    } catch (error) {
      const parsed = formErrorsFrom(error);
      setFieldErrors(parsed.fieldErrors);
      setMessage(parsed.message);
      setPending(false);
    }
  }

  async function cancel() {
    await authApi.cancelGoogleSignup().catch(() => {});
    navigate({ to: '/register', replace: true });
  }

  return (
    <CustomerAuthLayout
      title="Finish creating your account"
      description="Confirm the name the rental team will see on your reservations."
    >
      <form noValidate onSubmit={submit} className="space-y-5">
        <FormMessage>{message}</FormMessage>
        <dl className="border-y border-line py-3 text-sm">
          <dt className="text-muted">Email from Google</dt>
          <dd className="mt-0.5 font-medium break-all">{details.email}</dd>
          {!details.emailVerified && (
            <dd className="mt-1 text-xs text-ink-soft">
              We will email you a link to confirm this address.
            </dd>
          )}
        </dl>
        <TextField
          label="Full name"
          icon={UserRound}
          name="fullName"
          autoComplete="name"
          value={name}
          onChange={(event) => setFullName(event.target.value)}
          error={fieldErrors.fullName}
          required
        />
        <p className="text-xs text-muted">
          You will sign in with Google. You can add a password later with “Forgot your password?”,
          and add a mobile number for WhatsApp updates from your profile.
        </p>
        <SubmitButton pending={pending} pendingLabel="Creating account…">
          Create account
        </SubmitButton>
        <Button variant="ghost" className="w-full" onClick={cancel} disabled={pending}>
          Cancel
        </Button>
      </form>
    </CustomerAuthLayout>
  );
}
