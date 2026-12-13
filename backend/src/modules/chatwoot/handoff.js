import { op } from '../../utils/query.js';
import { FloHandoff } from './chatwoot.models.js';

/**
 * Human handoff for Flo (WhatsApp and the website).
 *
 * Triggers (decided by RentFlow, never by the model alone):
 *   customer_request  an explicit request for a person (English, Urdu, Roman Urdu)
 *   frustration       a SECOND sign that Flo is not helping (the first gets a normal answer,
 *                     i.e. a clarification), within the customer's recent messages
 *   unresolved        Flo suggested support escalation on two consecutive answers, or the
 *                     customer accepted Flo's offer to bring in the team
 *   agent_takeover    a person replied in Chatwoot without a request (they took over)
 *   command           the HUMAN command on WhatsApp
 * While a handoff is active Flo does not answer that conversation; messages are still recorded
 * and mirrored. It ends when the conversation is resolved or handed back (marked Pending) in
 * Chatwoot, or automatically when the pause runs out — FLO_HANDOFF_PAUSE_MINUTES after the
 * request, extended to FLO_HANDOFF_HUMAN_WINDOW_MINUTES after a person's latest reply, so the
 * automatic return never interrupts a person who is handling the chat.
 */

const norm = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '') // Urdu diacritics
    .replace(/[^\p{L}\p{N}\s'?]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const PERSON =
  '(?:a |an |the |some |any |your )?(?:real |actual |live )?(?:human(?: being| agent)?|person|people|agent|operator|admin(?:istrator)?|representative|rep|staff(?: member)?|someone|somebody|team(?: member)?|support(?: team| staff| agent)?|customer (?:care|service|support)|manager|owner|shopkeeper)';
const EN_PATTERNS = [
  new RegExp(`\\b(?:talk|speak|chat) (?:to|with) ${PERSON}\\b`),
  new RegExp(
    `\\b(?:connect|transfer|put|pass|forward|escalate) (?:me |this |my (?:chat|query|issue|request) )?(?:to|with|through to|over to) ${PERSON}\\b`,
  ),
  /\b(?:i (?:want|need|would like|wanna)|can i (?:get|have)|let me (?:talk|speak)|get me) (?:to (?:talk|speak) to )?(?:a |an |the )?(?:real |actual |live )?(?:human(?: being| agent)?|real person|representative|live agent|human support|support agent|someone from (?:your|the) team)\b/,
  /^(?:(?:a |the )?(?:human|real person|live agent|human agent|representative|customer (?:care|service|support))(?: please| pls| plz)?\??)$/,
  /\b(?:is there|are there) (?:a |any )?(?:human|real person|person|someone) (?:i can|to) (?:talk|speak|chat)\b/,
];
const RU_PERSON =
  '(?:insan|insaan|insane|banda|bande|banday|admin|administrator|operator|agent|staff|team|support|representative|manager|owner|malik|kisi)';
const RU_PATTERNS = [
  new RegExp(
    `\\b${RU_PERSON} (?:se|say|sy|sey) (?:baat|bat|baatcheet|rabta|contact|connect|milwa|milao)`,
  ),
  /\b(?:kisi|kis|koi) (?:insan|insaan|bande|banday|banda|admin|operator|agent|staff|real person|human|person) (?:se|say|sy|ko|ki|chahiye|chahye)/,
  /\b(?:insan|insaan|admin|operator|agent|human|staff|support team) (?:ko |se )?(?:bulao|bulayen|bulaein|connect karo|connect karein|connect kar do|transfer karo)/,
  /\b(?:baat|bat) (?:karwao|karwaen|karwa do|karwain|karao|karaen)\b/,
];
const UR_PATTERNS = [
  /(?:انسان|بندے|ایڈمن|آپریٹر|نمائندے|نمائندہ|عملے|ٹیم|سپورٹ|مینیجر|مالک|کسی)\s*(?:سے)\s*(?:بات|رابطہ|ملوا)/u,
  /کسی\s*(?:انسان|بندے|آپریٹر|نمائندے|ایڈمن)/u,
  /(?:بات)\s*(?:کروائیں|کرواؤ|کرا دیں|کروا دیں)/u,
];

/** An explicit request for a person (whole-message intent, not a passing mention). */
export function isHumanRequest(text) {
  const t = norm(text);
  if (!t || t.length > 400) return false;
  // Equipment questions that only mention a role ("camera operator", "do I need an operator?").
  if (/\b(?:camera|drone|sound|light(?:ing)?|crane|jib) operator\b/.test(t)) return false;
  return (
    EN_PATTERNS.some((r) => r.test(t)) ||
    RU_PATTERNS.some((r) => r.test(t)) ||
    UR_PATTERNS.some((r) => r.test(t))
  );
}

/** Signs that Flo is not helping. One alone is answered normally (Flo clarifies). */
export function isFrustrated(text) {
  const t = norm(text);
  return (
    /\b(?:you(?:'re| are)? (?:not|no) help(?:ing|ful)|(?:this|that|you)(?: is|'s|are)? (?:useless|not helpful|unhelpful|pointless)|you (?:don't|do not|dont) understand|not what i (?:asked|meant|want)|stop repeating|you keep (?:saying|repeating)|this (?:bot|ai) (?:is|isn't)|waste of (?:my )?time)\b/.test(
      t,
    ) ||
    /\b(?:aap|tum|ap) (?:samajh|samaj|smjh) (?:nahi|nahin|nai) (?:rahe|rahi|rhe|rhi|paa?)|\b(?:bekaar|bekar|faltu|fazool)\b|\bkoi (?:faida|fayda) nahi|\b(?:help|madad) nahi (?:ho|kar) (?:rahi|raha|rhi|rha)/.test(
      t,
    ) ||
    /(?:سمجھ نہیں رہے|بیکار|فضول|کوئی فائدہ نہیں|مدد نہیں ہو رہی)/u.test(String(text ?? ''))
  );
}

/** A short yes to Flo's offer to bring in the team. */
export function isAffirmative(text) {
  return /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?(?: please)?|please|please do|go ahead|haan(?: ji)?|han(?: ji)?|ji(?: haan| han)?|jee|zaroor|theek hai|ٹھیک ہے|جی(?: ہاں)?|ہاں|ضرور)[.!\s]*$/i.test(
    String(text ?? '').trim(),
  );
}

/** en | roman_ur | ur — script first, then common Roman Urdu words. */
export function detectLanguage(text, fallback = 'en') {
  const t = String(text ?? '');
  if (/\p{Script=Arabic}/u.test(t)) return 'ur';
  const words = norm(t).split(' ');
  const roman = new Set([
    'mujhe',
    'mjhe',
    'kisi',
    'se',
    'baat',
    'bat',
    'karni',
    'karna',
    'karo',
    'karwao',
    'karein',
    'hai',
    'hain',
    'nahi',
    'nahin',
    'kya',
    'aap',
    'ap',
    'chahiye',
    'mera',
    'meri',
    'mere',
    'insan',
    'insaan',
    'kar',
    'do',
    'dein',
    'kaise',
    'kitna',
    'kitne',
    'haan',
    'ji',
    'theek',
    'bhai',
    'yaar',
    'acha',
    'achha',
    'abhi',
    'koi',
    'ka',
    'ki',
    'ke',
    'ko',
    'main',
    'mein',
  ]);
  const hits = words.filter((w) => roman.has(w)).length;
  if (hits >= 2 || (hits === 1 && words.length <= 3 && !/^(?:do|main|ji)$/.test(words[0] ?? '')))
    return 'roman_ur';
  return words.some((w) => /^[a-z]+$/.test(w)) ? 'en' : fallback;
}

export const HANDOFF_COPY = Object.freeze({
  confirmed: {
    en: "I've forwarded your request to our support team. I'll be unavailable for the next hour so a team member can assist you. If you don't hear back, you can request support again once I'm available.",
    roman_ur:
      'Maine aap ki request hamari support team ko bhej di hai. Agle ek ghante tak mere jawab band rahenge taa ke team ka koi member aap ki madad kar sake. Agar jawab na mile to ek ghante baad aap dobara support maang sakte hain.',
    ur: 'میں نے آپ کی درخواست ہماری سپورٹ ٹیم کو بھیج دی ہے۔ اگلے ایک گھنٹے تک میرے جوابات بند رہیں گے تاکہ ٹیم کا کوئی رکن آپ کی مدد کر سکے۔ اگر جواب نہ ملے تو ایک گھنٹے بعد آپ دوبارہ سپورٹ کی درخواست کر سکتے ہیں۔',
  },
  failed: {
    en: "Sorry — I couldn't reach our support team just now. Please try again in a few minutes, or email support@rentflow.software.",
    roman_ur:
      'Maazrat — abhi support team tak request nahi pohanch saki. Thori der baad dobara koshish karein, ya support@rentflow.software par email karein.',
    ur: 'معذرت — ابھی سپورٹ ٹیم تک درخواست نہیں پہنچ سکی۔ تھوڑی دیر بعد دوبارہ کوشش کریں، یا support@rentflow.software پر ای میل کریں۔',
  },
  already: {
    en: 'Your request is already with our support team — a team member will reply here.',
    roman_ur:
      'Aap ki request pehle se hamari support team ke paas hai — team ka koi member yahin jawab dega.',
    ur: 'آپ کی درخواست پہلے سے ہماری سپورٹ ٹیم کے پاس ہے — ٹیم کا کوئی رکن یہیں جواب دے گا۔',
  },
  offer: {
    en: 'If you’d like someone from our team to help, just say so and I’ll connect you.',
    // Gender-neutral (Flo has no gender).
    roman_ur: 'Agar aap chahein to bata dein, main aap ko hamari team se connect kar doon.',
    ur: 'اگر آپ چاہیں تو بتا دیں، میں آپ کو ہماری ٹیم سے رابطہ کروا دوں۔',
  },
});

export const copy = (key, language) => HANDOFF_COPY[key][language] ?? HANDOFF_COPY[key].en;

const KARACHI = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});
export const karachiTime = (date) => `${KARACHI.format(date)} PKT`;

