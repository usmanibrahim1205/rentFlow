import { useState } from 'react';
import { LockKeyhole, Mail, UserRound } from 'lucide-react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { Redirect } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SubmitButton from '../../components/form/SubmitButton.jsx';
import TextField from '../../components/form/TextField.jsx';
import { checks, formErrorsFrom, safeRedirectPath, validateFields } from '../../lib/forms.js';
import CustomerAuthLayout from './CustomerAuthLayout.jsx';
import GoogleButton from './google/GoogleButton.jsx';
import PasswordField from '../../components/form/PasswordField.jsx';
import { homePathFor, useAuth } from './AuthContext.js';

export default function RegisterPage() {
  const { status, user, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [values, setValues] = useState({ fullName: '', email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);

  if (status === 'loading') return <LoadingState label="Checking your session" />;
  if (status === 'authenticated' && !pending) return <Redirect to={homePathFor(user)} replace />;

  const update = (field) => (event) => setValues((v) => ({ ...v, [field]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateFields(values, {
      fullName: checks.fullName,
      email: checks.email,
      password: checks.newPassword,
    });
    setFieldErrors(errors);
    setMessage('');
    if (Object.keys(errors).length > 0) return;

    setPending(true);
    try {
      const created = await register(values);
      navigate({
        href: safeRedirectPath(location.state?.from) ?? homePathFor(created),
        replace: true,
      });
    } catch (error) {
      const result = formErrorsFrom(error);
      setFieldErrors(result.fieldErrors);
      setMessage(result.message);
      setPending(false);
    }
  }

  return (
    <CustomerAuthLayout
      title="Create your account"
      description="Join RentFlow and start renting for your events."
      embedded
      switchTo={{
        prompt: 'Already have an account?',
        label: 'Sign in',
        to: '/login',
        state: location.state,
      }}
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <FormMessage>{message}</FormMessage>
        <TextField
          label="Full name"
          icon={UserRound}
          name="fullName"
          autoComplete="name"
          value={values.fullName}
          onChange={update('fullName')}
          error={fieldErrors.fullName}
          required
        />
        <TextField
          label="Email"
          icon={Mail}
          type="email"
          name="email"
          autoComplete="email"
          value={values.email}
          onChange={update('email')}
          error={fieldErrors.email}
          required
        />
        <PasswordField
          icon={LockKeyhole}
          name="password"
          autoComplete="new-password"
          hint="At least 8 characters."
          value={values.password}
          onChange={update('password')}
          error={fieldErrors.password}
          required
        />
        <SubmitButton pending={pending} pendingLabel="Creating account…">
          Create account
        </SubmitButton>
      </form>
      <GoogleButton
        label="Sign up with Google"
        returnTo={safeRedirectPath(location.state?.from) ?? undefined}
      />
    </CustomerAuthLayout>
  );
}
