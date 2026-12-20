import { randomInt } from 'node:crypto';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import {
  bumpUnits,
  financialSummary,
  ledgerFor,
  persist,
  postEntry,
  writeConflict,
} from '../operations/common.js';
import { refreshFinancialStatus } from '../operations/settlementState.js';
import { summarizeLedger } from '../operations/lifecycle.js';
import { Reservation } from '../reservations/reservation.model.js';
import { isDuplicateKey } from './audit.js';
import { releaseStaleAmountLocks, transitionIntent } from './intents.service.js';
import { TOP_UP_MAX } from './payment.config.js';
import { getLifecyclePolicy } from '../autopilot/policy.js';
import { PAYABLE_INTENT_STATUSES, PaymentIntent } from './paymentIntent.model.js';

/**
 * Phase 2 — unified online rental payments.
 *
 * The prepaid ADVANCE (booking confirmation) is unchanged. Every other amount a customer
 * owes can now be paid online through the same NayaPay → Gmail → n8n → RentFlow intake,
 * Gemini receipt reading and deterministic matcher, with a purpose-specific intent:
 *
 *   purpose `balance`   : remaining security deposit and/or outstanding charges (rental,
 *                         extension, late fees, approved damage / missing accessories,
 *                         loss) — before pickup, during the rental or after completion.
 *   purpose `extension` : an extension the customer accepted; approved automatically once
 *                         the payment is verified (see extension automation).
 *
 * Accounting is unambiguous by construction: one intent pays at most two ledger types —
 * `deposit_collected` (refundable deposit, never revenue) and `rental_payment` (against
 * charges). Their split is fixed when the intent is created and re-validated when the
 * money is verified; if what is owed changed meanwhile (e.g. cash recorded at the
 * counter), nothing is posted and the payment goes to review — never over-credited.
 *
 * Unique amounts: every open (or cooling-down) intent has a distinct `amountLock`
 * (shared index with advances). The exact amount owed is used when free. Otherwise the
 * customer is asked to pay up to Rs 99 LESS — an "identification shortfall" that is shown
 * to them and is never a charge: with a deposit in the payment it reduces the deposit
 * collected now; otherwise it stays as a small balance that the held deposit covers at
 * settlement. When neither is possible no online amount is offered (pay at the shop or
 * try again shortly). Nothing is ever added on top of what is owed.
 */

const MINUTE = 60_000;
export const ONLINE_PURPOSES = Object.freeze(['balance', 'extension']);
const PAYABLE_RESERVATION_STATUSES = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
  'completed',
];
const DEPOSIT_STATUSES = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
];
const CHARGE_ORDER = [
  ['rental_charge', 'rental'],
  ['extension_charge', 'extension'],
  ['late_fee', 'late_fee'],
  ['damage_charge', 'damage'],
  ['missing_accessory_charge', 'missing_accessory'],
  ['loss_charge', 'loss'],
  ['adjustment_charge', 'adjustment'],
];

/**
 * What the customer can pay online right now, split into components. Charges are shown
 * by type with payments applied oldest-type-first (display only; the ledger posts one
 * `rental_payment` against the total, which is what the balance arithmetic uses).
 */
export function payableComponents(doc, summary) {
  const owed = Math.max(
    0,
    summary.rentalChargePosted || doc.status === 'completed'
      ? summary.balance
      : summary.expectedBalance,
  );
  const depositDue = DEPOSIT_STATUSES.includes(doc.status)
    ? Math.max(0, summary.depositRequired - summary.totals.deposit_collected)
    : 0;
  const totals = { ...summary.totals };
  if (!summary.rentalChargePosted && doc.status !== 'completed') {
    totals.rental_charge = doc.pricing.rentalSubtotal;
  }
  let credit = summary.paid + totals.adjustment_credit;
  const charges = [];
  for (const [type, kind] of CHARGE_ORDER) {
    const amount = totals[type] ?? 0;
    const applied = Math.min(amount, credit);
    credit -= applied;
    if (amount - applied > 0) charges.push({ kind, amount: amount - applied });
  }
  // Rounding guard: the components always add up to exactly what is owed.
  const sum = charges.reduce((s, c) => s + c.amount, 0);
  if (sum !== owed) {
    charges.length = 0;
    if (owed > 0) charges.push({ kind: 'balance', amount: owed });
  }
  return {
    currency: 'PKR',
    deposit: depositDue,
    charges: owed,
    chargeComponents: charges,
    depositHeld: summary.depositHeld,
    total: depositDue + owed,
    // Charges the held deposit will cover when the rental is settled (deposit deduction):
    // the customer does not need to pay these separately; nothing is waived.
    coveredByDeposit:
      doc.status === 'completed' || depositDue > 0 ? 0 : Math.min(owed, summary.depositHeld),
  };
}

