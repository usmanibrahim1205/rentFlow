import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { formatPKR, parseRupees } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError } from './shared.jsx';
import { useOperation } from './operations.utils.js';

function SettingsForm({ settings, onSaved }) {
  const [form, setForm] = useState({
    turnaroundMinutes: String(settings.turnaroundMinutes),
    graceMinutes: String(settings.lateFee.graceMinutes),
    hourlyFeePerUnit: String(settings.lateFee.hourlyFeePerUnit),
  });
  const [saved, setSaved] = useState(false);
  const op = useOperation();
  const set = (field) => (event) => {
    setSaved(false);
    setForm((f) => ({ ...f, [field]: event.target.value }));
  };

  return (
    <form
      aria-label="Operational settings"
      className="max-w-xl space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await op.run(() =>
          operationsApi.saveSettings({
            version: settings.version,
            turnaroundMinutes: parseRupees(form.turnaroundMinutes) ?? -1,
            lateFee: {
              graceMinutes: parseRupees(form.graceMinutes) ?? -1,
              hourlyFeePerUnit: parseRupees(form.hourlyFeePerUnit) ?? -1,
            },
          }),
        );
        if (result) {
          setSaved(true);
          onSaved(result.settings);
        }
      }}
    >
      <TextField
        label="Turnaround buffer (minutes)"
        hint="Kept free between bookings of the same unit for return, inspection and preparation."
        inputMode="numeric"
        value={form.turnaroundMinutes}
        onChange={set('turnaroundMinutes')}
      />
      <TextField
        label="Late-return grace period (minutes)"
        inputMode="numeric"
        value={form.graceMinutes}
        onChange={set('graceMinutes')}
      />
      <TextField
        label="Late fee per started hour, per unit (Rs)"
        inputMode="numeric"
        value={form.hourlyFeePerUnit}
        onChange={set('hourlyFeePerUnit')}
      />
      <p className="text-xs text-muted">
        Changes apply to reservations confirmed from now on. Existing reservations keep the policy
        recorded when they were confirmed.
      </p>
      <OperationError error={op.error} />
      {saved && <FormMessage tone="success">Settings saved.</FormMessage>}
      <button type="submit" className={buttonStyles.primary} disabled={op.busy}>
        Save settings
      </button>
    </form>
  );
}

/** `/vendor/settings` — turnaround buffer and late-fee policy, with change history. */
export default function OperationsSettingsPage() {
  const resource = useResource(
    (signal) => operationsApi.settings({ signal }).then((r) => r.settings),
    'operations-settings',
  );
  return (
    <div className="pb-12">
      <PageHeader title="Operational settings" />
      {resource.status === 'error' ? (
        <LoadError error={resource.error} onRetry={resource.reload} what="settings" />
      ) : !resource.data ? (
        <LoadingState label="Loading settings" />
      ) : (
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <SettingsForm settings={resource.data} onSaved={resource.setData} />
          <section>
            <h2 className="text-base font-semibold">History</h2>
            <ol className="mt-3 space-y-2 border-l border-line pl-4 text-sm">
              {resource.data.history.map((h) => (
                <li key={h.version}>
                  <p>
                    v{h.version}: {h.turnaroundMinutes} min buffer · {h.lateFee.graceMinutes} min
                    grace · {formatPKR(h.lateFee.hourlyFeePerUnit)}/h
                  </p>
                  <p className="text-xs text-muted">{formatDateTime(h.changedAt)}</p>
                </li>
              ))}
              {resource.data.history.length === 0 && (
                <li className="text-muted">Defaults — never changed.</li>
              )}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}
