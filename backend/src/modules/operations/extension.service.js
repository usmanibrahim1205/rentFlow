import { createHash } from 'node:crypto';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { busyUnitIds } from '../reservations/availability.js';
import { billableHours, MAX_RENTAL_HOURS, priceUnit } from '../reservations/pricing.js';
import { bumpUnits, ensurePolicy, loadReservation, persist, postEntry, toId } from './common.js';
import {
  computeLateFee,
  effectiveStatus,
  ensureAllocations,
  syncRentalStatus,
} from './lifecycle.js';
import { extensionQuoteView } from './serializers.js';
import { reservationEvent } from '../automation/events.js';
import { getOperationalSettings } from './settings.model.js';

const CUSTOMER_EXTENDABLE = ['active', 'partially_returned'];
const VENDOR_EXTENDABLE = ['active', 'partially_returned', 'overdue'];

const problem = (path, message) => ApiError.validation([{ location: 'body', path, message }]);

/**
 * Price of extending the rental to `newEndAt`, from the ORIGINAL price
 * snapshot of each line: for every unit still out,
 *   charge = price(new total hours) − price(current total hours)
 * (never negative — extensions never refund). Units already returned are not
 * extended and not charged.
 */
export function extensionQuote(doc, newEndAt) {
  const currentHours = billableHours(doc.startAt, doc.endAt);
  const newHours = billableHours(doc.startAt, newEndAt);
  const outstanding = (doc.allocations ?? []).filter((a) => a.state === 'checked_out');
  const lines = [];
  doc.items.forEach((item, itemIndex) => {
    const quantity = outstanding.filter((a) => a.itemIndex === itemIndex).length;
    if (quantity === 0) return;
    const rates = {
      dailyRate: item.pricing.dailyRate,
      hourlyRate: item.pricing.hourlyRate ?? null,
    };
    const before = priceUnit(rates, currentHours).unitCharge;
    const after = priceUnit(rates, newHours).unitCharge;
    const unitCharge = Math.max(0, after - before);
    lines.push({
      itemIndex,
      equipmentName: item.equipmentName,
      quantity,
      unitCharge,
      charge: unitCharge * quantity,
    });
  });
  const totalCharge = lines.reduce((sum, line) => sum + line.charge, 0);
  const version = createHash('sha256')
    .update(
      JSON.stringify({
        reference: doc.reference,
        from: doc.endAt.toISOString(),
        to: newEndAt.toISOString(),
        lines: lines.map((l) => [l.itemIndex, l.quantity, l.unitCharge]),
      }),
    )
    .digest('hex');
  return {
    fromEndAt: doc.endAt,
    toEndAt: newEndAt,
    additionalHours: newHours - currentHours,
    lines,
    totalCharge,
    quoteVersion: version,
    units: outstanding.map((a) => a.unit),
  };
}

function checkRequest(doc, newEndAt, { actorType, now }) {
  const status = effectiveStatus(doc, now);
  const allowed = actorType === 'customer' ? CUSTOMER_EXTENDABLE : VENDOR_EXTENDABLE;
  if (!allowed.includes(status)) {
    if (status === 'overdue' && actorType === 'customer') {
      throw new ApiError(
        409,
        'RENTAL_OVERDUE',
        'This rental is overdue and can no longer be extended online. Please contact the shop.',
      );
    }
    throw new ApiError(
      409,
      'NOT_EXTENDABLE',
      `A ${status.replaceAll('_', ' ')} rental cannot be extended`,
    );
  }
  if (newEndAt <= doc.endAt) throw problem('endAt', 'The new end must be after the current end');
  if (newEndAt <= now) throw problem('endAt', 'The new end must be in the future');
  if (billableHours(doc.startAt, newEndAt) > MAX_RENTAL_HOURS) {
    throw problem('endAt', 'Rentals can last at most 90 days');
  }
}

