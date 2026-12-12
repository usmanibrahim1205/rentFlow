import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import AssistantEntry from '../assistant/AssistantEntry.jsx';

/**
 * "Chat with Flo" card for the account sidebar: a real entry point into the
 * existing assistant (same composer pre-fill as everywhere else), not a new
 * chat surface. Hidden for vendor accounts (AssistantEntry already does this).
 */
export default function AccountFloHelp({ className = '' }) {
  return (
    <div
      className={`rounded-2xl border border-line bg-sf-lime-soft p-4 ${className}`}
      data-surface="default"
    >
      <AssistantAvatar size="lg" state="welcome" />
      <p className="mt-2.5 text-sm font-bold text-ink">Need help with a rental?</p>
      <p className="mt-1 text-[0.8125rem] leading-relaxed text-ink-soft">
        Flo can help with pickup, returns, extensions and more.
      </p>
      <AssistantEntry
        variant="primary"
        context={{ intent: 'rental' }}
        prompt="What is the status of my reservations?"
        className="mt-3 w-full"
      >
        Chat with Flo
      </AssistantEntry>
    </div>
  );
}