/** The payable amount for a composition, or null when no unique amount is possible. */
export function chooseAmount({
  depositPart,
  chargesPart,
  depositHeldAfter,
  taken,
  allowShortfall,
}) {
  const total = depositPart + chargesPart;
  if (total < 1) return null;
  if (!taken.has(total)) return { amount: total, shortfall: 0, from: null };
  // A small amount (at most what a reduction can leave behind) is always paid exactly, so
  // a residual is never reduced again: no endless cycle of ever-smaller payments.
  if (!allowShortfall || total <= TOP_UP_MAX) return null;
  // Shortfall from the deposit (keeps at least Rs 1 of deposit in this payment), or from
  // the charges when a held deposit will cover it at settlement.
  const fromDeposit = depositPart > 1 ? Math.min(TOP_UP_MAX, depositPart - 1) : 0;
  const fromCharges =
    depositPart === 0 && chargesPart > 1
      ? Math.min(TOP_UP_MAX, chargesPart - 1, depositHeldAfter)
      : 0;
  const max = Math.max(fromDeposit, fromCharges);
  const free = [];
  for (let k = 1; k <= max; k += 1) if (!taken.has(total - k)) free.push(k);
  if (free.length === 0) return null;
  const k = free[randomInt(free.length)];
  return { amount: total - k, shortfall: k, from: fromDeposit >= k ? 'deposit' : 'charges' };
}

async function takenAmounts(session, amounts, now) {
  await releaseStaleAmountLocks(session, now, amounts);
  const rows = await PaymentIntent.find({ amountLock: op({ $in: amounts }) }, { amountLock: 1 })
    .session(session)
    .lean();
  return new Set(rows.map((r) => r.amountLock));
}

/** Candidate amounts for a composition (exact, then up to Rs 99 less). */
const candidateAmounts = (total) =>
  Array.from({ length: Math.min(TOP_UP_MAX, Math.max(0, total - 1)) + 1 }, (_, k) => total - k);

/**
 * Opens an online payment for `doc` inside the caller's transaction. `depositPart` and
 * `chargesPart` are the fixed accounting split. Returns the intent (or an open one of the
 * same purpose and composition — replays are idempotent).
 */