export function createExtensionService() {
  async function load(scope, session) {
    return loadReservation(
      scope.customer
        ? { customer: scope.customer, reference: scope.reference }
        : { _id: toId(scope.id) },
      session,
    );
  }

  /** Read-only quotation; also reports whether the units are free for the extra time. */
  async function quote(scope, { endAt }, { actorType }) {
    const now = new Date();
    const doc = await load(scope, null);
    ensureAllocations(doc);
    checkRequest(doc, endAt, { actorType, now });
    const result = extensionQuote(doc, endAt);
    const { turnaroundMinutes } = await getOperationalSettings();
    const busy = await busyUnitIds({
      unitIds: result.units,
      startAt: doc.endAt,
      endAt,
      now,
      bufferMs: turnaroundMinutes * 60_000,
      excludeReservationId: doc._id,
    });
    return { reservation: doc, quote: { ...result, available: busy.size === 0 } };
  }

  /**
   * Extends the rental atomically: conflicts (including the turnaround
   * buffer) are checked inside the transaction and every outstanding unit is
   * touched, so a concurrent booking of the same units conflicts and retries.
   */
  function extend(scope, { endAt, quoteVersion }, { actorType, actor, idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await load(scope, session);
      const replay = doc.extensions.find((e) => e.idempotencyKey === idempotencyKey);
      if (replay) return { reservation: doc, extension: replay, replayed: true };

      ensureAllocations(doc);
      checkRequest(doc, endAt, { actorType, now });
      const policy = await ensurePolicy(doc, session, now);
      const result = extensionQuote(doc, endAt);
      if (result.quoteVersion !== quoteVersion) {
        throw new ApiError(
          409,
          'QUOTE_CHANGED',
          'The extension price changed. Please review the updated quotation.',
          { quote: extensionQuoteView(result) },
        );
      }

      const { turnaroundMinutes } = await getOperationalSettings(session);
      const busy = await busyUnitIds({
        unitIds: result.units,
        startAt: doc.endAt,
        endAt,
        now,
        session,
        bufferMs: turnaroundMinutes * 60_000,
        excludeReservationId: doc._id,
      });
      if (busy.size > 0) {
        const names = [
          ...new Set(
            doc.allocations
              .filter((a) => busy.has(String(a.unit)))
              .map((a) => doc.items[a.itemIndex].equipmentName),
          ),
        ];
        throw new ApiError(
          409,
          'EXTENSION_CONFLICT',
          `Not available for the extra time: ${names.join(', ')} is booked by another customer`,
          names.map((name) => ({ equipment: name })),
        );
      }
      await bumpUnits(result.units, session);

      // Vendor extending an overdue rental: the lateness so far is charged
      // first, so moving the end time never erases late fees already owed.
      let lateFeesPosted = 0;
      const extensionNumber = doc.extensions.length + 1;
      if (doc.endAt <= now) {
        for (const allocation of doc.allocations.filter((a) => a.state === 'checked_out')) {
          const fee = computeLateFee(doc.endAt, now, policy.lateFee);
          if (!allocation.overdueSince) allocation.overdueSince = doc.endAt;
          if (fee.amount === 0) continue;
          lateFeesPosted += fee.amount;
          await postEntry(session, doc, {
            type: 'late_fee',
            amount: fee.amount,
            // Customer-visible: equipment name only (asset codes are staff-only; the
            // allocation link identifies the unit for vendors).
            reason: `Late until extension: ${doc.items[allocation.itemIndex].equipmentName}`,
            allocation: allocation._id,
            calculation: {
              expectedReturnAt: doc.endAt,
              chargedUntil: now,
              overdueMinutes: fee.overdueMinutes,
              graceMinutes: policy.lateFee.graceMinutes,
              billableMinutes: fee.billableMinutes,
              billableHours: fee.billableHours,
              method: fee.method,
              hourlyFeePerUnit: policy.lateFee.hourlyFeePerUnit,
              policyVersion: policy.version,
            },
            actorType: 'system',
            actor,
            idempotencyKey: `late_fee:${allocation._id}:ext${extensionNumber}`,
          });
        }
      }

      doc.extensions.push({
        fromEndAt: doc.endAt,
        toEndAt: endAt,
        units: result.units,
        lines: result.lines.map(({ itemIndex, quantity, unitCharge, charge }) => ({
          itemIndex,
          quantity,
          unitCharge,
          charge,
        })),
        totalCharge: result.totalCharge,
        lateFeesPosted,
        actorType,
        actor,
        idempotencyKey,
        at: now,
      });
      const extension = doc.extensions.at(-1);
      if (result.totalCharge > 0) {
        await postEntry(session, doc, {
          type: 'extension_charge',
          amount: result.totalCharge,
          reason: `Extended to ${endAt.toISOString()}`,
          extension: extension._id,
          actorType,
          actor,
          idempotencyKey: `extension:${extension._id}`,
        });
      }
      doc.endAt = endAt;
      syncRentalStatus(doc, { actorType, actor, reason: 'Rental extended', now });
      await reservationEvent(session, 'rental.extended', doc, {
        actorType,
        actor,
        data: { charge: result.totalCharge, lateFeesPosted },
      });
      await persist(doc, session);
      return { reservation: doc, extension, replayed: false };
    });
  }

  return { quote, extend };
}
