import Link from '../../components/ui/Link.jsx';
import { useAuth } from '../auth/AuthContext.js';
import { buttonClass } from '../../components/ui/styles.js';
import { assistantState } from './assistant.api.js';
import { useOpenAssistant } from './chat/AssistantChatContext.js';

const VARIANT_LOOKS = {
  // 40px tall below lg (touch); the 32px desktop chip above it.
  small: `${buttonClass('secondary', 'sm')} max-lg:min-h-10 max-lg:px-3 max-lg:text-[0.8125rem]`,
  secondary: buttonClass('secondary'),
  primary: buttonClass('primary'),
  // Unstyled: the caller supplies the whole look (storefront AI band).
  bare: '',
};

/**
 * Contextual entry point into the assistant. It only pre-fills the composer
 * (with page context such as slugs, dates or a reference): the customer
 * reviews and sends the message themselves. Hidden for staff accounts.
 * A plain click opens the floating chat on the current page; the link itself
 * still points at `/assistant` (new tab, no JavaScript, deep links).
 */
export default function AssistantEntry({
  prompt,
  context,
  children,
  variant = 'small',
  className = '',
  ...props
}) {
  const { user } = useAuth();
  const openAssistant = useOpenAssistant();
  if (user?.role === 'vendor') return null;
  return (
    <Link
      to="/assistant"
      state={assistantState(prompt, context)}
      className={`${VARIANT_LOOKS[variant] ?? ''} ${className}`.trim()}
      {...props}
      onClick={(event) => {
        props.onClick?.(event);
        openAssistant(event, { prompt, context });
      }}
    >
      {children}
    </Link>
  );
}