export async function openOnlineIntent(
  session,
  doc,
  {
    purpose,
    depositPart,
    chargesPart,
    components,
    settings,
    actorType = 'customer',
    actor = null,
    windowMinutes,
    extensionRequest = null,
    depositHeldAfter = 0,
    now = new Date(),
  },
) {
  if (!settings.payee?.title || !settings.payee?.account) {
    throw new ApiError(503, 'PAYEE_NOT_CONFIGURED', 'Online payment is not set up yet');
  }
  const open = await PaymentIntent.findOne({
    reservation: doc._id,
    purpose,
    status: op({ $in: PAYABLE_INTENT_STATUSES }),
  }).session(session);
  if (open) {
    const deadline = open.graceUntil ?? open.expiresAt;
    const same =
      open.settlement?.depositPart === depositPart &&
      open.settlement?.chargesPart === chargesPart &&
      String(open.extensionRequest ?? '') === String(extensionRequest ?? '');
    if (deadline > now && same) return { intent: open, replayed: true };
    if (open.status === 'verifying') {
      throw new ApiError(
        409,
        'PAYMENT_BEING_VERIFIED',
        'A payment for this rental is being verified. Wait for it before paying again.',
      );
    }
    // Stale or different composition: close the old one (its amount cools down).
    await transitionIntent(
      session,
      open._id,
      {
        to: deadline > now ? 'cancelled' : 'expired',
        actorType: 'system',
        reason: 'Replaced by a new payment request',
        now,
      },
      settings,
    );
  }
  const total = depositPart + chargesPart;
  const taken = await takenAmounts(session, candidateAmounts(total), now);
  const choice = chooseAmount({
    depositPart,
    chargesPart,
    depositHeldAfter,
    taken,
    allowShortfall: true,
  });
  if (!choice) {
    throw new ApiError(
      409,
      'PAYMENT_AMOUNTS_EXHAUSTED',
      total <= TOP_UP_MAX
        ? `Rs ${total} must be paid exactly and that amount is in use right now. Try again in a few minutes, or pay it at the shop.`
        : 'An online amount cannot be assigned right now. Try again in a few minutes, or pay at the shop.',
    );
  }
  const shortfall = choice.shortfall;
  const settlement = {
    depositPart,
    chargesPart,
    shortfall,
    shortfallFrom: choice.from,
    // What will actually be posted when the money is verified.
    postDeposit: choice.from === 'deposit' ? depositPart - shortfall : depositPart,
    postCharges: choice.from === 'charges' ? chargesPart - shortfall : chargesPart,
    components,
  };
  const expiresAt = new Date(now.getTime() + (windowMinutes ?? settings.holdMinutes) * MINUTE);
  let intent;
  try {
    [intent] = await PaymentIntent.create(
      [
        {
          reservation: doc._id,
          customer: doc.customer,
          purpose,
          depositRequired: settlement.postDeposit,
          baseAdvance: choice.amount,
          topUp: 0,
          expectedAmount: choice.amount,
          amountLock: choice.amount,
          payee: { ...settings.payee },
          windowOpenedAt: now,
          expiresAt,
          extensionRequest,
          settlement,
          status: 'awaiting_payment',
          history: [
            {
              from: null,
              to: 'awaiting_payment',
              at: now,
              actorType,
              actor,
              reason: `Online ${purpose} payment`,
            },
          ],
          createdBy: { actorType, actor },
        },
      ],
      { session },
    );
  } catch (error) {
    if (isDuplicateKey(error)) throw writeConflict('Payable amount taken');
    throw error;
  }
  // Serialise against concurrent payment requests and ledger postings on this rental.
  await persist(doc, session);
  return { intent, replayed: false };
}

/** Why verified money can no longer be posted as planned (empty = it can). */
export async function settlementProblems(session, doc, intent) {
  const problems = [];
  if (!PAYABLE_RESERVATION_STATUSES.includes(doc.status)) problems.push('booking_closed');
  const summary = await financialSummary(doc, session);
  const now = payableComponents(doc, summary);
  const plan = intent.settlement ?? {};
  if ((plan.postDeposit ?? 0) > now.deposit) problems.push('payable_changed');
  if (intent.purpose !== 'extension' && (plan.postCharges ?? 0) > now.charges) {
    problems.push('payable_changed');
  }
  return [...new Set(problems)];
}

/**
 * Posts verified online money on the rental, inside the matcher's transaction, after the
 * incoming payment was claimed (`matched`) and the intent confirmed. Deterministic keys +
 * the global (incomingPayment, type) index: one payment is credited at most once.
 */
