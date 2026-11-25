import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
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

function PreferencesForm({ initial, onSaved }) {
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

  return (
    <form aria-label="Notification preferences" noValidate onSubmit={save} className="space-y-5">
      <FormMessage tone={state.tone}>{state.message}</FormMessage>
      <p className="text-sm text-ink-soft">
        Essential updates about your reservations and account (confirmations, changes, charges)
        always appear in your RentFlow notifications. We never send promotions.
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
        <Toggle
          label="Send me WhatsApp messages about my rentals"
          hint={
            prefs.whatsappOptIn && prefs.whatsappOptInAt
              ? `You agreed on ${formatDateTime(prefs.whatsappOptInAt)}. Untick to stop at any time.`
              : 'Off unless you turn it on. Requires a mobile number.'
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
      </fieldset>
      <button type="submit" className={buttonStyles.primary} disabled={state.pending}>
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
    <section className="mt-12 border-t border-line pt-8" aria-labelledby="prefs-heading">
      <h2 id="prefs-heading" className="text-lg font-semibold">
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
