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
import { notificationsApi } from './notifications.api.js';

function Toggle({ label, hint, checked, onChange, disabled }) {
  return (
    <label className={`flex items-start gap-3 text-sm ${disabled ? 'opacity-60' : ''}`}>
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <span className="font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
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
      <p className="flex items-center gap-2 text-sm">
        <StatusBadge tone="positive">Confirmed</StatusBadge>
        <span className="text-muted">
          {saved.phoneVerifiedAt ? `Confirmed on ${formatDateTime(saved.phoneVerifiedAt)}.` : ''}
        </span>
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
    <div className="space-y-3 rounded-md border border-line p-4" aria-label="Confirm your number">
      <p className="flex items-center gap-2 text-sm">
        <StatusBadge tone="warning">Not confirmed</StatusBadge>
        <span className="text-muted">WhatsApp messages start once you confirm this number.</span>
      </p>
      <FormMessage tone={message.tone}>{message.text}</FormMessage>
      {sent && (
        <div className="flex flex-wrap items-end gap-3">
          <TextField
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              // Enter confirms the code instead of submitting the preferences form.
              if (e.key === 'Enter') {
                e.preventDefault();
                if (code.length === 6) confirm(e);
              }
            }}
          />
          <button
            type="button"
            className={buttonClass('primary')}
            disabled={busy !== '' || code.length !== 6}
            onClick={confirm}
          >
            {busy === 'verify' ? 'Checking…' : 'Confirm number'}
          </button>
        </div>
      )}
      <button
        type="button"
        className={buttonClass(sent ? 'secondary' : 'primary')}
        disabled={busy !== ''}
        onClick={send}
      >
        {busy === 'send' ? 'Sending…' : sent ? 'Send a new code' : 'Send code on WhatsApp'}
      </button>
    </div>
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
    <details className="text-sm">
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

function PreferencesForm({ initial, onSaved }) {
  const [saved, setSaved] = useState(initial);
  const [version, setVersion] = useState(0);
  const [phone, setPhone] = useState(initial.phone ?? '');
  const [prefs, setPrefs] = useState(initial.notificationPreferences);
  const [state, setState] = useState({
    pending: false,
    message: '',
    tone: 'error',
    fieldErrors: {},
  });
  const set = (key) => (value) => setPrefs((p) => ({ ...p, [key]: value }));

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
      setSaved(preferences);
      setVersion((v) => v + 1);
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

  return (
    <form aria-label="Notification preferences" noValidate onSubmit={save} className="space-y-5">
      <FormMessage tone={state.tone}>{state.message}</FormMessage>
      <p className="text-sm text-ink-soft">
        Essential updates about your reservations and account (confirmations, changes, charges)
        always appear in your RentFlow notifications.
      </p>
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">Email</legend>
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
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">In the app</legend>
        <Toggle
          label="Show reminders in my notifications"
          checked={prefs.inAppReminders}
          onChange={set('inAppReminders')}
        />
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">WhatsApp (optional)</legend>
        <TextField
          label="Mobile number"
          inputMode="tel"
          autoComplete="tel"
          placeholder="03001234567"
          hint="Pakistani mobile (03xx…) or international format (+…)."
          value={phone}
          error={state.fieldErrors.phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        {saved.phone && phone.trim() !== '' && (
          <PhoneVerification
            saved={saved}
            onVerified={(preferences) => {
              setSaved(preferences);
              setVersion((v) => v + 1);
              onSaved(preferences);
            }}
          />
        )}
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
        <ConsentHistory version={version} />
      </fieldset>
      <button type="submit" className={buttonClass('primary')} disabled={state.pending}>
        {state.pending ? 'Saving…' : 'Save preferences'}
      </button>
    </form>
  );
}

/** Notification preferences on the profile page. */
export default function PreferencesSection() {
  const resource = useResource(
    (signal) => notificationsApi.preferences({ signal }).then((r) => r.preferences),
    'preferences',
  );
  return (
    <section className="border-t border-line py-8" aria-labelledby="prefs-heading">
      <h2 id="prefs-heading" className="type-section">
        Notifications
      </h2>
      <div className="mt-4">
        {resource.status === 'error' ? (
          <LoadError error={resource.error} onRetry={resource.reload} what="your preferences" />
        ) : !resource.data ? (
          <LoadingState label="Loading preferences" />
        ) : (
          <PreferencesForm initial={resource.data} onSaved={resource.setData} />
        )}
      </div>
    </section>
  );
}
