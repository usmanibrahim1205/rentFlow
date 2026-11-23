import { Link } from 'react-router';
import AuthCard from './AuthCard.jsx';
import LoginForm from './LoginForm.jsx';

export default function CustomerLoginPage() {
  return (
    <AuthCard
      title="Sign in"
      description="Sign in to your RentFlow account."
      footer={
        <p>
          New to RentFlow?{' '}
          <Link to="/register" className="font-medium text-ink underline underline-offset-4">
            Create an account
          </Link>
        </p>
      }
    >
      <LoginForm portal="customer" />
    </AuthCard>
  );
}
