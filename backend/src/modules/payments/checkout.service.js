import { ApiError } from '../../utils/ApiError.js';
import { effectiveStatus } from '../operations/lifecycle.js';
import { Reservation } from '../reservations/reservation.model.js';
import { paymentDeadline } from './intents.service.js';
import { PAYABLE_INTENT_STATUSES, PaymentIntent } from './paymentIntent.model.js';
import { MAX_RECEIPT_BYTES } from './receiptFiles.js';
import { createReceiptService, MAX_RECEIPTS_PER_PAYMENT, receiptView } from './receipts.service.js';

/**
 * Customer-facing payment state of one prepaid booking. Everything is computed
 * on the server, including the deadline and the server time, so the browser's
 * countdown can never extend or reset the window. Nothing here can confirm a
 * payment: confirmation only happens server-side from verified evidence.
 *
 * states: awaiting_payment · verifying · needs_review · confirmed · expired ·
 *         cancelled · manual_verification (deposit too small for a unique amount)
 *         · not_required (zero deposit)
 */
export function paymentView(reservation, intent, now = new Date(), { payee = null } = {}) {
  const payment = reservation.payment;
  const status = effectiveStatus(reservation, now);
  const rental = reservation.pricing.rentalSubtotal;
  const base = {
    reference: reservation.reference,
    reservationStatus: status,
    mode: payment.mode,
    serverTime: now,
    currency: 'PKR',
    receiptUpload: { available: false },
  };

  if (!intent) {
    const depositRequired = payment.depositRequired ?? reservation.pricing.depositTotal;
    return {
      ...base,
      state:
        payment.mode === 'manual'
          ? status === 'pending_confirmation'
            ? 'manual_verification'
            : stateFromReservation(status)
          : status === 'pending_confirmation'
            ? 'awaiting_payment'
            : stateFromReservation(status),
      amounts: {
        rentalCharges: rental,
        depositRequired,
        minimumAdvance: payment.advanceRequired ?? 0,
        topUp: 0,
        payableNow: payment.mode === 'manual' ? (payment.advanceRequired ?? 0) : 0,
        balanceAfterAdvance: rental + depositRequired - (payment.advanceRequired ?? 0),
      },
      // Manual verification still needs somewhere to pay (the configured payee).
      payee:
        payment.mode === 'manual' && status === 'pending_confirmation' && payee?.account
          ? { ...payee }
          : null,
      expiresAt: status === 'pending_confirmation' ? reservation.holdExpiresAt : null,
      deadline: status === 'pending_confirmation' ? reservation.holdExpiresAt : null,
      graceUntil: null,
      receipts: { count: 0, lastSubmittedAt: null, items: [] },
    };
  }

  const deadline = paymentDeadline(intent);
  let state = intent.status;
  // The sweep may not have run yet: past the deadline an open intent IS expired.
  if (PAYABLE_INTENT_STATUSES.includes(state) && deadline <= now) state = 'expired';
  if (state === 'closed') state = 'cancelled';
  const open = PAYABLE_INTENT_STATUSES.includes(state);
  const last = intent.receipts.at(-1);
  return {
    ...base,
    state,
    amounts: {
      rentalCharges: rental,
      depositRequired: intent.depositRequired,
      minimumAdvance: intent.baseAdvance,
      topUp: intent.topUp,
      payableNow: intent.expectedAmount,
      balanceAfterAdvance: rental + intent.depositRequired - intent.expectedAmount,
    },
    // Payee details only while the customer can still pay.
    payee: open ? { ...intent.payee } : null,
    expiresAt: intent.expiresAt,
    deadline: open ? deadline : null,
    graceUntil: intent.graceUntil,
    receipts: {
      count: intent.receipts.length,
      lastSubmittedAt: last?.submittedAt ?? null,
      items: intent.receipts.map((r) => receiptView(r, now)),
    },
    // Only before the (server) deadline, and while more receipts are accepted.
    receiptUpload: {
      available: open && intent.receipts.length < MAX_RECEIPTS_PER_PAYMENT,
      maxBytes: MAX_RECEIPT_BYTES,
      accepts: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      maxReceipts: MAX_RECEIPTS_PER_PAYMENT,
    },
  };
}

