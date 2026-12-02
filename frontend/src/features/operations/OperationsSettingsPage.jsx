import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import SectionHeader from '../../components/ui/SectionHeader.jsx';
import { formatPKR, parseRupees } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AiUsagePanel from '../vendor-ai/AiUsagePanel.jsx';
import { operationsApi } from './operations.api.js';
import { useOperation } from './operations.utils.js';
import { OperationError } from './shared.jsx';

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
      className="max-w-xl space-y-6"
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
      <fieldset className="space-y-3">
        <legend className="type-label text-ink">Availability</legend>
        <TextField
          label="Turnaround buffer (minutes)"
          hint="Kept free between bookings of the same unit for return, inspection and preparation. 0–1440 minutes."
          inputMode="numeric"
          value={form.turnaroundMinutes}
          onChange={set('turnaroundMinutes')}
        />
      </fieldset>
      <fieldset className="space-y-3 border-t border-line pt-5">
        <legend className="type-label text-ink">Late returns</legend>
        <TextField
          label="Late-return grace period (minutes)"
          hint="No late fee within this time after the agreed return. 0–720 minutes."
          inputMode="numeric"
          value={form.graceMinutes}
          onChange={set('graceMinutes')}
        />
        <TextField
          label="Late fee per started hour, per unit (Rs)"
          hint="Whole rupees. Charged for each started hour after the grace period, per unit still out."
          inputMode="numeric"
          value={form.hourlyFeePerUnit}
          onChange={set('hourlyFeePerUnit')}
        />
      </fieldset>
      <p className="border-l-2 border-line-strong pl-3 type-caption text-ink-soft">
        Changes apply to reservations confirmed from now on. Existing reservations keep the policy
        recorded when they were confirmed, and finalised charges never change.
      </p>
      <OperationError error={op.error} />
      {saved && <FormMessage tone="success">Settings saved.</FormMessage>}
      <Button type="submit" loading={op.busy}>
        Save settings
      </Button>
    </form>
  );
}

/** `/vendor/settings` — rental policy (with history), pointers, and AI provider status and usage. */
export default function OperationsSettingsPage() {
  const resource = useResource(
    (signal) => operationsApi.settings({ signal }).then((r) => r.settings),
    'operations-settings',
  );
  return (
    <div className="pb-12">
      <PageHeader
        title="Settings"
        meta={<span>Shop-wide rental policy and the state of connected services.</span>}
      />
      <section aria-labelledby="policy-heading">
        <SectionHeader
          id="policy-heading"
          title="Rental policy"
          rule={false}
          description="Used for availability and late fees on new confirmations."
        />
        {resource.status === 'error' ? (
          <LoadError error={resource.error} onRetry={resource.reload} what="settings" />
        ) : !resource.data ? (
          <LoadingState label="Loading settings" />
        ) : (
          <div className="grid gap-10 pt-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <SettingsForm settings={resource.data} onSaved={resource.setData} />
            <section aria-labelledby="history-heading">
              <h3 id="history-heading" className="type-label text-ink">
                Policy history
              </h3>
              <p className="mt-0.5 type-caption text-muted">
                Each version stays attached to the reservations confirmed under it.
              </p>
              <ol className="mt-3 space-y-3 border-l border-line pl-4 text-sm">
                {resource.data.history.map((h) => (
                  <li key={h.version}>
                    <p className="tabular-nums">
                      <span className="font-medium">v{h.version}</span> · {h.turnaroundMinutes} min
                      buffer · {h.lateFee.graceMinutes} min grace ·{' '}
                      {formatPKR(h.lateFee.hourlyFeePerUnit)}/h
                    </p>
                    <p className="type-caption text-muted">{formatDateTime(h.changedAt)}</p>
                  </li>
                ))}
                {resource.data.history.length === 0 && (
                  <li className="text-muted">Defaults — never changed.</li>
                )}
              </ol>
            </section>
          </div>
        )}
      </section>

      <section aria-labelledby="elsewhere-heading" className="pt-10">
        <SectionHeader
          id="elsewhere-heading"
          title="Configured elsewhere"
          description="Kept in one place each, next to the work they affect."
        />
        <ul className="divide-y divide-line border-y border-line text-sm">
          <li className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>Reminder timing and waitlist cooldown</span>
            <Link
              {...linkTo('/vendor/automation?tab=reminders')}
              className="underline underline-offset-4"
            >
              Automation → Reminders
            </Link>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>Your name and account</span>
            <Link to="/vendor/account" className="underline underline-offset-4">
              Profile
            </Link>
          </li>
        </ul>
      </section>

      <section aria-labelledby="ai-heading" className="pt-10">
        <SectionHeader
          id="ai-heading"
          title="AI providers and usage"
          description="Provider state and aggregate request counts only — no prompts, customer conversations or keys."
        />
        <AiUsagePanel />
      </section>
    </div>
  );
}
