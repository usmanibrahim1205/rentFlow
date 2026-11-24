import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SubmitButton from '../../components/form/SubmitButton.jsx';
import TextField from '../../components/form/TextField.jsx';
import { checks, formErrorsFrom, safeRedirectPath, validateFields } from '../../lib/forms.js';
import AuthCard from './AuthCard.jsx';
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
  if (status === 'authenticated' && !pending) return <Navigate to={homePathFor(user)} replace />;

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
      navigate(safeRedirectPath(location.state?.from) ?? homePathFor(created), { replace: true });
    } catch (error) {
      const result = formErrorsFrom(error);
      setFieldErrors(result.fieldErrors);
      setMessage(result.message);
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Create your account"
      description="A customer account lets you manage your equipment rentals."
      footer={
        <p>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-ink underline underline-offset-4">
            Sign in
          </Link>
        </p>
      }
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-5">
        <FormMessage>{message}</FormMessage>
        <TextField
          label="Full name"
          name="fullName"
          autoComplete="name"
          value={values.fullName}
          onChange={update('fullName')}
          error={fieldErrors.fullName}
          required
        />
        <TextField
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          value={values.email}
          onChange={update('email')}
          error={fieldErrors.email}
          required
        />
        <TextField
          label="Password"
          type="password"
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
    </AuthCard>
  );
}
