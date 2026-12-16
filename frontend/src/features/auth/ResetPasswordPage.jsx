import { useEffect, useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import PasswordField from '../../components/form/PasswordField.jsx';
import SubmitButton from '../../components/form/SubmitButton.jsx';
import Link from '../../components/ui/Link.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { sfButton } from '../../components/storefront/styles.js';
import { linkTo } from '../../lib/routing.js';
import { checks, formErrorsFrom, validateFields } from '../../lib/forms.js';
import { authApi } from './auth.api.js';
import { useAuth } from './AuthContext.js';
import CustomerAuthLayout from './CustomerAuthLayout.jsx';
import { useFragmentToken } from './useFragmentToken.js';

const REASONS = {
  TOKEN_INVALID: 'This reset link is not valid.',
  TOKEN_EXPIRED: 'This reset link has expired.',
  TOKEN_USED: 'This reset link has already been used.',
  TOKEN_SUPERSEDED: 'A newer reset link was sent. Use the most recent email.',
  TOKEN_CANCELLED: 'This reset link no longer applies to the account.',
};

const linkClass = 'font-medium text-ink underline underline-offset-4';

/** `/reset-password#token=…` — chooses a new password with a single-use emailed link. */
export default function ResetPasswordPage() {
  const token = useFragmentToken();
  const { refresh } = useAuth();
  const [check, setCheck] = useState({
    status: token ? 'checking' : 'invalid',
    reason: 'TOKEN_INVALID',
  });
  const [values, setValues] = useState({ password: '', confirm: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    authApi
      .checkResetToken(token)
      .then((result) => {
        if (!cancelled) {
          setCheck(
            result.valid ? { status: 'valid' } : { status: 'invalid', reason: result.reason },
          );
        }
      })
      .catch((error) => {
        if (!cancelled) setCheck({ status: 'error', message: formErrorsFrom(error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateFields(values, {
      password: checks.newPassword,
      confirm: (value) => (value === values.password ? undefined : 'The passwords do not match'),
    });
    setFieldErrors(errors);
    setMessage('');
    if (Object.keys(errors).length > 0) return;
    setPending(true);
    try {
      await authApi.resetPassword({ token, password: values.password });
      // The server ended every session; let the app notice if this browser had one.
      await refresh();
      setDone(true);
    } catch (error) {
      if (error.code in REASONS) {
        setCheck({ status: 'invalid', reason: error.code });
      } else {
        const result = formErrorsFrom(error);
        setFieldErrors(result.fieldErrors);
        setMessage(result.message);
      }
    } finally {
      setPending(false);
    }
  }

  const update = (field) => (event) => setValues((v) => ({ ...v, [field]: event.target.value }));

  let content;
  if (done) {
    content = (
      <div className="space-y-5">
        <FormMessage tone="success">
          Your password was changed. For your security, every device was signed out.
        </FormMessage>
        <Link to="/login" className={`${sfButton()} w-full`}>
          Sign in
        </Link>
        <p className="text-center text-sm text-ink-soft">
          <Link to="/vendor/login" className={linkClass}>
            Staff sign in
          </Link>
        </p>
      </div>
    );
  } else if (check.status === 'checking') {
    content = <LoadingState label="Checking your link" />;
  } else if (check.status === 'invalid' || check.status === 'error') {
    content = (
      <div className="space-y-5">
        <Notice
          tone="warning"
          title={check.message ?? REASONS[check.reason] ?? REASONS.TOKEN_INVALID}
        >
          Reset links work once and expire after a short time.
        </Notice>
        <p className="text-sm text-ink-soft">
          <Link {...linkTo('/forgot-password')} className={linkClass}>
            Request a new reset link
          </Link>
        </p>
      </div>
    );
  } else {
    content = (
      <form noValidate onSubmit={handleSubmit} className="space-y-5">
        <FormMessage>{message}</FormMessage>
        <PasswordField
          label="New password"
          icon={LockKeyhole}
          name="password"
          autoComplete="new-password"
          hint="At least 8 characters."
          value={values.password}
          onChange={update('password')}
          error={fieldErrors.password}
          required
        />
        <PasswordField
          label="Confirm new password"
          icon={LockKeyhole}
          name="confirm"
          autoComplete="new-password"
          value={values.confirm}
          onChange={update('confirm')}
          error={fieldErrors.confirm}
          required
        />
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Change password
        </SubmitButton>
      </form>
    );
  }

  return (
    <CustomerAuthLayout
      title={done ? 'Password updated' : 'Set a new password'}
      description={!done ? 'Changing your password signs you out on every device.' : undefined}
      backTo={!done ? '/login' : undefined}
      reaction={done ? 'success' : check.status === 'checking' ? 'searching' : 'thinking'}
    >
      {content}
    </CustomerAuthLayout>
  );
}
