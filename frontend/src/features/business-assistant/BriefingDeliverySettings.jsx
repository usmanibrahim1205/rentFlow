import { useState } from 'react';
import { buttonClass, inputStyles } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import { businessAiApi } from './businessAi.api.js';

/**
 * Batch AI-4 — daily WhatsApp briefing delivery: on/off, one explicitly chosen staff
 * recipient (WhatsApp-verified phone required) and the delivery time (Pakistan time). Sent
 * through the existing n8n delivery (quiet hours, pacing and audience rules still apply).
 */
export default function BriefingDeliverySettings() {
  const resource = useResource(
    (signal) => businessAiApi.briefingDelivery({ signal }),
    'briefing-delivery',
  );
  if (!resource.data)
    return (
      <p role="status" className="mt-3 text-xs text-muted">
        {resource.status === 'error' ? 'Delivery settings could not be loaded.' : 'Loading…'}
      </p>
    );
  return (
    <DeliveryForm
      data={resource.data}
      onSaved={(settings) => resource.setData({ ...resource.data, settings })}
      onStale={resource.reload}
    />
  );
}

function DeliveryForm({ data, onSaved, onStale }) {
  const [form, setForm] = useState({
    enabled: data.settings.enabled,
    recipientId: data.settings.recipientId ?? '',
    time: data.settings.time,
  });
  const [state, setState] = useState({ saving: false, message: null, error: null });

  async function save(event) {
    event.preventDefault();
    setState({ saving: true, message: null, error: null });
    try {
      const { settings } = await businessAiApi.updateBriefingDelivery({
        version: data.settings.version,
        enabled: form.enabled,
        recipientId: form.recipientId || null,
        time: form.time,
      });
      setState({ saving: false, message: 'Saved.', error: null });
      onSaved(settings);
    } catch (error) {
      setState({ saving: false, message: null, error: error?.message ?? 'Could not save.' });
      if (error?.code === 'SETTINGS_CHANGED') onStale();
    }
  }

  return (
    <form
      onSubmit={save}
      className="mt-3 space-y-3 rounded-2xl border border-line bg-ivory p-4"
      aria-label="Daily WhatsApp briefing"
      data-testid="briefing-delivery"
    >
      <label className="flex items-center gap-2 text-sm font-medium text-ink">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
        />
        Send the briefing on WhatsApp every day
      </label>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <label className="text-xs font-medium text-ink-soft">
          Recipient (staff)
          <select
            className={`mt-1 ${inputStyles}`}
            value={form.recipientId}
            onChange={(e) => setForm({ ...form, recipientId: e.target.value })}
          >
            <option value="">Choose a staff member</option>
            {data.recipients.map((r) => (
              <option key={r.id} value={r.id} disabled={!r.whatsappVerified}>
                {r.name}
                {r.phone ? ` · ${r.phone}` : ''}
                {r.whatsappVerified ? '' : ' (WhatsApp not verified)'}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium text-ink-soft">
          Time (PKT)
          <input
            type="time"
            className={`mt-1 ${inputStyles}`}
            value={form.time}
            onChange={(e) => setForm({ ...form, time: e.target.value })}
            required
          />
        </label>
      </div>
      <p className="text-xs leading-5 text-muted">
        Sent once a day through the shop’s WhatsApp delivery. Quiet hours, pacing and delivery
        controls still apply, so it may arrive later than the chosen time.
      </p>
      {data.history?.length > 0 && (
        <p className="text-xs text-muted">
          Last: {data.history[0].day} ·{' '}
          {data.history[0].status === 'accepted'
            ? 'Accepted by WhatsApp'
            : data.history[0].status}
          {data.history[0].reason ? ` (${data.history[0].reason})` : ''}
        </p>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" className={buttonClass('primary', 'sm')} disabled={state.saving}>
          {state.saving ? 'Saving…' : 'Save'}
        </button>
        {state.message && (
          <span role="status" className="text-xs text-success-ink">
            {state.message}
          </span>
        )}
        {state.error && (
          <span role="alert" className="text-xs text-danger-ink">
            {state.error}
          </span>
        )}
      </div>
    </form>
  );
}
