/**
 * Batch E — normalisation of an inbound WAHA webhook event (Flo WhatsApp Assistant).
 *
 * `normalizeWahaEvent` is a PURE, self-contained function: RentFlow runs it on the raw
 * WAHA body (the authoritative check), and the n8n builder inlines the same source into
 * F1 as an early pre-filter (so n8n drops junk before calling RentFlow). It must not use
 * imports or closures.
 *
 * Only ordinary one-to-one text messages are accepted, from a phone-number chat id or (Batch F)
 * a WhatsApp privacy id (`…@lid`). A LID is kept as its own identity (`lid:<id>`): it is never
 * converted into, or matched with, a phone number.
 * Everything else is ignored with a reason (never an error the sender could observe):
 * the connected account's own messages, other events (including `message.any`, which
 * also carries our own messages), groups, broadcasts, status updates, channels, media, empty or malformed messages, stale or future-dated messages, and
 * sessions that are not allowlisted.
 */
export function normalizeWahaEvent(envelope, options) {
  const opts = options || {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const maxAgeMs = Number(opts.maxAgeMs) > 0 ? Number(opts.maxAgeMs) : 6 * 3600 * 1000;
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 1000;
  const sessions = Array.isArray(opts.sessions) ? opts.sessions : [];
  const ignore = (reason) => ({ ok: false, reason });

  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return ignore('MALFORMED');
  }
  if (envelope.event !== 'message') return ignore('UNSUPPORTED_EVENT');
  const session = typeof envelope.session === 'string' ? envelope.session : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(session)) return ignore('MALFORMED');
  if (!sessions.includes(session)) return ignore('SESSION_NOT_ALLOWED');

  const p = envelope.payload;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ignore('MALFORMED');
  const id =
    typeof p.id === 'string'
      ? p.id
      : p.id && typeof p.id._serialized === 'string'
        ? p.id._serialized
        : '';
  // Our own messages: the flag, or a WEBJS-style serialized id that starts with "true_".
  if (p.fromMe === true || /^true_/.test(id)) return ignore('OWN_MESSAGE');
  if (!/^[A-Za-z0-9_@.:-]{8,200}$/.test(id)) return ignore('MALFORMED');

  const from = typeof p.from === 'string' ? p.from.trim() : '';
  if (/@g\.us$/.test(from) || p.participant || (p._data && p._data.isGroupMsg)) {
    return ignore('GROUP_MESSAGE');
  }
  if (from === 'status@broadcast') return ignore('STATUS_UPDATE');
  if (/@broadcast$/.test(from) || p.broadcast === true || (p._data && p._data.broadcast)) {
    return ignore('BROADCAST');
  }
  if (/@newsletter$/.test(from)) return ignore('CHANNEL_MESSAGE');
  const lid = /^(\d{6,25})@lid$/.exec(from);
  const sender = lid ? null : /^([1-9]\d{7,14})@(c\.us|s\.whatsapp\.net)$/.exec(from);
  if (!sender && !lid) return ignore('UNSUPPORTED_SENDER');

  const dataType = p._data && typeof p._data.type === 'string' ? p._data.type : null;
  const type = typeof p.type === 'string' ? p.type : null;
  if (p.hasMedia === true || p.media) return ignore('UNSUPPORTED_TYPE');
  if ((dataType && dataType !== 'chat') || (type && type !== 'chat' && type !== 'text')) {
    return ignore('UNSUPPORTED_TYPE');
  }
  if (typeof p.body !== 'string') return ignore('UNSUPPORTED_TYPE');
  // eslint-disable-next-line no-control-regex -- strips control characters on purpose
  const cleaned = p.body.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!cleaned) return ignore('EMPTY');
  const text = cleaned.slice(0, maxChars);

  // WAHA gives seconds in the payload and milliseconds in the envelope.
  const rawTs = Number(p.timestamp);
  const providerTs = rawTs > 1e12 ? rawTs : rawTs * 1000;
  if (!Number.isFinite(providerTs) || providerTs <= 0) return ignore('MALFORMED');
  if (providerTs > now + 5 * 60 * 1000) return ignore('FUTURE_MESSAGE');
  if (now - providerTs > maxAgeMs) return ignore('STALE_MESSAGE');

  return {
    ok: true,
    message: {
      providerMessageId: id,
      eventId: typeof envelope.id === 'string' ? envelope.id.slice(0, 100) : null,
      session,
      chatId: lid ? `${lid[1]}@lid` : `${sender[1]}@c.us`,
      phone: lid ? null : `+${sender[1]}`,
      lid: lid ? lid[1] : null,
      // The address replies go to: the phone, or the LID itself (WAHA replies to `<id>@lid`).
      address: lid ? `lid:${lid[1]}` : `+${sender[1]}`,
      text,
      truncated: cleaned.length > text.length,
      providerTimestamp: new Date(providerTs).toISOString(),
    },
  };
}
