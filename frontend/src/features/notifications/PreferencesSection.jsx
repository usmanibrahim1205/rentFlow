import {
  Bell,
  CheckCircle2,
  Clock,
  Mail,
  MessageCircle,
  Plus,
  Smartphone,
  SmartphoneNfc,
} from 'lucide-react';
import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import ProfileCard from '../account/ProfileCard.jsx';
import { PHONE_FIELD, usePreferences } from '../account/profileData.js';
import { notificationsApi } from './notifications.api.js';

/** One preference as a switch row (a native checkbox underneath, so it stays a form control). */
function Toggle({ label, hint, checked, onChange, disabled }) {
  return (
    <label
      className={`group flex items-start justify-between gap-4 py-3.5 text-sm ${
        disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'
      }`}
    >
      <span className="min-w-0">
        <span className="font-medium text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-5 text-muted">{hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className="relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full bg-line-strong/45 transition-colors duration-200 peer-checked:bg-forest peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-forest peer-checked:[&>span]:translate-x-5 group-hover:brightness-95"
      >
        <span className="ml-0.5 size-5 rounded-full bg-white shadow-[0_1px_2px_rgb(15_46_32/0.25)] transition-transform duration-200 ease-out" />
      </span>
    </label>
  );
}

/** "Try again in 45 seconds" from a 429 answer, else the server's message. */
function codeMessage(error) {
  const seconds = error?.details?.retryAfterSeconds;
  if (error?.status === 429 && seconds) {
    return seconds >= 120
      ? `You have asked several times. Try again in about ${Math.ceil(seconds / 60)} minutes.`
      : `Please wait ${seconds} seconds before asking for another code.`;
  }
  return formErrorsFrom(error).message;
}

/**
 * Milestone C: a saved number is confirmed with a 6-digit code sent to it on WhatsApp.
 * WhatsApp messages go only to a confirmed number.
 */
function PhoneVerification({ saved, onVerified }) {
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState({ tone: 'success', text: '' });

  if (saved.phoneVerified) {
    return (
      <p className="flex items-center gap-2 text-sm text-ink-soft">
        <CheckCircle2 aria-hidden="true" strokeWidth={2} className="size-4 text-success" />
        {saved.phoneVerifiedAt
          ? `Confirmed on ${formatDateTime(saved.phoneVerifiedAt)}.`
          : 'This number is confirmed.'}
      </p>
    );
  }

  async function send() {
    setBusy('send');
    setMessage({ tone: 'success', text: '' });
    try {
      await notificationsApi.requestPhoneCode();
      setSent(true);
      setMessage({
        tone: 'success',
        text: 'We sent a 6-digit code to this number on WhatsApp. It expires in 10 minutes.',
      });
    } catch (error) {
      setMessage({ tone: 'error', text: codeMessage(error) });
    } finally {
      setBusy('');
    }
  }

  async function confirm(event) {
    event.preventDefault();
    setBusy('verify');
    setMessage({ tone: 'success', text: '' });
    try {
      const { preferences } = await notificationsApi.verifyPhone(code.trim());
      setMessage({ tone: 'success', text: 'Your number is confirmed.' });
      onVerified(preferences);
    } catch (error) {
      const left = error?.details?.attemptsLeft;
      setMessage({
        tone: 'error',
        text: left
          ? `That code is not correct. ${left} ${left === 1 ? 'try' : 'tries'} left.`
          : codeMessage(error),
      });
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="space-y-3" aria-label="Confirm your number" role="group">
      <p className="text-sm text-ink-soft">WhatsApp messages start once you confirm this number.</p>
      <FormMessage tone={message.tone}>{message.text}</FormMessage>
      {sent && (
        <form
          noValidate
          className="rf-reveal flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            if (code.length === 6) confirm(e);
            else e.preventDefault();
          }}
        >
          <TextField
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button
            type="submit"
            className={buttonClass('primary')}
            disabled={busy !== '' || code.length !== 6}
          >
            {busy === 'verify' ? 'Checking…' : 'Confirm number'}
          </button>
        </form>
      )}
      <button
        type="button"
        className={buttonClass(sent ? 'secondary' : 'primary', 'sm')}
        disabled={busy !== ''}
        onClick={send}
      >
        <SmartphoneNfc aria-hidden="true" />
        {busy === 'send' ? 'Sending…' : sent ? 'Send a new code' : 'Send code on WhatsApp'}
      </button>
    </div>
  );
}

