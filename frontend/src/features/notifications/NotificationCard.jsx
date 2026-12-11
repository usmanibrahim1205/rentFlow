import {
  AlarmClock,
  ArrowRight,
  Banknote,
  Bell,
  CalendarCheck,
  CalendarX,
  Check,
  ClipboardCheck,
  LifeBuoy,
  ListChecks,
  PackageCheck,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { formatDateTime } from '../../lib/time.js';

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function ago(value) {
  const minutes = Math.round((new Date(value) - Date.now()) / 60000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, 'hour');
  return relative.format(Math.round(hours / 24), 'day');
}

const TONES = {
  default: 'bg-brand-soft text-primary',
  attention: 'bg-warning-soft text-warning-ink',
  problem: 'bg-danger-soft text-danger-ink',
  done: 'bg-success-soft text-success-ink',
};

// Icon and tone from the notification's event type (automation EVENT_TYPES).
// Unknown or missing types fall back to a neutral bell.
const RULES = [
  [/failed|failures|overdue|rejected/, TriangleAlert, 'problem'],
  [/cancelled|expired|missed_pickup|affected/, CalendarX, 'attention'],
  [/^reminder\./, AlarmClock, 'attention'],
  [/^reservation\.confirmed|rental\.ready/, CalendarCheck, 'done'],
  [/^reservation\./, CalendarCheck, 'default'],
  [/returned|completed|checked_out/, PackageCheck, 'done'],
  [/^rental\./, PackageCheck, 'default'],
  [/^inspection\./, ClipboardCheck, 'done'],
  [/^maintenance\./, Wrench, 'default'],
  [/^(payment|charges|deposit)\./, Banknote, 'default'],
  [/^waitlist\./, ListChecks, 'done'],
  [/^support\./, LifeBuoy, 'default'],
];

function look(type = '') {
  const match = RULES.find(([pattern]) => pattern.test(type));
  return match ? { Icon: match[1], tone: match[2] } : { Icon: Bell, tone: 'default' };
}

/**
 * One notification as its own card: a type icon, the title (a link when the
 * notification points somewhere — opening it marks it read), the message,
 * when it arrived, and a Mark read action while unread. Uses role tokens, so
 * it fits both the storefront and the vendor portal.
 */
export default function NotificationCard({ notification: n, onMarkRead }) {
  const { Icon, tone } = look(n.type);
  return (
    <li
      data-testid="notification"
      data-read={n.read}
      className={`group relative flex gap-3 rounded-lg border p-3.5 transition-[border-color,box-shadow,background-color] duration-200 sm:gap-4 sm:p-4 ${
        n.read
          ? 'border-line bg-surface/60'
          : 'border-line bg-surface shadow-card hover:shadow-card-hover'
      } ${n.link ? 'hover:border-line-strong/50' : ''}`}
    >
      <span
        aria-hidden="true"
        className={`relative inline-flex size-9 shrink-0 items-center justify-center rounded-md ${TONES[tone]} ${
          n.read ? 'opacity-70' : ''
        }`}
      >
        <Icon strokeWidth={1.8} className="size-[1.125rem]" />
        {!n.read && (
          <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-primary ring-2 ring-surface" />
        )}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p
            className={`text-sm leading-snug break-words ${n.read ? 'font-medium text-ink-soft' : 'font-semibold text-ink'}`}
          >
            {n.link ? (
              <Link
                {...linkTo(n.link)}
                className="rounded-xs after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none group-has-[a:focus-visible]:after:outline-2 group-has-[a:focus-visible]:after:outline-offset-2 group-has-[a:focus-visible]:after:outline-focus"
                onClick={() => !n.read && onMarkRead(n.id)}
              >
                {n.title}
              </Link>
            ) : (
              n.title
            )}
            {!n.read && <span className="sr-only"> (unread)</span>}
          </p>
          <time
            dateTime={n.createdAt}
            title={formatDateTime(n.createdAt)}
            className="shrink-0 pt-px text-xs whitespace-nowrap text-muted tabular-nums"
          >
            {ago(n.createdAt)}
          </time>
        </div>
        {n.message && (
          <p className="mt-1 text-sm leading-relaxed break-words text-ink-soft">{n.message}</p>
        )}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
          <span className="tabular-nums">{formatDateTime(n.createdAt)}</span>
          {n.entity?.reference && (
            <span className="rounded-xs bg-sunken px-1.5 py-0.5 font-medium text-ink-soft tabular-nums">
              {n.entity.reference}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            {n.link && (
              <span
                aria-hidden="true"
                className="inline-flex items-center gap-1 font-semibold text-primary"
              >
                Open
                <ArrowRight className="size-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
              </span>
            )}
            {!n.read && (
              <button
                type="button"
                onClick={() => onMarkRead(n.id)}
                aria-label={`Mark read: ${n.title}`}
                className="relative z-10 ml-2 inline-flex min-h-8 items-center gap-1 rounded-md px-2 font-semibold text-ink-soft transition-colors hover:bg-hover hover:text-ink"
              >
                <Check aria-hidden="true" className="size-3.5" />
                Mark read
              </button>
            )}
          </span>
        </div>
      </div>
    </li>
  );
}
