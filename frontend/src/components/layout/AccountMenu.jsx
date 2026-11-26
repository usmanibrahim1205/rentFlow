import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { useAuth } from '../../features/auth/AuthContext.js';

const linkClass = ({ isActive }) =>
  `inline-flex min-h-10 items-center text-sm ${isActive ? 'font-medium text-ink' : 'text-muted hover:text-ink'}`;

/**
 * Vendor frame account controls (interim until the 9D vendor shell): the
 * signed-in user's profile link and sign-out. Customers use the customer
 * shell's account menu instead.
 */
export default function AccountMenu() {
  const { status, user, logout } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  if (status !== 'authenticated') return null;

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      setSigningOut(false);
      navigate('/', { replace: true });
    }
  }

  const accountPath = user.role === 'vendor' ? '/vendor/account' : '/account';

  return (
    <div className="flex items-center gap-3 whitespace-nowrap sm:gap-4">
      <NavLink to={accountPath} className={linkClass} title={user.email}>
        <span className="hidden sm:inline">{user.fullName}</span>
        <span className="sm:hidden">Account</span>
      </NavLink>
      <button
        type="button"
        onClick={handleSignOut}
        disabled={signingOut}
        className="min-h-10 text-sm text-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-60"
      >
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
  );
}
