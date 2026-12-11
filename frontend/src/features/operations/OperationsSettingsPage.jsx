import { BellRing, Bot, CalendarClock, Info, Timer, UserRound } from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import ActionRow from '../../components/ui/ActionRow.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import SettingGroup from '../../components/ui/SettingGroup.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { formatPKR, parseRupees } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AiConfigPanel from '../vendor-ai/AiConfigPanel.jsx';
import AiUsagePanel from '../vendor-ai/AiUsagePanel.jsx';
import { operationsApi } from './operations.api.js';
import { useOperation } from './operations.utils.js';
import { OperationError } from './shared.jsx';

const fromSettings = (s) => ({
  turnaroundMinutes: String(s.turnaroundMinutes),
  graceMinutes: String(s.lateFee.graceMinutes),
  hourlyFeePerUnit: String(s.lateFee.hourlyFeePerUnit),
});

function SettingsForm({ settings, onSaved }) {
  const [form, setForm] = useState(() => fromSettings(settings));
  const [saved, setSaved] = useState(false);
  const op = useOperation();
  const set = (field) => (event) => {
    setSaved(false);
    setForm((f) => ({ ...f, [field]: event.target.value }));
  };
  const initial = fromSettings(settings);
  const dirty = Object.keys(initial).some((k) => initial[k] !== form[k]);

  return (
    <form
      aria-label="Operational settings"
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
      <SettingGroup
        icon={CalendarClock}
        legend="Availability"
        description="How much time a unit needs between two bookings."
      >
        <TextField
          label="Turnaround buffer (minutes)"
          hint="Kept free between bookings of the same unit for return, inspection and preparation. 0–1440 minutes."
          inputMode="numeric"
          value={form.turnaroundMinutes}
          onChange={set('turnaroundMinutes')}
        />
      </SettingGroup>
      <SettingGroup
        icon={Timer}
        legend="Late returns"
        description="When a late fee starts and how much it is."
      >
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
      </SettingGroup>
      <div className="space-y-3 border-t border-line px-4 py-4 sm:px-5">
        <Notice icon={Info}>
          Changes apply to reservations confirmed from now on. Existing reservations keep the policy
          recorded when they were confirmed, and finalised charges never change.
        </Notice>
        <OperationError error={op.error} />
        {saved && <FormMessage tone="success">Settings saved.</FormMessage>}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {dirty && (
            <p className="mr-auto text-[0.8125rem] font-medium text-warning-ink" role="status">
              Unsaved changes
            </p>
          )}
          <Button
            variant="ghost"
            disabled={!dirty || op.busy}
            onClick={() => {
              setSaved(false);
              setForm(initial);
            }}
          >
            Discard changes
          </Button>
          <Button type="submit" loading={op.busy}>
            Save settings
          </Button>
        </div>
      </div>
    </form>
  );
}

function PolicyHistory({ history }) {
  return (
    <Card aria-labelledby="history-heading" className="p-4 sm:p-5">
      <CardHeader
        id="history-heading"
        as="h3"
        title="Policy history"
        description="Each version stays attached to the reservations confirmed under it."
        className="mb-4"
      />
      {history.length === 0 ? (
        <p className="text-sm text-muted">Defaults — never changed.</p>
      ) : (
        <ol className="space-y-4 border-l border-line pl-4 text-sm">
          {history.map((h, index) => (
            <li key={h.version} className="relative">
              <span
                aria-hidden="true"
                className={`absolute top-1.5 -left-[1.3125rem] size-2 rounded-full ${
                  index === 0 ? 'bg-brand ring-1 ring-carbon' : 'bg-line-strong'
                }`}
              />
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">Version {h.version}</span>
                {index === 0 && <StatusBadge tone="accent">Latest change</StatusBadge>}
              </p>
              <p className="mt-0.5 text-ink-soft tabular-nums">
                {h.turnaroundMinutes} min buffer · {h.lateFee.graceMinutes} min grace ·{' '}
                {formatPKR(h.lateFee.hourlyFeePerUnit)}/h
              </p>
              <p className="text-xs text-muted tabular-nums">{formatDateTime(h.changedAt)}</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/** `/vendor/settings` — rental policy (with history), pointers, and AI provider status and usage. */
export default function OperationsSettingsPage() {
  const resource = useResource(
    (signal) => operationsApi.settings({ signal }).then((r) => r.settings),
    'operations-settings',
  );
  return (
    <div className="space-y-6 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Settings"
        description="Shop-wide rental policy and the state of connected services."
      />

      <section aria-labelledby="policy-heading" className="space-y-3">
        <div>
          <h2 id="policy-heading" className="text-base font-semibold text-ink">
            Rental policy
          </h2>
          <p className="text-[0.8125rem] text-muted">
            Used for availability and late fees on new confirmations.
            {resource.data && ` Current version: ${resource.data.version}.`}
          </p>
        </div>
        {resource.status === 'error' ? (
          <LoadError error={resource.error} onRetry={resource.reload} what="settings" />
        ) : !resource.data ? (
          <div aria-busy="true" className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <p role="status" className="sr-only">
              Loading settings…
            </p>
            <Skeleton className="h-80 w-full rounded-xl" />
            <Skeleton className="h-48 w-full rounded-xl" />
          </div>
        ) : (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <Card as="div">
              <SettingsForm settings={resource.data} onSaved={resource.setData} />
            </Card>
            <PolicyHistory history={resource.data.history} />
          </div>
        )}
      </section>

      <Card aria-labelledby="elsewhere-heading" className="p-4 sm:p-5">
        <CardHeader
          id="elsewhere-heading"
          title="Configured elsewhere"
          description="Kept in one place each, next to the work they affect."
          className="mb-2"
        />
        <ul className="divide-y divide-line">
          <ActionRow
            to="/vendor/automation?tab=reminders"
            label="Automation → Reminders"
            leading={<IconTile icon={BellRing} size="sm" />}
            title="Reminder timing and waitlist cooldown"
            description="Automation → Reminders"
          />
          <ActionRow
            to="/vendor/account"
            label="Profile"
            leading={<IconTile icon={UserRound} size="sm" />}
            title="Your name and account"
            description="Profile"
          />
        </ul>
      </Card>

      <section aria-labelledby="ai-heading" className="space-y-3">
        <div className="flex items-start gap-3">
          <IconTile icon={Bot} tone="info" size="sm" />
          <div>
            <h2 id="ai-heading" className="text-base font-semibold text-ink">
              AI providers and usage
            </h2>
            <p className="text-[0.8125rem] text-muted">
              The provider key and model, provider state and aggregate request counts — never
              prompts, customer conversations or full keys.
            </p>
          </div>
        </div>
        <AiConfigPanel />
        <AiUsagePanel />
      </section>
    </div>
  );
}
