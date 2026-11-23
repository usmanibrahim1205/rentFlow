import { Link } from 'react-router';
import AuthCard from './AuthCard.jsx';
import LoginForm from './LoginForm.jsx';

export default function VendorLoginPage() {
  return (
    <AuthCard
      eyebrow="Vendor portal"
      title="Staff sign in"
      description="For RentFlow business staff. Staff accounts are issued by the business, not through public sign-up."
      footer={
        <p>
          Renting equipment?{' '}
          <Link to="/login" className="font-medium text-ink underline underline-offset-4">
            Customer sign in
          </Link>
        </p>
      }
    >
      <LoginForm portal="vendor" />
    </AuthCard>
  );
}
