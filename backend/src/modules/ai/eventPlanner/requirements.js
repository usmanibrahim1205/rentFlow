import { z } from 'zod';
import { parseBudget, RENTAL_ONLY, UPFRONT } from '../budget.js';

/**
 * Event requirements (Batch D) — channel-independent.
 *
 * `eventRequirementsSchema` is the strict shape every channel (Ask RentFlow web
 * chat today, the Flo WhatsApp assistant in Batch E) passes to the planner.
 * `extractEventRequirements` reads requirements DETERMINISTICALLY from what the
 * customer actually wrote, oldest message first, so later corrections win. It
 * is used by the deterministic mock provider, by the planner's "was this really
 * stated?" checks, and is reusable by other channels. It never guesses: an
 * unclear date is reported as an issue, not resolved.
 */

export const VENUES = Object.freeze(['indoor', 'outdoor', 'both', 'unknown']);
export const BUDGET_BASES = Object.freeze(['rental', 'upfront', 'unclear']);

const label = (max) => z.string().trim().min(1).max(max);

export const eventRequirementsSchema = z.strictObject({
  eventType: z.string().trim().min(2).max(60),
  guestCount: z.number().int().min(1).max(100_000).optional(),
  venue: z.enum(VENUES).default('unknown'),
  budget: z
    .strictObject({
      amount: z.number().int().min(100).max(100_000_000),
      basis: z.enum(BUDGET_BASES).default('unclear'),
    })
    .optional(),
  existingEquipment: z.array(label(80)).max(8).default([]),
  preferences: z.array(label(120)).max(6).default([]),
});

// ---- vocabulary ------------------------------------------------------------------------------

const EVENT_TYPES = [
  [/\b(wedding|shaadi|shadi|mehndi|mehendi|nikah|walima|barat|baraat|valima)\b/i, 'wedding'],
  [/\b(birthday|bday|salgirah)\b/i, 'birthday'],
  [/\b(conference|seminar|summit|workshop|convention|symposium)\b/i, 'conference'],
  [/\b(concert|gig|live music|music night|qawwali)\b/i, 'concert'],
  [/\b(corporate|office|company|annual dinner|product launch|launch event)\b/i, 'corporate event'],
  [/\b(photo ?shoot|shoot|filming)\b/i, 'shoot'],
  [/\b(party|reception|gathering|get[- ]together|dinner)\b/i, 'party'],
  [/\b(event)\b/i, 'event'],
];

/** Equipment needs: canonical need → words that name it. Order = display priority. */
export const NEEDS = Object.freeze({
  camera: /\b(cameras?|photography|photographer|photos?|video(?:graphy)?|filming|camcorders?)\b/i,
  lighting: /\b(lights?|lighting|led panels?|spotlights?|uplights?)\b/i,
  audio: /\b(mics?|microphones?|audio|sound|speakers?|pa system|pa)\b/i,
  tripod: /\b(tripods?|stands?)\b/i,
  gimbal: /\b(gimbals?|stabili[sz]ers?)\b/i,
  drone: /\b(drones?|aerial)\b/i,
  projector: /\b(projectors?|projection|screens?)\b/i,
});

/** Typical needs when the customer named none (shown as optional suggestions). */
const DEFAULT_NEEDS = {
  wedding: ['camera', 'lighting', 'audio', 'tripod'],
  birthday: ['camera', 'lighting'],
  conference: ['audio', 'camera', 'tripod'],
  concert: ['lighting', 'audio', 'camera'],
  'corporate event': ['camera', 'audio', 'lighting'],
  shoot: ['camera', 'lighting', 'tripod'],
  party: ['lighting', 'audio'],
  event: ['camera', 'lighting', 'audio'],
};

const COUNT_WORDS = {
  camera: 'cameras?',
  lighting: 'lights?|led panels?|spotlights?',
  audio: 'mics?|microphones?|speakers?',
  tripod: 'tripods?',
  gimbal: 'gimbals?',
  drone: 'drones?',
  projector: 'projectors?|screens?',
};

const ISO_WITH_OFFSET = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[+-]\d{2}:\d{2}|Z)/g;
// "2026-12-20 10:00" / "2026-12-20T10:00" (no offset) → Pakistan time, the business time zone.
const LOCAL_DATETIME = /\b(\d{4}-\d{2}-\d{2})[ T](?:at\s+)?(\d{1,2}):(\d{2})\b(?![+-]\d{2}:|Z)/g;
const DATE_ONLY = /\b\d{4}-\d{2}-\d{2}\b/;
const RELATIVE_DATE =
  /\b(today|tonight|tomorrow|day after|weekend|next (?:week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}(?:st|nd|rd|th)?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|kal|parson)\b/i;
// "for 2 days", "for a day", "3 days", "2-day", "6 hours" (word numbers only after "for",
// so "Rs 8000 a day" is not a duration).
const DURATION =
  /\bfor\s+(an?|one|two|three|four|five|six|seven)\s*(days?|nights?|hours?|hrs?)\b|\b(\d{1,3})\s*[- ]?(days?|nights?|hours?|hrs?)\b/i;
