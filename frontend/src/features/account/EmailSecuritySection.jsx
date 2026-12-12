import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import PasswordField from '../../components/form/PasswordField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { checks, formErrorsFrom, validateFields } from '../../lib/forms.js';
import { authApi } from '../auth/auth.api.js';
import { useAuth } from '../auth/AuthContext.js';

/** "Try again in 45 seconds" from a 429 answer, else the server's message. */
function messageFrom(error) {
  const seconds = error?.details?.retryAfterSeconds;
  if (error?.status === 429 && seconds) {
    return seconds >= 120
      ? `You have asked several times. Try again in about ${Math.ceil(seconds / 60)} minutes.`
      : `Please wait ${seconds} seconds before asking again.`;
  }
  return formErrorsFrom(error).message;
}

/** One action at a time, with its outcome as a notice. */
function useActionNotice() {
  const [notice, setNotice] = useState({ tone: 'success', text: '' });
  const [busy, setBusy] = useState('');

  async function run(kind, action, success) {
    setBusy(kind);
    setNotice({ tone: 'success', text: '' });
    try {
      await action();
      setNotice({ tone: 'success', text: success });
      return true;
    } catch (error) {
      setNotice({ tone: 'error', text: messageFrom(error) });
      return false;
    } finally {
      setBusy('');
    }
  }
  return { notice, setNotice, busy, setBusy, run };
}

/** Whether the account's email address is confirmed, and a change waiting for confirmation. */
const emailStatus = (user) => ({
  verified: Boolean(user.emailVerifiedAt),
  pending: user.pendingEmail ?? null,
});

/** Confirmed / Not confirmed status for the account's email address. */
export function EmailStatusBadge() {
  const { user } = useAuth();
  return emailStatus(user).verified ? (
    <StatusBadge tone="positive">Confirmed</StatusBadge>
  ) : (
    <StatusBadge tone="warning">Not confirmed</StatusBadge>
  );
}

/**
 * Email ownership (Milestone A): a new confirmation link, and an email change that
 * only takes effect once the new address is confirmed. `showStatus` adds the inline
 * status row (the vendor profile); the customer profile shows it in its card header.
 */
export function EmailVerificationPanel({ showStatus = false }) {
  const { user, refresh } = useAuth();
  const { notice, setNotice, busy, setBusy, run } = useActionNotice();
  const [changing, setChanging] = useState(false);
  const [values, setValues] = useState({ email: '', currentPassword: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const { verified, pending } = emailStatus(user);

  const resend = () =>
    run(
      'resend',
      () => authApi.resendVerification(),
      `We sent a new confirmation link to ${pending ?? user.email}.`,
    );

  const cancelChange = () =>
    run(
      'cancel',
      async () => {
        await authApi.cancelEmailChange();
        await refresh();
      },
      'The email change was cancelled.',
    );

  async function submitChange(event) {
    event.preventDefault();
    const errors = validateFields(values, {
      email: checks.email,
      currentPassword: checks.required('Current password'),
    });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setBusy('change');
    setNotice({ tone: 'success', text: '' });
    try {
      await authApi.changeEmail({
        email: values.email.trim(),
        currentPassword: values.currentPassword,
      });
      await refresh();
      setChanging(false);
      setValues({ email: '', currentPassword: '' });
      setNotice({
        tone: 'success',
        text: `We sent a confirmation link to ${values.email.trim()}. Your address changes once you confirm it.`,
      });
    } catch (error) {
      const result = formErrorsFrom(error);
      setFieldErrors(result.fieldErrors);
      setNotice({ tone: 'error', text: messageFrom(error) });
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="space-y-4">
      <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      {showStatus && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Email address</span>
          <EmailStatusBadge />
        </div>
      )}

      {pending ? (
        <Notice tone="info" title={`Waiting for you to confirm ${pending}`}>
          Your account keeps using {user.email} until you open the link we sent to the new address.
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" loading={busy === 'resend'} onClick={resend}>
              Send the link again
            </Button>
            <Button size="sm" variant="ghost" loading={busy === 'cancel'} onClick={cancelChange}>
              Cancel change
            </Button>
          </span>
        </Notice>
      ) : !verified ? (
        <Notice tone="warning" title="Confirm your email address">
          We sent a link to {user.email} when you created your account. Confirming it proves the
          address is yours, so account and rental emails reach you.
          <span className="mt-2 flex">
            <Button size="sm" variant="primary" loading={busy === 'resend'} onClick={resend}>
              Send a new link
            </Button>
          </span>
        </Notice>
      ) : null}

      {changing ? (
        <form
          noValidate
          onSubmit={submitChange}
          aria-label="Change email address"
          className="rf-reveal max-w-sm space-y-4"
        >
          <TextField
            label="New email address"
            type="email"
            name="newEmail"
            autoComplete="email"
            value={values.email}
            onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
            error={fieldErrors.email}
            required
          />
          <PasswordField
            label="Current password"
            name="currentPassword"
            autoComplete="current-password"
            value={values.currentPassword}
            onChange={(e) => setValues((v) => ({ ...v, currentPassword: e.target.value }))}
            error={fieldErrors.currentPassword}
            required
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={busy === 'change'} loadingLabel="Sending…">
              Send confirmation link
            </Button>
            <Button variant="ghost" onClick={() => setChanging(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setChanging(true)}>
            Change email address
          </Button>
        </div>
      )}
    </div>
  );
}

/** Password recovery: a reset link to the account's (confirmed) address. */
export function PasswordResetPanel() {
  const { user } = useAuth();
  const { notice, busy, run } = useActionNotice();
  const sendReset = () =>
    run(
      'reset',
      () => authApi.forgotPassword(user.email),
      `We sent a password reset link to ${user.email}. It expires soon and works once.`,
    );
  return (
    <div className="space-y-3">
      <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      <span className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" loading={busy === 'reset'} onClick={sendReset}>
          Email me a password reset link
        </Button>
      </span>
    </div>
  );
}

/**
 * Email ownership and password recovery for the signed-in account (Milestone A), as one
 * block (the vendor profile). The customer profile shows the two parts in their own cards.
 */
export default function EmailSecuritySection() {
  return (
    <div className="space-y-4">
      <EmailVerificationPanel showStatus />
      <PasswordResetPanel />
    </div>
  );
}
