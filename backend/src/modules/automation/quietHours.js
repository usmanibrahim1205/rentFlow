/**
 * WhatsApp quiet hours, evaluated in the configured time zone (Asia/Karachi,
 * which has no daylight saving time). Default 00:00–09:00; a window whose start is
 * after its end (e.g. 21:00–09:00) spans midnight. No message type is exempt.
 */
const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

function localMinutes(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/** { active, endsAt } for the quiet-hours settings at `now`. */
export function quietHoursState(settings, now = new Date()) {
  if (!settings?.enabled) return { active: false, endsAt: null };
  const start = toMinutes(settings.start);
  const end = toMinutes(settings.end);
  if (start === end) return { active: false, endsAt: null };
  const minute = localMinutes(now, settings.timezone ?? 'Asia/Karachi');
  const active = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  if (!active) return { active: false, endsAt: null };
  const untilEnd = (end - minute + 1440) % 1440;
  const floored = Math.floor(now.getTime() / 60_000) * 60_000;
  return { active: true, endsAt: new Date(floored + untilEnd * 60_000) };
}