/** "21:00" → "9:00 pm" (the delivery window is shown in the customer's words). */
function clockTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Quiet hours hold WhatsApp rental updates; say so where consent is given. */
function QuietHoursNote({ quietHours }) {
  const zone = quietHours.timezone === 'Asia/Karachi' ? 'Pakistan time' : quietHours.timezone;
  return (
    <p className="mt-2 mb-1 flex gap-2 rounded-xl bg-sf-tint px-3 py-2.5 text-xs leading-5 text-ink-soft">
      <Clock
        aria-hidden="true"
        strokeWidth={1.75}
        className="mt-0.5 size-3.5 shrink-0 text-forest"
      />
      <span>
        WhatsApp rental updates are not sent between {clockTime(quietHours.start)} and{' '}
        {clockTime(quietHours.end)} ({zone}). An update raised during those hours arrives on
        WhatsApp when they end; e-mail and in-app notifications are not delayed.
      </span>
    </p>
  );
}

/** Milestone C: when WhatsApp consent was given or withdrawn, and number changes. */
function ConsentHistory({ version }) {
  const resource = useResource(
    (signal) => notificationsApi.consents({ signal }).then((r) => r.items),
    `consents-${version}`,
  );
  if (!resource.data || resource.data.length === 0) return null;
  return (
    <details className="border-t border-line py-3 text-sm">
      <summary className="cursor-pointer font-medium">Consent history</summary>
      <ul className="mt-2 space-y-1">
        {resource.data.map((item) => (
          <li key={item.id} className="flex flex-wrap justify-between gap-2">
            <span>{item.label}</span>
            <span className="text-muted">{formatDateTime(item.at)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const EDITABLE = [
  'emailUpdates',
  'emailReminders',
  'inAppReminders',
  'whatsappOptIn',
  'whatsappReminders',
  'whatsappMarketing',
];

function PreferencesForm({ saved, version, onSaved }) {
  const [phone, setPhone] = useState(saved.phone ?? '');
  const [prefs, setPrefs] = useState(saved.notificationPreferences);
  const [state, setState] = useState({
    pending: false,
    message: '',
    tone: 'error',
    fieldErrors: {},
  });
  const set = (key) => (value) => {
    setPrefs((p) => ({ ...p, [key]: value }));
    setState((s) => (s.tone === 'success' ? { ...s, message: '' } : s));
  };
  const dirty =
    (phone.trim() || null) !== (saved.phone ?? null) ||
    EDITABLE.some((key) => Boolean(prefs[key]) !== Boolean(saved.notificationPreferences?.[key]));

  async function save(event) {
    event.preventDefault();
    setState({ pending: true, message: '', tone: 'error', fieldErrors: {} });
    try {
      const { preferences } = await notificationsApi.savePreferences({
        phone: phone.trim() === '' ? null : phone,
        notificationPreferences: {
          emailUpdates: prefs.emailUpdates,
          emailReminders: prefs.emailReminders,
          inAppReminders: prefs.inAppReminders,
          whatsappOptIn: prefs.whatsappOptIn,
          whatsappReminders: prefs.whatsappReminders,
          whatsappMarketing: prefs.whatsappMarketing,
        },
      });
      setPhone(preferences.phone ?? '');
      setPrefs(preferences.notificationPreferences);
      setState({
        pending: false,
        message: 'Notification preferences saved.',
        tone: 'success',
        fieldErrors: {},
      });
      onSaved(preferences);
    } catch (error) {
      const result = formErrorsFrom(error);
      setState({
        pending: false,
        message: result.message,
        tone: 'error',
        fieldErrors: result.fieldErrors,
      });
    }
  }

  const group = 'rounded-xl border border-line px-4';
  const legend =
    'flex items-center gap-2 pt-3.5 text-[0.6875rem] font-bold tracking-[0.12em] text-muted uppercase';

  return (
    <form aria-label="Notification preferences" noValidate onSubmit={save} className="space-y-4">
      <p className="text-sm text-ink-soft">
        Essential updates about your reservations and account (confirmations, changes, charges)
        always appear in your RentFlow notifications.
      </p>
      <fieldset className={group}>
        <legend className="sr-only">Email</legend>
        <p aria-hidden="true" className={legend}>
          <Mail strokeWidth={1.75} className="size-3.5" /> Email
        </p>
        <div className="divide-y divide-line">
          <Toggle
            label="Reservation and rental updates"
            checked={prefs.emailUpdates}
            onChange={set('emailUpdates')}
          />
          <Toggle
            label="Reminders"
            hint="Pickup, return and payment reminders."
            checked={prefs.emailReminders}
            onChange={set('emailReminders')}
          />
        </div>
      </fieldset>
      <fieldset className={group}>
        <legend className="sr-only">In the app</legend>
        <p aria-hidden="true" className={legend}>
          <Bell strokeWidth={1.75} className="size-3.5" /> In the app
        </p>
        <Toggle
          label="Show reminders in my notifications"
          checked={prefs.inAppReminders}
          onChange={set('inAppReminders')}
        />
      </fieldset>
      <fieldset className={`${group} pb-1`}>
        <legend className="sr-only">WhatsApp (optional)</legend>
        <p aria-hidden="true" className={legend}>
          <MessageCircle strokeWidth={1.75} className="size-3.5" /> WhatsApp (optional)
        </p>
        <div className="pt-3 pb-1">
          <TextField
            {...{ [PHONE_FIELD]: true }}
            label="Mobile number"
            inputMode="tel"
            autoComplete="tel"
            placeholder="03001234567"
            hint="Pakistani mobile (03xx…) or international format (+…). A new number is confirmed with a WhatsApp code."
            value={phone}
            error={state.fieldErrors.phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <div className="divide-y divide-line">
          <Toggle
            label="Send me WhatsApp messages about my rentals"
            hint={
              prefs.whatsappOptIn && prefs.whatsappOptInAt
                ? `You agreed on ${formatDateTime(prefs.whatsappOptInAt)}. Untick to stop at any time.${
                    saved.phoneVerified ? '' : ' Messages start once your number is confirmed.'
                  }`
                : 'Off unless you turn it on. Requires a confirmed mobile number. A new number needs new consent.'
            }
            checked={prefs.whatsappOptIn}
            onChange={set('whatsappOptIn')}
          />
          <Toggle
            label="Include reminders on WhatsApp"
            checked={prefs.whatsappReminders}
            disabled={!prefs.whatsappOptIn}
            onChange={set('whatsappReminders')}
          />
          <Toggle
            label="Offers and news on WhatsApp"
            hint="A separate, optional choice. RentFlow sends no offers today; this only records your preference. Turning it off never affects rental updates."
            checked={Boolean(prefs.whatsappMarketing)}
            disabled={!prefs.whatsappOptIn}
            onChange={set('whatsappMarketing')}
          />
        </div>
        {saved.whatsappSchedule?.quietHours && (
          <QuietHoursNote quietHours={saved.whatsappSchedule.quietHours} />
        )}
        <ConsentHistory version={version} />
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
        <button
          type="submit"
          className={buttonClass('primary')}
          disabled={state.pending}
          aria-busy={state.pending || undefined}
        >
          {state.pending ? 'Saving…' : 'Save preferences'}
        </button>
        {state.message ? (
          <FormMessage tone={state.tone}>{state.message}</FormMessage>
        ) : dirty ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-ink">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
            Unsaved changes
          </span>
        ) : null}
      </div>
    </form>
  );
}

function focusPhoneField() {
  const field = document.querySelector(`[${PHONE_FIELD}]`);
  if (!field) return;
  field.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  field.focus({ preventScroll: true });
}

/** Phone verification (Milestone C) as its own profile card. */
export function PhoneVerificationCard({ preferences, ...props }) {
  const { resource, update } = preferences;
  const saved = resource.data;
  const status = !saved ? null : !saved.phone ? (
    <StatusBadge tone="neutral">No number</StatusBadge>
  ) : saved.phoneVerified ? (
    <StatusBadge tone="positive">Confirmed</StatusBadge>
  ) : (
    <StatusBadge tone="warning">Not confirmed</StatusBadge>
  );
  return (
    <ProfileCard
      icon={Smartphone}
      title="Phone verification"
      description="A confirmed mobile number lets RentFlow send you WhatsApp updates."
      status={status}
      {...props}
    >
      {resource.status === 'error' ? (
        <LoadError error={resource.error} onRetry={resource.reload} what="your phone number" />
      ) : !saved ? (
        <LoadingState label="Loading your number" />
      ) : !saved.phone ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-soft">You have not added a mobile number.</p>
          <button
            type="button"
            className={buttonClass('secondary', 'sm')}
            onClick={focusPhoneField}
          >
            <Plus aria-hidden="true" />
            Add a mobile number
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sunken/60 px-4 py-3">
            <p className="text-sm">
              <span className="block text-[0.8125rem] text-muted">Mobile number</span>
              <span className="font-medium tabular-nums text-ink">{saved.phone}</span>
            </p>
            <button type="button" className={buttonClass('ghost', 'sm')} onClick={focusPhoneField}>
              Change number
            </button>
          </div>
          <PhoneVerification saved={saved} onVerified={update} />
        </div>
      )}
    </ProfileCard>
  );
}

/** Notification preferences on the profile page, as their own card. */
export default function PreferencesSection({ preferences, ...props }) {
  const own = usePreferences();
  const { resource, version, update } = preferences ?? own;
  return (
    <ProfileCard
      icon={Bell}
      title="Communication preferences"
      description="Choose which updates RentFlow sends you, and where."
      {...props}
    >
      {resource.status === 'error' ? (
        <LoadError error={resource.error} onRetry={resource.reload} what="your preferences" />
      ) : !resource.data ? (
        <LoadingState label="Loading preferences" />
      ) : (
        <PreferencesForm saved={resource.data} version={version} onSaved={update} />
      )}
    </ProfileCard>
  );
}