const WORD_NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

const GUESTS =
  /\b(\d{1,3}(?:,\d{3})*|\d{1,6})\s*(?:\+\s*)?(?:guests?|people|persons?|attendees?|visitors?|log|mehman|participants?|audience)\b/i;
const EXISTING =
  /\b(?:we|i)\s+(?:already\s+)?(?:have|own|got)\s+(?:a |an |our own |my own |some )?([a-z][a-z0-9 -]{1,60}?)(?=[,.;!?]|\s+and\s+(?:we|i|need|want)|\s+(?:so|but)\b|$)/gi;
const EXCLUDE =
  /\b(?:remove|without|drop|skip|no need (?:for|of)|don'?t need|do not need|exclude)\s+(?:the\s+|any\s+)?([a-z ]{2,40}?)(?=[,.;!?]|\s+and\b|$)/gi;
const INDOOR = /\b(indoor|indoors|inside|hall|banquet|ballroom|auditorium|marquee|hotel)\b/i;
const OUTDOOR = /\b(outdoor|outdoors|outside|open[- ]air|garden|lawn|rooftop|beach|farmhouse)\b/i;
const PREFERENCE = /\b(?:prefer|preferably|i like|we like|must be|should be)\s+([^.,;!?]{3,100})/gi;

const BUDGET_WORDS = /budget|under|below|upto|up to|within|max|tak|se kam|بجٹ|تک/i;

const strip = (text) =>
  String(text ?? '')
    .replace(/<page_context[\s\S]*?<\/page_context>/g, ' ')
    .trim();

function needsIn(text) {
  return Object.entries(NEEDS)
    .filter(([, pattern]) => pattern.test(text))
    .map(([need]) => need);
}

function quantityFor(text, need) {
  const m = text.match(new RegExp(`\\b(\\d{1,2})\\s*(?:x\\s*)?(?:${COUNT_WORDS[need]})\\b`, 'i'));
  return m ? Number(m[1]) : null;
}

function addHours(date, hours) {
  return new Date(date.getTime() + hours * 3_600_000);
}

function datesIn(text) {
  const exact = [...text.matchAll(ISO_WITH_OFFSET)].map((m) => ({
    at: new Date(m[0]),
    index: m.index,
  }));
  for (const m of text.matchAll(LOCAL_DATETIME)) {
    const hh = String(m[2]).padStart(2, '0');
    if (Number(m[2]) > 23 || Number(m[3]) > 59) continue;
    exact.push({ at: new Date(`${m[1]}T${hh}:${m[3]}:00+05:00`), index: m.index });
  }
  return exact
    .filter((d) => !Number.isNaN(d.at.getTime()))
    .sort((a, b) => a.index - b.index)
    .map((d) => d.at);
}

function durationIn(text) {
  const m = text.match(DURATION);
  if (!m) return null;
  const raw = (m[1] ?? m[3]).toLowerCase();
  const n = WORD_NUMBERS[raw] ?? Number(raw);
  if (!Number.isFinite(n) || n < 1) return null;
  const unit = (m[2] ?? m[4]).toLowerCase();
  return unit.startsWith('h') ? n : n * 24;
}

/**
 * Requirements from the customer's own messages (oldest first). Returns:
 *   eventType, guestCount, venue, budget, startAt, endAt, durationHours,
 *   dateIssue: null | 'relative' (vague date) | 'time_missing' | 'duration_missing' | 'missing',
 *   needs: [{ need, quantity, explicit }], excluded, existingEquipment, preferences
 */
export function extractEventRequirements(texts) {
  const out = {
    eventType: null,
    guestCount: null,
    venue: 'unknown',
    budget: null,
    startAt: null,
    endAt: null,
    durationHours: null,
    dateIssue: 'missing',
    needs: [],
    excluded: [],
    existingEquipment: [],
    preferences: [],
  };
  const explicit = new Map(); // need → quantity|null
  const excluded = new Set();
  for (const raw of (texts ?? []).map(strip).filter(Boolean)) {
    const text = raw.toLowerCase();
    const type = EVENT_TYPES.find(([pattern]) => pattern.test(text));
    if (type && (type[1] !== 'event' || !out.eventType)) out.eventType = type[1];

    const guests = text.match(GUESTS);
    if (guests) out.guestCount = Number(guests[1].replace(/,/g, ''));

    const indoor = INDOOR.test(text);
    const outdoor = OUTDOOR.test(text);
    if (indoor || outdoor) out.venue = indoor && outdoor ? 'both' : indoor ? 'indoor' : 'outdoor';

    // The budget is read from the sentence that states it (not from "150 guests").
    const budget = raw
      .split(/[.!?;\n]/)
      .filter((sentence) => BUDGET_WORDS.test(sentence))
      .map(parseBudget)
      .find(Boolean);
    if (budget) out.budget = { amount: budget.amount, basis: budget.basis, per: budget.per };
    else if (out.budget && (RENTAL_ONLY.test(raw) || UPFRONT.test(raw))) {
      // A reply such as "rental only" or "including the deposit" clarifies the basis.
      out.budget = { ...out.budget, basis: RENTAL_ONLY.test(raw) ? 'rental' : 'upfront' };
    }

    // Removals first, so "no lights" is not read as a request for lights.
    let rest = text;
    for (const m of text.matchAll(EXCLUDE)) {
      for (const need of needsIn(m[1])) {
        excluded.add(need);
        explicit.delete(need);
      }
      rest = rest.replace(m[0], ' ');
    }
    for (const m of text.matchAll(EXISTING)) {
      out.existingEquipment.push(m[1].trim());
      for (const need of needsIn(m[1])) {
        excluded.add(need);
        explicit.delete(need);
      }
      rest = rest.replace(m[0], ' ');
    }
    for (const need of needsIn(rest)) {
      excluded.delete(need);
      explicit.set(need, quantityFor(rest, need) ?? explicit.get(need) ?? null);
    }

    for (const m of raw.matchAll(PREFERENCE)) out.preferences.push(m[1].trim());

    // Dates: an exact date-time in this message replaces the previous one; a duration
    // alone (a correction such as "make it 3 days") keeps the start.
    const dates = datesIn(raw);
    const duration = durationIn(text);
    if (dates.length) {
      out.startAt = dates[0];
      if (dates.length >= 2 && dates[1] > dates[0]) {
        out.endAt = dates[1];
        out.durationHours = null;
      } else if (duration) {
        out.durationHours = duration;
        out.endAt = null;
      } else if (out.durationHours) {
        out.endAt = null; // keep the earlier duration from the new start
      } else {
        out.endAt = null;
      }
      out.dateIssue = null;
    } else if (duration && out.startAt) {
      out.durationHours = duration;
      out.endAt = null;
    } else if (duration) {
      out.durationHours = duration;
    } else if (DATE_ONLY.test(raw)) {
      out.dateIssue = 'time_missing';
    } else if (RELATIVE_DATE.test(raw)) {
      out.dateIssue = 'relative';
    }
  }
  if (out.startAt && !out.endAt && out.durationHours) {
    out.endAt = addHours(out.startAt, out.durationHours);
  }
  if (out.startAt && !out.endAt) out.dateIssue = 'duration_missing';
  else if (out.startAt && out.endAt) out.dateIssue = null;

  out.excluded = [...excluded];
  const named = [...explicit.entries()].map(([need, quantity]) => ({
    need,
    quantity,
    explicit: true,
  }));
  const defaults = named.length
    ? []
    : (DEFAULT_NEEDS[out.eventType] ?? [])
        .filter((need) => !excluded.has(need))
        .map((need) => ({ need, quantity: null, explicit: false }));
  out.needs = [...named, ...defaults].slice(0, 6);
  out.existingEquipment = [...new Set(out.existingEquipment)].slice(0, 8);
  out.preferences = [...new Set(out.preferences)].slice(0, 6);
  return out;
}

/** Numbers the customer actually wrote (digits; "8k"/"8 thousand" scaled; budgets parsed). */
export function statedNumbers(texts) {
  const found = new Set();
  for (const raw of (texts ?? []).map(strip)) {
    const value = raw.replace(/[۰-۹٠-٩]/g, (d) =>
      String((d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)) % 10),
    );
    for (const m of value.matchAll(
      /(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|hazar|hazaar|lakh|lac)?\b/gi,
    )) {
      const n = Number(m[1].replace(/,/g, ''));
      if (!Number.isFinite(n)) continue;
      const unit = (m[2] ?? '').toLowerCase();
      const scaled = unit.startsWith('l') ? n * 100_000 : unit ? n * 1000 : n;
      found.add(Math.round(scaled));
    }
    const budget = parseBudget(raw);
    if (budget) found.add(budget.amount);
  }
  return found;
}

/**
 * Whether the customer's words mention an event at all (wedding, birthday, conference, …,
 * or "event"). Broader than looksLikeEventPlanning, but a plain "shoot" does not count: it
 * only decides whether the event tools are worth declaring to the provider this round
 * (declarations are re-sent every round).
 */
export function mentionsEvent(text) {
  const t = strip(text).toLowerCase();
  return (
    EVENT_TYPES.some(([pattern, type]) => type !== 'shoot' && pattern.test(t)) ||
    /\bevents?\b/.test(t)
  );
}

/** True when the text looks like an event-planning request (used by the mock provider). */
export function looksLikeEventPlanning(text) {
  const t = strip(text).toLowerCase();
  const eventWord =
    EVENT_TYPES.slice(0, 7).some(([pattern]) => pattern.test(t)) || /\bevent\b/.test(t);
  return (
    eventWord &&
    /\b(plan|planning|planner|organi[sz]e|organi[sz]ing|arrange|arranging|hosting|throwing|setup for|set up for)\b/.test(
      t,
    )
  );
}
