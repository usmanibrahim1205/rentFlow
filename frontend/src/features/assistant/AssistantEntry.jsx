import Link from '../../components/ui/Link.jsx';
import { useAuth } from '../auth/AuthContext.js';
import { buttonClass } from '../../components/ui/styles.js';
import { assistantState } from './assistant.api.js';

const VARIANT_LOOKS = {
  small: buttonClass('secondary', 'sm'),
  secondary: buttonClass('secondary'),
  primary: buttonClass('primary'),
};

/**
 * Contextual entry point into the assistant. It only pre-fills the composer
 * (with page context such as slugs, dates or a reference): the customer
 * reviews and sends the message themselves. Hidden for staff accounts.
 */
export default function AssistantEntry({
  prompt,
  context,
  children,
  variant = 'small',
  className = '',
}) {
  const { user } = useAuth();
  if (user?.role === 'vendor') return null;
  return (
    <Link
      to="/assistant"
      state={assistantState(prompt, context)}
      className={`${VARIANT_LOOKS[variant]} ${className}`}
    >
      {children}
    </Link>
  );
}
