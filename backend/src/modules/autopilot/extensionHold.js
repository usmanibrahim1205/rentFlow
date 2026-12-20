import { ApiError } from '../../utils/ApiError.js';
import { bumpUnits } from '../operations/common.js';
import { transitionIntent } from '../payments/intents.service.js';
import { PaymentIntent } from '../payments/paymentIntent.model.js';

/**
 * Releases what extension automation attached to a request (its unpaid online payment
 * and the bounded hold on the extra time) when the request is decided another way:
 * by the shop, withdrawn, rejected or expired. A payment whose receipt is being
 * verified is never cancelled underneath the customer: the decision waits for it.
 */
export async function releaseAutomation(session, request, { now = new Date(), reason } = {}) {
  if (request.payment?.intent) {
    const intent = await PaymentIntent.findById(request.payment.intent).session(session);
    if (intent?.status === 'verifying') {
      throw new ApiError(
        409,
        'PAYMENT_BEING_VERIFIED',
        'The customer has paid for this extension and the payment is being verified. Try again in a few minutes.',
      );
    }
    if (intent?.status === 'awaiting_payment') {
      await transitionIntent(session, intent._id, {
        to: 'cancelled',
        actorType: 'system',
        reason: reason ?? 'Extension request closed',
        now,
      });
    }
  }
  if (request.hold?.until) {
    const units = request.hold.units ?? [];
    request.hold = { units: undefined, fromAt: null, toAt: null, until: null };
    await bumpUnits(units, session);
  }
}