export async function postOnlinePayment(session, doc, { intent, incoming, now }) {
  const plan = intent.settlement;
  const total = plan.postDeposit + plan.postCharges;
  if (incoming.amount !== intent.expectedAmount || total !== incoming.amount) {
    throw new ApiError(409, 'AMOUNT_MISMATCH', 'The amount received differs from the amount due');
  }
  const base = {
    method: 'nayapay',
    reference: incoming.providerTxnId ?? '',
    paymentIntent: intent._id,
    incomingPayment: incoming._id,
    actorType: 'system',
    actor: null,
  };
  const entries = [];
  if (plan.postDeposit > 0) {
    entries.push(
      await postEntry(session, doc, {
        ...base,
        type: 'deposit_collected',
        amount: plan.postDeposit,
        reason: 'Security deposit (refundable), paid online',
        calculation: {
          purpose: intent.purpose,
          identificationShortfall: plan.shortfallFrom === 'deposit' ? plan.shortfall : 0,
        },
        idempotencyKey: `payment:${incoming._id}:deposit`,
      }),
    );
  }
  if (plan.postCharges > 0) {
    entries.push(
      await postEntry(session, doc, {
        ...base,
        type: 'rental_payment',
        amount: plan.postCharges,
        reason:
          intent.purpose === 'extension' ? 'Extension paid online' : 'Rental balance paid online',
        calculation: {
          purpose: intent.purpose,
          components: plan.components ?? [],
          identificationShortfall: plan.shortfallFrom === 'charges' ? plan.shortfall : 0,
        },
        idempotencyKey: `payment:${incoming._id}:charges`,
      }),
    );
  }
  await refreshFinancialStatus(session, doc, { actorType: 'system', now });
  const after = payableComponents(doc, await financialSummary(doc, session));
  await recordEvent(session, {
    type: 'payment.balance_verified',
    reservation: doc._id,
    customer: doc.customer,
    entity: { kind: 'reservation', id: doc._id },
    actorType: 'system',
    data: {
      reference: doc.reference,
      amount: incoming.amount,
      purpose: intent.purpose,
      remaining: after.total,
    },
    dedupeKey: `payment.balance_verified:${incoming._id}`,
  });
  // Receipts / documents follow the existing payment event (one per provider payment).
  await recordEvent(session, {
    type: 'payment.recorded',
    reservation: doc._id,
    customer: doc.customer,
    entity: { kind: 'reservation', id: doc._id },
    actorType: 'system',
    data: {
      reference: doc.reference,
      amount: incoming.amount,
      method: 'nayapay',
      notifyCustomer: false,
    },
    dedupeKey: `payment.recorded:${incoming._id}`,
  });
  await bumpUnits([], session);
  return entries;
}

/** Customer-facing view of one online intent. */
export function onlineIntentView(intent, now = new Date()) {
  if (!intent) return null;
  const deadline = intent.graceUntil ?? intent.expiresAt;
  let state = intent.status;
  if (PAYABLE_INTENT_STATUSES.includes(state) && deadline <= now) state = 'expired';
  if (state === 'closed') state = 'cancelled';
  const open = PAYABLE_INTENT_STATUSES.includes(state);
  const plan = intent.settlement ?? {};
  return {
    id: String(intent._id),
    purpose: intent.purpose,
    state,
    amount: intent.expectedAmount,
    owedCovered: (plan.depositPart ?? 0) + (plan.chargesPart ?? 0),
    deposit: plan.postDeposit ?? 0,
    charges: plan.postCharges ?? 0,
    identificationShortfall: plan.shortfall ?? 0,
    shortfallFrom: plan.shortfallFrom ?? null,
    components: plan.components ?? [],
    payee: open ? { ...intent.payee } : null,
    deadline: open ? deadline : null,
    expiresAt: intent.expiresAt,
    confirmedAt: intent.confirmedAt,
    receipts: { count: intent.receipts.length },
    reviewReasons: intent.reviewReasons ?? [],
  };
}

/**
 * Customer-facing service: what is owed, open a payment, the open payment's state.
 * `receipts` is a receipt service bound to the open online intent (same Gemini reading,
 * duplicate protection and rate limits as advance receipts).
 */