function stateFromReservation(status) {
  if (['expired', 'cancelled', 'rejected'].includes(status)) {
    return status === 'rejected' ? 'cancelled' : status;
  }
  return 'confirmed';
}

/** Loads the customer's OWN prepaid booking and its intent (404 for anything else). */
export async function load(user, reference) {
  const reservation = await Reservation.findOne({ customer: user._id, reference });
  if (!reservation?.payment) {
    throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'This booking has no online payment');
  }
  const intent = reservation.payment.intent
    ? await PaymentIntent.findOne({ _id: reservation.payment.intent, customer: user._id })
    : null;
  return { reservation, intent };
}

export function createCheckoutService({
  env = null,
  reservations,
  payments = null,
  storage = null,
  provider = null,
  matcher = null,
  logger = console,
}) {
  const payee = payments?.payee ?? null;
  const onReadingDone = matcher ? (intentId) => matcher.trigger('intent', intentId) : null;
  const receipts = env
    ? createReceiptService({ env, storage, provider, load, onReadingDone })
    : null;
  const needReceipts = () => {
    if (!receipts) throw new ApiError(503, 'RECEIPTS_UNAVAILABLE', 'Receipt upload is unavailable');
    return receipts;
  };
  return {
    receipts,
    /**
     * Stores a receipt, then starts reading it in the background. Returns as soon
     * as the receipt is saved; the page follows the reading through `view`.
     */
    async uploadReceipt(user, reference, file) {
      const service = needReceipts();
      const { receipt, replayed } = await service.upload(user, reference, file);
      const { intent } = await load(user, reference);
      const task = service.extractInBackground(user, intent._id, receipt._id, logger);
      return { view: await this.view(user, reference), replayed, task };
    },

    /** Re-reads a receipt whose reading failed (never an unchanged, completed one). */
    async retryExtraction(user, reference, receiptId) {
      const service = needReceipts();
      const { intent } = await service.loadIntent(user, reference);
      if (!intent.receipts.id(receiptId)) throw ApiError.notFound('Receipt not found');
      const task = service.extractInBackground(user, intent._id, receiptId, logger);
      return { view: await this.view(user, reference), task };
    },

    async correctReceipt(user, reference, receiptId, values) {
      await needReceipts().correct(user, reference, receiptId, values);
      return this.view(user, reference);
    },

    receiptFile(user, reference, receiptId) {
      return needReceipts().file(user, reference, receiptId);
    },

    async view(user, reference, now = new Date()) {
      const { reservation, intent } = await load(user, reference);
      return paymentView(reservation, intent, now, { payee });
    },

    /** Small polling payload: state and server-authoritative times only. */
    async status(user, reference, now = new Date()) {
      const view = await this.view(user, reference, now);
      return {
        reference: view.reference,
        state: view.state,
        reservationStatus: view.reservationStatus,
        deadline: view.deadline,
        serverTime: view.serverTime,
        receipts: view.receipts,
      };
    },

    /**
     * Cancels the unpaid booking (the payment intent closes with it and the
     * equipment is released). Refused once the booking is confirmed or while a
     * submitted receipt is being verified, so money already sent is never lost
     * to a self-service cancellation.
     */
    async cancel(user, reference, { reason }, now = new Date()) {
      const { reservation, intent } = await load(user, reference);
      const view = paymentView(reservation, intent, now, { payee });
      if (!['awaiting_payment', 'manual_verification'].includes(view.state)) {
        throw new ApiError(
          409,
          'PAYMENT_NOT_CANCELLABLE',
          view.state === 'verifying' || view.state === 'needs_review'
            ? 'Your payment is being verified. Contact the shop if you need to cancel.'
            : 'This booking can no longer be cancelled here',
        );
      }
      await reservations.cancelByCustomer(user, reference, {
        reason: reason || 'Cancelled before payment',
      });
      return this.view(user, reference);
    },
  };
}
