import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { Reservation } from '../reservations/reservation.model.js';
import { customerReservation } from '../reservations/serializers.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Conversational rental requests (Ask RentFlow).
 *
 * The AI model can only PREPARE a proposal: `prepareRentalRequest` quotes the
 * selection with the existing reservation service and stores the exact terms
 * here, bound to the signed-in customer (from the session) and conversation.
 * Nothing is reserved. Only the customer's explicit click calls `confirm`
 * (a normal CSRF-protected API request — never a model tool), which:
 *
 *   ownership (session customer) → proposal still open and unexpired →
 *   echoed quoteVersion equals the stored terms → fresh quote (availability +
 *   price) → unchanged? → reservations.create (the SAME service, validation,
 *   allocation, events and automation as the cart) with a server-generated
 *   idempotency key → proposal marked submitted with the real reference.
 *
 * Any change of items, quantities, dates or price produces a NEW proposal and
 * supersedes the old one, so a confirmation can never apply to terms the
 * customer did not see. Concurrent or repeated confirmations of one proposal
 * replay the same reservation (one idempotency key per proposal).
 */

export const PROPOSAL_TTL_MS = 15 * 60_000;
export const PROPOSAL_STATUSES = Object.freeze([
  'proposed', // waiting for the customer's confirmation
  'unavailable', // quoted, but not enough equipment for the period
  'submitted', // a reservation request was created
  'cancelled', // the customer declined it
  'superseded', // replaced by a newer proposal (terms changed)
  'expired', // not confirmed in time
  'failed', // the submission failed (see failure)
]);

const lineSchema = new mongoose.Schema(
  { equipment: { type: String, required: true }, quantity: { type: Number, required: true } },
  { _id: false },
);
const packageLineSchema = new mongoose.Schema(
  { package: { type: String, required: true }, quantity: { type: Number, required: true } },
  { _id: false },
);

const proposalSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    conversation: { type: ObjectId, ref: 'AiConversation', default: null },
    // Batch E: prepared in a WhatsApp conversation (confirmed only on the website).
    channel: { type: String, enum: ['web', 'whatsapp'], default: 'web' },
    waContact: { type: ObjectId, ref: 'WhatsappContact', default: undefined },
    status: { type: String, enum: PROPOSAL_STATUSES, default: 'proposed' },
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    items: { type: [lineSchema], default: [] },
    packages: { type: [packageLineSchema], default: [] },
    customerNotes: { type: String, maxlength: 300, default: '' },
    quoteVersion: { type: String, required: true },
    // The customer-facing quotation shown on the card (snapshot of the service output).
    quote: { type: Mixed, required: true },
    expiresAt: { type: Date, required: true },
    // Server-generated, one per proposal: never supplied by the model or the browser.
    idempotencyKey: { type: String, required: true },
    reservation: {
      type: new mongoose.Schema({ reference: String, status: String }, { _id: false }),
      default: null,
    },
    supersededBy: { type: ObjectId, default: null },
    failure: {
      type: new mongoose.Schema({ code: String, message: String }, { _id: false }),
      default: null,
    },
  },
  { timestamps: true },
);
proposalSchema.index({ customer: 1, conversation: 1, status: 1 });
// Proposals are working records: they disappear after 30 days (reservations stay).
proposalSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export const AiRentalProposal =
  mongoose.models.AiRentalProposal ?? mongoose.model('AiRentalProposal', proposalSchema);

// ---- views ---------------------------------------------------------------------------------

const PKT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const pkt = (value) => `${PKT.format(new Date(value))} PKT`;

/** "2 days 3 hours" from billable hours. */
export function durationLabel(hours) {
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const part = (n, unit) => (n ? `${n} ${unit}${n === 1 ? '' : 's'}` : '');
  return [part(days, 'day'), part(rest, 'hour')].filter(Boolean).join(' ') || '0 hours';
}

/** Billing mode of one line, from the pricing service's own breakdown. */
function billingOf(p) {
  if (p.days && p.hours)
    return `${p.days} day${p.days === 1 ? '' : 's'} + ${p.hours} hour${p.hours === 1 ? '' : 's'}`;
  if (p.days) return `${p.days} day${p.days === 1 ? '' : 's'} (daily rate)`;
  return `${p.hours} hour${p.hours === 1 ? '' : 's'} (hourly rate)`;
}