export function createOnlinePaymentService({ settings }) {
  async function own(user, reference, session = null) {
    const doc = await Reservation.findOne({ customer: user._id, reference }).session(session);
    if (!doc) throw ApiError.notFound('Reservation not found');
    return doc;
  }

  async function latestIntent(doc, session = null) {
    return PaymentIntent.findOne({ reservation: doc._id, purpose: op({ $in: ONLINE_PURPOSES }) })
      .sort({ createdAt: -1 })
      .session(session);
  }

  async function view(user, reference, now = new Date()) {
    const doc = await own(user, reference);
    const entries = await ledgerFor(doc._id);
    const summary = summarizeLedger(entries, doc);
    const payable = payableComponents(doc, summary);
    // Only when the shop applies held deposits to charges at settlement.
    if (!(await getLifecyclePolicy()).settlement.applyDepositToCharges) payable.coveredByDeposit = 0;
    const intent = await latestIntent(doc);
    const online = entries
      .filter((e) => e.method === 'nayapay' && e.incomingPayment)
      .map((e) => ({ type: e.type, amount: e.amount, at: e.createdAt, reference: e.reference }));
    return {
      reference: doc.reference,
      status: doc.status,
      financialStatus: doc.completion?.financialStatus ?? null,
      available:
        Boolean(settings?.payee?.title && settings?.payee?.account) &&
        PAYABLE_RESERVATION_STATUSES.includes(doc.status) &&
        doc.status !== 'pending_confirmation',
      payable,
      intent: onlineIntentView(intent, now),
      verified: online,
      serverTime: now,
    };
  }

  /** Customer: open a payment for everything owed (or only the deposit / only charges). */
  function start(user, reference, { include = ['deposit', 'charges'] } = {}) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await own(user, reference, session);
      if (!PAYABLE_RESERVATION_STATUSES.includes(doc.status)) {
        throw new ApiError(409, 'NOT_PAYABLE', 'Nothing can be paid online for this booking now');
      }
      const summary = await financialSummary(doc, session);
      const payable = payableComponents(doc, summary);
      const depositPart = include.includes('deposit') ? payable.deposit : 0;
      const chargesPart = include.includes('charges') ? payable.charges : 0;
      if (depositPart + chargesPart < 1) {
        throw new ApiError(409, 'NOTHING_OWED', 'Nothing is owed for this booking right now');
      }
      const components = [
        ...(depositPart > 0 ? [{ kind: 'deposit', amount: depositPart }] : []),
        ...(chargesPart > 0 ? payable.chargeComponents : []),
      ];
      return openOnlineIntent(session, doc, {
        purpose: 'balance',
        depositPart,
        chargesPart,
        components,
        settings,
        actorType: 'customer',
        actor: user._id,
        // A held deposit covers a small shortfall at settlement (never after completion).
        depositHeldAfter:
          doc.status === 'completed' ||
          !(await getLifecyclePolicy(session)).settlement.applyDepositToCharges
            ? 0
            : summary.depositHeld + depositPart,
        now,
      });
    });
  }

  /** Customer: abandon an unpaid online payment (its amount cools down; nothing posted). */
  function cancel(user, reference) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await own(user, reference, session);
      const intent = await PaymentIntent.findOne({
        reservation: doc._id,
        purpose: 'balance',
        status: 'awaiting_payment',
      }).session(session);
      if (!intent)
        throw new ApiError(409, 'NOTHING_TO_CANCEL', 'There is no unpaid online payment');
      await transitionIntent(
        session,
        intent._id,
        {
          to: 'cancelled',
          actorType: 'customer',
          actor: user._id,
          reason: 'Cancelled by customer',
          now,
        },
        settings,
      );
      return { cancelled: true };
    });
  }

  /** For the receipt service: the open online intent of the customer's booking. */
  async function loadForReceipts(user, reference) {
    const doc = await own(user, reference);
    const intent = await PaymentIntent.findOne({
      reservation: doc._id,
      customer: user._id,
      purpose: op({ $in: ONLINE_PURPOSES }),
    }).sort({ createdAt: -1 });
    return { reservation: doc, intent };
  }

  return { view, start, cancel, loadForReceipts };
}

/** Expires online intents whose window passed (advances expire with their booking). */
export async function expireOnlineIntents({ settings, now = new Date(), limit = 200 }) {
  const due = await PaymentIntent.find(
    {
      purpose: op({ $in: ONLINE_PURPOSES }),
      status: op({ $in: PAYABLE_INTENT_STATUSES }),
      $or: [{ graceUntil: null, expiresAt: op({ $lte: now }) }, { graceUntil: op({ $lte: now }) }],
    },
    { _id: 1, purpose: 1, extensionRequest: 1 },
  )
    .limit(limit)
    .lean();
  let expired = 0;
  for (const { _id } of due) {
    expired += await runTransaction(async (session) => {
      const fresh = await PaymentIntent.findById(_id).session(session);
      if (!fresh || !PAYABLE_INTENT_STATUSES.includes(fresh.status)) return 0;
      if ((fresh.graceUntil ?? fresh.expiresAt) > now) return 0;
      await transitionIntent(
        session,
        fresh._id,
        { to: 'expired', actorType: 'system', reason: 'Payment window passed', now },
        settings,
      );
      return 1;
    }).catch(() => 0);
  }
  return expired;
}

export { Reservation };