/**
 * Decides whether this customer turn should hand over. `history` is the recent conversation
 * (oldest first, {role, text, escalated}).
 */
export function handoffTrigger(text, history = []) {
  if (isHumanRequest(text))
    return { trigger: 'customer_request', reason: 'Customer asked for a person' };
  const recentUser = history.filter((h) => h.role === 'user').slice(-3);
  const lastAssistant = history.findLast((h) => h.role === 'assistant');
  if (isFrustrated(text) && recentUser.some((h) => isFrustrated(h.text))) {
    return { trigger: 'frustration', reason: 'Customer says Flo is not helping (repeatedly)' };
  }
  if (lastAssistant?.escalated && isAffirmative(text)) {
    return { trigger: 'unresolved', reason: 'Customer accepted the offer to bring in the team' };
  }
  return null;
}

// ---- persistent pause ------------------------------------------------------------------------

export function createHandoffStore({ env }) {
  const pauseMs = env.FLO_HANDOFF_PAUSE_MINUTES * 60_000;
  const humanMs = env.FLO_HANDOFF_HUMAN_WINDOW_MINUTES * 60_000;

  const effectiveUntil = (h) =>
    new Date(
      Math.max(
        new Date(h.pausedUntil).getTime(),
        h.lastHumanReplyAt ? new Date(h.lastHumanReplyAt).getTime() + humanMs : 0,
      ),
    );

  /** The active handoff of a stream, or null. An expired one is ended here (timeout). */
  async function active(stream, now = new Date(), { onExpired } = {}) {
    const h = await FloHandoff.findOne({ stream, status: 'active' }).lean();
    if (!h) return null;
    if (effectiveUntil(h) > now) return { ...h, until: effectiveUntil(h) };
    const ended = await end(stream, 'timeout', now);
    if (ended) await onExpired?.(ended);
    return null;
  }

  /** Starts a handoff; `{created:false, handoff}` when one is already active (no duplicate). */
  async function start(
    { stream, channel, trigger, reason, customer = null, conversationId = null },
    now = new Date(),
  ) {
    try {
      const doc = await FloHandoff.create({
        stream,
        channel,
        trigger,
        reason: String(reason ?? '').slice(0, 300),
        customer,
        conversationId,
        requestedAt: now,
        pausedUntil: new Date(now.getTime() + pauseMs),
      });
      return { created: true, handoff: doc.toObject() };
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return {
        created: false,
        handoff: await FloHandoff.findOne({ stream, status: 'active' }).lean(),
      };
    }
  }

  async function end(stream, by, now = new Date()) {
    return FloHandoff.findOneAndUpdate(
      { stream, status: 'active' },
      { $set: { status: 'ended', endedAt: now, endedBy: by } },
      { returnDocument: 'after' },
    ).lean();
  }

  /** A person replied: keeps Flo paused while they handle it (or starts a takeover pause). */
  async function humanReplied(
    { stream, channel, conversationId, takeover = true },
    now = new Date(),
  ) {
    const updated = await FloHandoff.findOneAndUpdate(
      { stream, status: 'active' },
      { $set: { lastHumanReplyAt: now } },
      { returnDocument: 'after' },
    ).lean();
    if (updated) return { created: false, handoff: updated };
    // A closing message on a resolved conversation: deliver it, but leave Flo running.
    if (!takeover) return { created: false, handoff: null };
    const started = await start(
      {
        stream,
        channel,
        trigger: 'agent_takeover',
        reason: 'A team member replied in Chatwoot',
        conversationId,
      },
      now,
    );
    await FloHandoff.updateOne({ _id: started.handoff._id }, { $set: { lastHumanReplyAt: now } });
    return started;
  }

  /** Handoffs whose pause has run out (for the sweep). */
  async function expired(now = new Date(), limit = 50) {
    const candidates = await FloHandoff.find({
      status: 'active',
      pausedUntil: op({ $lte: now }),
    })
      .limit(limit)
      .lean();
    return candidates.filter((h) => effectiveUntil(h) <= now);
  }

  const setAlert = (id, alert) => FloHandoff.updateOne({ _id: id }, { $set: { alert } });

  /** True the first time it is asked during an active handoff (one reminder per handoff). */
  const remindOnce = async (stream, now = new Date()) =>
    Boolean(
      await FloHandoff.findOneAndUpdate(
        { stream, status: 'active', reminderAt: null },
        { $set: { reminderAt: now } },
      ).lean(),
    );

  return { active, start, end, humanReplied, expired, effectiveUntil, setAlert, remindOnce };
}
