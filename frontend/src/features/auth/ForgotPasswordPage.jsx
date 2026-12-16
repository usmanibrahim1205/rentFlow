import { useState } from 'react';
import { Mail } from 'lucide-react';
import { useSearch } from '@tanstack/react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import SubmitButton from '../../components/form/SubmitButton.jsx';
import TextField from '../../components/form/TextField.jsx';
import { checks, formErrorsFrom, validateFields } from '../../lib/forms.js';
import { authApi } from './auth.api.js';
import CustomerAuthLayout from './CustomerAuthLayout.jsx';

/**
 * `/forgot-password` — asks for a reset link. The answer is the same whether or not the
 * address has an account (the server decides; this page only shows its message).
 */
export default function ForgotPasswordPage() {
  const search = useSearch({ strict: false });
  const staff = search?.portal === 'vendor';
  const [email, setEmail] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState({ tone: 'error', text: '' });
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateFields({ email }, { email: checks.email });
    setFieldErrors(errors);
    setMessage({ tone: 'error', text: '' });
    if (Object.keys(errors).length > 0) return;
    setPending(true);
    try {
      const result = await authApi.forgotPassword(email.trim());
      setSent(true);
      setMessage({ tone: 'success', text: result.message });
    } catch (error) {
      const result = formErrorsFrom(error);
      setFieldErrors(result.fieldErrors);
      setMessage({ tone: 'error', text: result.message });
    } finally {
      setPending(false);
    }
  }

  return (
    <CustomerAuthLayout
      title={sent ? 'Check your email' : 'Forgot your password?'}
      description={
        !sent
          ? 'Enter the email address on your account and we’ll send you a password reset link.'
          : undefined
      }
      reaction={sent ? 'mail' : 'thinking'}
      backTo={staff ? '/vendor/login' : '/login'}
      switchTo={{
        prompt: 'Remembered it?',
        label: 'Sign in',
        to: staff ? '/vendor/login' : '/login',
      }}
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-5">
        <FormMessage tone={message.tone}>{message.text}</FormMessage>
        {sent ? (
          <p className="text-sm text-ink-soft">
            Nothing arrived after a few minutes? Check your spam folder, make sure you used the
            address of your account, or ask again in a minute.
          </p>
        ) : null}
        <TextField
          label="Email"
          icon={Mail}
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
          required
        />
        <SubmitButton pending={pending} pendingLabel="Sending…">
          {sent ? 'Send another link' : 'Send reset link'}
        </SubmitButton>
      </form>
    </CustomerAuthLayout>
  );
}
