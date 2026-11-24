import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { useAuth } from '../../features/auth/AuthContext.js';
import { useRentalCart } from '../../features/rental/RentalCartContext.js';

const linkClass = ({ isActive }) =>
  `text-sm ${isActive ? 'font-medium text-ink' : 'text-muted hover:text-ink'}`;

/** Link to the rental selection, with the number of selected items. */
function RentalLink() {
  const { count } = useRentalCart();
  return (
    <NavLink to="/rental" className={linkClass}>
      Rental
      {count > 0 && <span className="ml-1 rounded bg-ink px-1.5 text-xs text-paper">{count}</span>}
    </NavLink>
  );
}

/** Right-hand side of the header: sign-in links, or the signed-in user's controls. */
export default function AccountMenu() {
  const { status, user, logout } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  if (status === 'loading') return null;

  if (status !== 'authenticated') {
    return (
      <div className="flex items-center gap-3 whitespace-nowrap sm:gap-4">
        <RentalLink />
        <NavLink to="/login" className={linkClass}>
          Sign in
        </NavLink>
        <Link
          to="/register"
          className="hidden rounded-md border border-ink px-3 py-1.5 text-sm font-medium text-ink hover:bg-ink hover:text-paper sm:inline-flex"
        >
          Create account
        </Link>
      </div>
    );
  }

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
      {user.role === 'customer' && <RentalLink />}
      <NavLink to={accountPath} className={linkClass} title={user.email}>
        <span className="hidden sm:inline">{user.fullName}</span>
        <span className="sm:hidden">Account</span>
      </NavLink>
      <button
        type="button"
        onClick={handleSignOut}
        disabled={signingOut}
        className="text-sm text-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-60"
      >
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
  );
}