/**
 * Batch AI-1: the rental terms shown on the request card. Server-written facts about the
 * existing lifecycle (never model text): shop approval, hold, deposit, cancellation window.
 */
export function rentalTerms({ holdMinutes = null, payment = null } = {}) {
  // Prepaid checkout: the booking is confirmed by the verified advance, not by the shop.
  if (payment?.mode === 'prepaid' && payment.verification !== 'manual') {
    const minutes = payment.holdMinutes ?? holdMinutes;
    return [
      payment.verification === 'none'
        ? 'No advance payment is needed: the booking is confirmed as soon as you submit it.'
        : `After you submit, the booking is confirmed once your advance payment is verified. Pay at least half of the refundable deposit within ${minutes} minutes; the exact amount is shown on the payment page.`,
      ...(payment.verification === 'none'
        ? []
        : ['If no payment arrives in time, the hold ends and the equipment is released.']),
      'The security deposit is refundable after the equipment is returned and inspected.',
      'You can cancel online until the rental starts. Late returns may incur late fees under the shop policy.',
    ];
  }
  return [
    'This is a rental REQUEST: the shop reviews and confirms it. It is not a confirmed booking until the shop approves it.',
    holdMinutes
      ? `After you submit, the equipment is held for ${holdMinutes} minutes while the shop reviews the request.`
      : 'After you submit, the equipment is held while the shop reviews the request.',
    'The security deposit is refundable after the equipment is returned and inspected.',
    'You can cancel online until the rental starts. Late returns may incur late fees under the shop policy.',
  ];
}

/** Customer-facing quotation (allowlisted fields of reservations.quote()). */
export function quoteSnapshot(quote, { storage = null, holdMinutes = null } = {}) {
  const imageOf = (equipment) => {
    const key = equipment?.images?.[0]?.key;
    return key && storage ? storage.urlFor(key) : null;
  };
  return {
    startAt: quote.startAt.toISOString(),
    endAt: quote.endAt.toISOString(),
    period: `${pkt(quote.startAt)} → ${pkt(quote.endAt)}`,
    billableHours: quote.billableHours,
    duration: durationLabel(quote.billableHours),
    lines: quote.lines.map((line) => ({
      equipment: line.equipment.slug,
      name: String(line.equipment.name).slice(0, 120),
      image: imageOf(line.equipment),
      package: line.package ? { slug: line.package.slug, name: line.package.name } : null,
      quantity: line.quantity,
      billing: billingOf(line.pricing),
      dailyRate: line.pricing.dailyRate,
      hourlyRate: line.pricing.hourlyRate ?? null,
      unitCharge: line.pricing.unitCharge,
      rentalCharge: line.pricing.rentalCharge,
      deposit: line.pricing.deposit,
    })),
    availability: quote.availability.map((a) => ({
      equipment: a.equipment.slug,
      name: String(a.equipment.name).slice(0, 120),
      requestedQuantity: a.requestedQuantity,
      availableQuantity: a.availableQuantity,
      available: a.available,
    })),
    available: quote.available,
    totals: {
      currency: 'PKR',
      rentalSubtotal: quote.pricing.rentalSubtotal,
      depositTotal: quote.pricing.depositTotal,
      // RentFlow charges no taxes, discounts or booking fees at request time.
      additionalCharges: [],
      totalPayable: quote.pricing.totalPayable,
    },
    terms: rentalTerms({ holdMinutes, payment: quote.payment }),
  };
}

function effectiveStatus(doc, now) {
  return doc.status === 'proposed' && doc.expiresAt <= now ? 'expired' : doc.status;
}

/** The structured card data for one proposal (live status). */
export function proposalView(doc, now = new Date()) {
  const status = effectiveStatus(doc, now);
  return {
    id: String(doc._id),
    status,
    confirmable: status === 'proposed',
    quoteVersion: doc.quoteVersion,
    expiresAt: doc.expiresAt,
    ...doc.quote,
    items: doc.items.map(({ equipment, quantity }) => ({ equipment, quantity })),
    packages: doc.packages.map(({ package: pkg, quantity }) => ({ package: pkg, quantity })),
    reservation: doc.reservation?.reference
      ? {
          reference: doc.reservation.reference,
          status: doc.reservation.status,
          href: `/account/reservations/${doc.reservation.reference}`,
        }
      : null,
    failure: doc.failure?.code ? { code: doc.failure.code, message: doc.failure.message } : null,
  };
}

