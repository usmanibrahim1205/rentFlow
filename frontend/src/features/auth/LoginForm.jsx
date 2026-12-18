import { useState } from 'react';
import { LockKeyhole, Mail } from 'lucide-react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { linkTo, Redirect } from '../../lib/routing.js';
import FormMessage from '../../components/form/FormMessage.jsx';
import SubmitButton from '../../components/form/SubmitButton.jsx';
import PasswordField from '../../components/form/PasswordField.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Link from '../../components/ui/Link.jsx';
import { checks, formErrorsFrom, safeRedirectPath, validateFields } from '../../lib/forms.js';
import { homePathFor, useAuth } from './AuthContext.js';

/**
 * Email + password form shared by the customer and vendor sign-in pages.
 * `portal` tells the API which kind of account may sign in here; the server
 * decides the outcome from the account's stored role. `revealPassword` adds
 * the show/hide toggle (customer sign-in; vendor sign-in is unchanged in 9C).
 */
export default function LoginForm({ portal, revealPassword = false }) {
  const { status, user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [values, setValues] = useState({ email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const destination = safeRedirectPath(location.state?.from);

  if (status === 'loading') return <LoadingState label="Checking your session" />;
  if (status === 'authenticated' && !pending) {
    // The previous form can render while the router commits the post-login location.
    const loginPath = portal === 'vendor' ? '/vendor/login' : '/login';
    if (location.pathname.replace(/\/$/, '') !== loginPath) return null;
    const target = user.role === portal && destination ? destination : homePathFor(user);
    return <Redirect {...linkTo(target)} replace />;
  }

  const update = (field) => (event) => setValues((v) => ({ ...v, [field]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateFields(values, {
      email: checks.email,
      password: checks.required('Password'),
    });
    setFieldErrors(errors);
    setMessage('');
    if (Object.keys(errors).length > 0) return;

    setPending(true);
    try {
      const signedIn = await login({ ...values, portal });
      navigate({
        ...linkTo(destination ?? homePathFor(signedIn)),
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
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <FormMessage>{message}</FormMessage>
      <TextField
        label="Email"
        icon={portal === 'customer' ? Mail : undefined}
        type="email"
        name="email"
        autoComplete="email"
        value={values.email}
        onChange={update('email')}
        error={fieldErrors.email}
        required
      />
      {revealPassword ? (
        <PasswordField
          icon={portal === 'customer' ? LockKeyhole : undefined}
          name="password"
          autoComplete="current-password"
          value={values.password}
          onChange={update('password')}
          error={fieldErrors.password}
          required
        />
      ) : (
        <TextField
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          value={values.password}
          onChange={update('password')}
          error={fieldErrors.password}
          required
        />
      )}
      <p className="text-right text-sm">
        <Link
          {...linkTo(portal === 'vendor' ? '/forgot-password?portal=vendor' : '/forgot-password')}
          className="font-bold text-forest underline-offset-4 hover:underline"
        >
          Forgot your password?
        </Link>
      </p>
      <SubmitButton pending={pending} pendingLabel="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}
