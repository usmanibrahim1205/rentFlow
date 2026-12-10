import { useLocation } from '@tanstack/react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import { safeRedirectPath } from '../../lib/forms.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import CustomerAuthLayout from './CustomerAuthLayout.jsx';
import GoogleButton from './google/GoogleButton.jsx';
import { googleErrorMessage } from './google/useGoogleSignIn.js';
import LoginForm from './LoginForm.jsx';

export default function CustomerLoginPage() {
  const location = useLocation();
  // Coming from the rental cart: say so, because the selection is restored.
  const fromCart = location.state?.from?.pathname === '/rental';
  const [params] = useUrlSearchParams();
  const googleError = googleErrorMessage(params.get('google_error'));
  return (
    <CustomerAuthLayout
      title="Sign in"
      description={
        fromCart
          ? 'Sign in to submit your reservation request. Your rental selection is kept.'
          : 'Sign in to your RentFlow account.'
      }
      switchTo={{
        prompt: 'New to RentFlow?',
        label: 'Create an account',
        to: '/register',
        state: location.state,
      }}
    >
      {googleError && (
        <div className="mb-5">
          <FormMessage>{googleError}</FormMessage>
        </div>
      )}
      <LoginForm portal="customer" revealPassword />
      <div className="mt-6">
        <GoogleButton returnTo={safeRedirectPath(location.state?.from) ?? undefined} />
      </div>
    </CustomerAuthLayout>
  );
}