const newKey = () => `ai-proposal-${randomBytes(24).toString('hex')}`;

const LIMITS = { equipment: { lines: 8, quantity: 20 }, package: { lines: 4, quantity: 10 } };
const invalid = (path, message) => ApiError.validation([{ path, message }]);

/**
 * Applies customer edits to a proposal's selection (pure; throws 422 on misuse):
 *   items / packages — new quantities for lines already in the proposal;
 *   remove  — [{ kind, slug }] lines to drop (at least one line must remain);
 *   add     — [{ kind, slug, quantity }] new lines (an existing line gets the extra quantity);
 *   replace — { from: { kind: 'equipment', slug }, to, quantity? } swap one equipment line.
 * Package components cannot be swapped individually (packages are fixed by the shop).
 */
export function applySelectionChanges(input, { items, packages, add, remove, replace } = {}) {
  const lines = {
    equipment: input.items.map((l) => ({ slug: l.equipment, quantity: l.quantity })),
    package: input.packages.map((l) => ({ slug: l.package, quantity: l.quantity })),
  };
  const setQuantities = (kind, changes) => {
    if (!changes) return;
    const key = kind === 'equipment' ? 'equipment' : 'package';
    for (const change of changes) {
      const line = lines[kind].find((l) => l.slug === change[key]);
      if (!line) throw invalid(key, 'Only items in this proposal can be changed');
      line.quantity = change.quantity;
    }
  };
  setQuantities('equipment', items);
  setQuantities('package', packages);
  for (const { kind, slug } of remove ?? []) {
    const before = lines[kind].length;
    lines[kind] = lines[kind].filter((l) => l.slug !== slug);
    if (lines[kind].length === before) throw invalid('remove', 'That item is not in this request');
  }
  if (replace) {
    const { from, to } = replace;
    if (from.kind !== 'equipment') {
      throw invalid(
        'replace',
        'A package is fixed by the shop: remove it or choose another package',
      );
    }
    const index = lines.equipment.findIndex((l) => l.slug === from.slug);
    if (index === -1) throw invalid('replace', 'That item is not in this request');
    if (from.slug === to) throw invalid('replace', 'Choose a different item');
    const quantity = replace.quantity ?? lines.equipment[index].quantity;
    lines.equipment.splice(index, 1);
    const existing = lines.equipment.find((l) => l.slug === to);
    if (existing) existing.quantity += quantity;
    else lines.equipment.splice(index, 0, { slug: to, quantity });
  }
  for (const { kind, slug, quantity } of add ?? []) {
    const existing = lines[kind].find((l) => l.slug === slug);
    if (existing) existing.quantity += quantity;
    else lines[kind].push({ slug, quantity });
  }
  for (const kind of ['equipment', 'package']) {
    if (lines[kind].length > LIMITS[kind].lines) {
      throw invalid(kind, `A request can hold at most ${LIMITS[kind].lines} ${kind} lines`);
    }
    for (const l of lines[kind]) {
      if (l.quantity > LIMITS[kind].quantity) {
        throw invalid(kind, `At most ${LIMITS[kind].quantity} of one ${kind} per request`);
      }
    }
  }
  if (lines.equipment.length + lines.package.length === 0) {
    throw invalid('remove', 'A request needs at least one item. Cancel the request instead.');
  }
  return {
    ...input,
    items: lines.equipment.map((l) => ({ equipment: l.slug, quantity: l.quantity })),
    packages: lines.package.map((l) => ({ package: l.slug, quantity: l.quantity })),
  };
}

// ---- service -------------------------------------------------------------------------------

