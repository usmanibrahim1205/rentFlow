import { useLocation } from '@tanstack/react-router';
import CustomerAuthLayout from './CustomerAuthLayout.jsx';
import LoginForm from './LoginForm.jsx';

export default function CustomerLoginPage() {
  const location = useLocation();
  // Coming from the rental cart: say so, because the selection is restored.
  const fromCart = location.state?.from?.pathname === '/rental';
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
      <LoginForm portal="customer" revealPassword />
    </CustomerAuthLayout>
  );
}