export function createProposalService({ reservations, storage = null, holdMinutes = null }) {
  const snapshotOf = (quote) => quoteSnapshot(quote, { storage, holdMinutes });
  const owned = async (user, id) => {
    if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Rental proposal not found');
    // Same 404 whether the proposal does not exist or belongs to someone else.
    const doc = await AiRentalProposal.findOne({ _id: id, customer: user._id });
    if (!doc) throw ApiError.notFound('Rental proposal not found');
    return doc;
  };

  /** Stores a quoted proposal for the session customer. Supersedes open ones in the conversation. */
  async function store(
    user,
    { conversation, input, quote, now, channel = 'web', waContact = null, ttlMs = null },
  ) {
    const doc = await AiRentalProposal.create({
      customer: user._id,
      conversation: conversation ?? null,
      channel,
      ...(waContact && { waContact }),
      status: quote.available ? 'proposed' : 'unavailable',
      startAt: input.startAt,
      endAt: input.endAt,
      items: input.items,
      packages: input.packages,
      customerNotes: input.customerNotes ?? '',
      quoteVersion: quote.quoteVersion,
      quote: snapshotOf(quote),
      // A WhatsApp reply may wait for pacing or quiet hours, so its link stays valid longer
      // (bounded). Confirmation re-quotes and re-checks availability either way.
      expiresAt: new Date(
        now.getTime() + (channel === 'whatsapp' && ttlMs ? ttlMs : PROPOSAL_TTL_MS),
      ),
      idempotencyKey: newKey(),
    });
    if (conversation) {
      await AiRentalProposal.updateMany(
        {
          customer: user._id,
          conversation,
          status: op({ $in: ['proposed', 'unavailable'] }),
          _id: op({ $ne: doc._id }),
        },
        { $set: { status: 'superseded', supersededBy: doc._id } },
      );
    }
    // Batch E: in one WhatsApp chat only the newest open proposal stays confirmable (also
    // makes a re-run of the same message after a crash harmless).
    if (waContact) {
      await AiRentalProposal.updateMany(
        {
          customer: user._id,
          waContact,
          status: op({ $in: ['proposed', 'unavailable'] }),
          _id: op({ $ne: doc._id }),
        },
        { $set: { status: 'superseded', supersededBy: doc._id } },
      );
    }
    return doc;
  }

  /** Quote (existing service: validation, availability, pricing) and store. Throws ApiError. */
  async function prepare(
    user,
    {
      conversation = null,
      items = [],
      packages = [],
      startAt,
      endAt,
      customerNotes = '',
      channel = 'web',
      waContact = null,
      ttlMs = null,
    },
    now = new Date(),
  ) {
    if (items.length + packages.length === 0) {
      throw ApiError.validation([{ path: 'items', message: 'Select at least one item' }]);
    }
    const input = { startAt, endAt, items, packages, customerNotes };
    const quote = await reservations.quote(input, now);
    return store(user, { conversation, input, quote, now, channel, waContact, ttlMs });
  }

  const inputOf = (doc) => ({
    startAt: doc.startAt,
    endAt: doc.endAt,
    items: doc.items.map(({ equipment, quantity }) => ({ equipment, quantity })),
    packages: doc.packages.map(({ package: pkg, quantity }) => ({ package: pkg, quantity })),
    customerNotes: doc.customerNotes ?? '',
  });

  const NOT_OPEN = {
    submitted: 'This rental request was already submitted.',
    cancelled: 'This proposal was cancelled. Ask the assistant for a new one.',
    superseded: 'These terms were replaced by a newer proposal. Please review the latest one.',
    expired: 'This proposal expired. Ask the assistant to check availability and pricing again.',
    failed: 'This proposal could not be submitted. Ask the assistant for a new one.',
    unavailable: 'The selected equipment is not available for these dates.',
  };

  /**
   * The customer's explicit confirmation. `quoteVersion` is what the card showed:
   * it binds the click to the exact items, quantities, dates and prices.
   */
  async function confirm(user, id, { quoteVersion }) {
    const now = new Date();
    const doc = await owned(user, id);
    const status = effectiveStatus(doc, now);
    if (status === 'submitted' && doc.reservation?.reference) {
      const reservation = await reservations.getForCustomer(user, doc.reservation.reference);
      return { proposal: doc, reservation, replayed: true };
    }
    // Batch B (concurrency fix): a concurrent confirmation of this proposal may
    // already have created the reservation and not yet marked the proposal
    // submitted. The reservation keyed by this proposal's idempotency key is the
    // authoritative record, so replay it instead of re-quoting (the re-quote
    // would see our own hold and wrongly report the equipment unavailable).
    const already = await submittedReservation(user, doc);
    if (already) return markSubmitted(doc, already, true);
    if (status !== 'proposed') {
      if (status === 'expired' && doc.status === 'proposed') {
        await AiRentalProposal.updateOne(
          { _id: doc._id, status: 'proposed' },
          { $set: { status: 'expired' } },
        );
      }
      throw new ApiError(409, 'PROPOSAL_NOT_OPEN', NOT_OPEN[status] ?? 'This proposal is closed.', [
        { status },
      ]);
    }
    if (quoteVersion !== doc.quoteVersion) {
      throw new ApiError(
        409,
        'PROPOSAL_MISMATCH',
        'This confirmation does not match the quoted terms. Please review the proposal again.',
      );
    }

    // Revalidate: availability and authoritative price, as of now.
    const input = inputOf(doc);
    let fresh;
    try {
      fresh = await reservations.quote(input, now);
    } catch (error) {
      await AiRentalProposal.updateOne(
        { _id: doc._id, status: 'proposed' },
        {
          $set: {
            status: 'failed',
            failure: { code: error.code ?? 'ERROR', message: String(error.message).slice(0, 200) },
          },
        },
      );
      throw error;
    }
    if (fresh.quoteVersion !== doc.quoteVersion || !fresh.available) {
      // The quote may have been read after a concurrent confirmation committed
      // our own reservation (its hold makes the equipment look taken). Any
      // reservation that made the quote unavailable committed before the quote
      // was read, so this lookup is guaranteed to see it.
      const committed = await submittedReservation(user, doc);
      if (committed) return markSubmitted(doc, committed, true);
      // Material terms changed: a new proposal needs a new confirmation.
      const next = await store(user, { conversation: doc.conversation, input, quote: fresh, now });
      const changed = fresh.quoteVersion !== doc.quoteVersion;
      throw new ApiError(
        409,
        !fresh.available ? 'PROPOSAL_UNAVAILABLE' : 'PROPOSAL_CHANGED',
        !fresh.available
          ? 'The equipment is no longer available for these dates. Nothing was submitted.'
          : 'The price or terms changed since the proposal. Please review and confirm the updated proposal.',
        [{ proposal: proposalView(next, now), changed }],
      );
    }

    let result;
    try {
      result = await reservations.create(
        user,
        { ...input, quoteVersion: doc.quoteVersion },
        { idempotencyKey: doc.idempotencyKey },
      );
    } catch (error) {
      // A transient failure (503 TRY_AGAIN under contention) must not close the
      // proposal: the customer can simply confirm again.
      if (error instanceof ApiError && error.statusCode !== 503) {
        await AiRentalProposal.updateOne(
          { _id: doc._id, status: 'proposed' },
          {
            $set: {
              status: error.code === 'INSUFFICIENT_AVAILABILITY' ? 'unavailable' : 'failed',
              failure: { code: error.code, message: String(error.message).slice(0, 200) },
            },
          },
        );
      }
      throw error;
    }
    return markSubmitted(doc, result.reservation, result.replayed);
  }

  /** The reservation created from this proposal (its own idempotency key), if any. */
  function submittedReservation(user, doc) {
    return Reservation.findOne({ customer: user._id, idempotencyKey: doc.idempotencyKey });
  }

  async function markSubmitted(doc, reservation, replayed) {
    const updated = await AiRentalProposal.findOneAndUpdate(
      { _id: doc._id },
      {
        $set: {
          status: 'submitted',
          reservation: { reference: reservation.reference, status: reservation.status },
          failure: null,
        },
      },
      { returnDocument: 'after' },
    );
    return { proposal: updated, reservation, replayed };
  }

  /**
   * Change dates, quantities or the selection itself: a NEW proposal (needs its own
   * confirmation). Batch AI-1 adds `add`, `remove` and `replace` (equipment substitution
   * accepted by the customer) — the result is re-quoted in full (availability + price) by
   * the same reservation service, so a change can never skip validation.
   */
  async function revise(user, id, { startAt, endAt, items, packages, add, remove, replace }) {
    const now = new Date();
    const doc = await owned(user, id);
    const status = effectiveStatus(doc, now);
    if (!['proposed', 'unavailable', 'expired'].includes(status)) {
      throw new ApiError(409, 'PROPOSAL_NOT_OPEN', NOT_OPEN[status] ?? 'This proposal is closed.', [
        { status },
      ]);
    }
    const next = applySelectionChanges(inputOf(doc), { items, packages, add, remove, replace });
    next.startAt = startAt ?? next.startAt;
    next.endAt = endAt ?? next.endAt;
    const quote = await reservations.quote(next, now);
    const created = await store(user, { conversation: doc.conversation, input: next, quote, now });
    // Without a conversation, `store` cannot supersede: do it explicitly.
    await AiRentalProposal.updateOne(
      { _id: doc._id, status: op({ $in: ['proposed', 'unavailable'] }) },
      { $set: { status: 'superseded', supersededBy: created._id } },
    );
    return created;
  }

  async function cancel(user, id) {
    const doc = await owned(user, id);
    const now = new Date();
    const updated = await AiRentalProposal.findOneAndUpdate(
      {
        _id: doc._id,
        $or: [{ status: 'proposed', expiresAt: op({ $gt: now }) }, { status: 'unavailable' }],
      },
      { $set: { status: 'cancelled' } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      const status = effectiveStatus(await owned(user, id), now);
      throw new ApiError(409, 'PROPOSAL_NOT_OPEN', NOT_OPEN[status] ?? 'This proposal is closed.', [
        { status },
      ]);
    }
    return updated;
  }

  async function get(user, id) {
    return owned(user, id);
  }

  /** Closes the open proposals of a deleted conversation. */
  async function closeForConversation(user, conversation) {
    await AiRentalProposal.updateMany(
      { customer: user._id, conversation, status: op({ $in: ['proposed', 'unavailable'] }) },
      { $set: { status: 'cancelled' } },
    );
  }

  /** Replaces stored proposal snapshots in messages with their live state. */
  async function hydrate(user, messages) {
    const ids = messages
      .map((m) => m.structured?.rentalProposal?.id)
      .filter((v) => v && mongoose.isValidObjectId(v));
    if (!ids.length) return messages;
    const docs = await AiRentalProposal.find({ _id: op({ $in: ids }), customer: user._id });
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const shown = new Set(ids.map(String));
    // Changed terms (Change dates / quantity, or a re-quote on Confirm) live in new proposals
    // that no message carries: follow each chain (own proposals only, a few hops) so a reload
    // or the other chat shows the latest terms and their outcome, not just "replaced".
    const latest = new Map();
    let frontier = docs.filter((d) => d.supersededBy && !shown.has(String(d.supersededBy)));
    for (const d of frontier) latest.set(String(d._id), String(d.supersededBy));
    for (let hop = 0; hop < 5 && frontier.length; hop += 1) {
      const next = await AiRentalProposal.find({
        _id: op({ $in: frontier.map((d) => d.supersededBy) }),
        customer: user._id,
      });
      for (const n of next) byId.set(String(n._id), n);
      frontier = next.filter((n) => n.supersededBy && !shown.has(String(n.supersededBy)));
      for (const [origin, tip] of latest) {
        const tipDoc = byId.get(tip);
        if (tipDoc?.supersededBy && !shown.has(String(tipDoc.supersededBy))) {
          latest.set(origin, String(tipDoc.supersededBy));
        }
      }
    }
    const now = new Date();
    return messages.map((m) => {
      const id = m.structured?.rentalProposal?.id;
      if (!id) return m;
      const doc = byId.get(id);
      const plain = typeof m.toObject === 'function' ? m.toObject() : m;
      const tip = latest.has(id) ? byId.get(latest.get(id)) : null;
      return {
        ...plain,
        structured: {
          ...plain.structured,
          rentalProposal: doc
            ? { ...proposalView(doc, now), ...(tip && { replacement: proposalView(tip, now) }) }
            : { ...plain.structured.rentalProposal, status: 'expired', confirmable: false },
        },
      };
    });
  }

  return { prepare, confirm, revise, cancel, get, hydrate, closeForConversation };
}

/** Confirmation response: the proposal and the REAL reservation (its own status and billing). */
export function submissionView(proposal, reservation, now = new Date()) {
  const r = customerReservation(reservation, now);
  return {
    proposal: proposalView(proposal, now),
    reservation: {
      reference: r.reference,
      status: r.status,
      startAt: r.startAt,
      endAt: r.endAt,
      period: `${pkt(r.startAt)} → ${pkt(r.endAt)}`,
      holdExpiresAt: r.holdExpiresAt,
      items: r.items.map((i) => ({
        name: i.equipment.name,
        equipment: i.equipment.slug,
        quantity: i.quantity,
        rentalCharge: i.pricing.rentalCharge,
        deposit: i.pricing.deposit,
      })),
      pricing: r.pricing,
      href: `/account/reservations/${r.reference}`,
    },
  };
}
