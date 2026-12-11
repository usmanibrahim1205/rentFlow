import mongoose from 'mongoose';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { expectStatus, unique } from './inventoryHelpers.js';
import {
  checkoutBody,
  HOUR,
  idem,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

/**
 * Batch C fixtures. Completion goes through the real lifecycle API (confirm → prepare →
 * checkout → return → inspect → complete), so eligibility is tested against the
 * authoritative reservation state, not a hand-made document.
 */

/** Books `selectionBody` for `customer` and returns the reservation id and reference. */
export async function booked(customer, body) {
  const res = await expectStatus(book(customer, body), 201);
  const reference = res.body.reservation.reference;
  const doc = await Reservation.findOne({ reference }, { _id: 1 }).lean();
  return { id: String(doc._id), reference };
}

/** Drives a booked reservation to `completed` (no money collected; outstanding noted). */
export async function complete(vendor, id) {
  await expectStatus(vendor.post(`/vendor/reservations/${id}/confirm`, {}), 200);
  const now = Date.now();
  await shiftPeriod(id, { startAt: new Date(now - HOUR), endAt: new Date(now + 4 * HOUR) });
  const ready = await prepareAll(vendor, id);
  const out = await expectStatus(
    vendor.post(`/vendor/reservations/${id}/checkout`, checkoutBody(ready), idem()),
    200,
  );
  const units = unitIdsOf(out.body.reservation);
  await expectStatus(
    vendor.post(`/vendor/reservations/${id}/returns`, returnBody(units), idem()),
    200,
  );
  for (const unit of units) {
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
        checklist: [{ item: 'Body', passed: true }],
      }),
      201,
    );
  }
  const done = await vendor.post(`/vendor/reservations/${id}/complete`, {
    note: 'Settled in person',
    acknowledgeOutstanding: true,
  });
  if (done.status !== 200) throw new Error(`complete failed: ${JSON.stringify(done.body)}`);
  return done.body.reservation;
}

/** A completed single-equipment rental. Returns { stock, id, reference }. */
export async function completedEquipmentRental(vendor, customer, { stock } = {}) {
  const equipment = stock ?? (await stockedEquipment(vendor, { units: 1 }));
  const rental = await booked(
    customer,
    selection({ items: [{ equipment: equipment.equipment.slug, quantity: 1 }] }),
  );
  await complete(vendor, rental.id);
  return { stock: equipment, ...rental };
}

/** A package of one fresh equipment item. Returns { pkg, stock }. */
export async function makePackage(vendor) {
  const stock = await stockedEquipment(vendor, { units: 2 });
  const res = await expectStatus(
    vendor.post('/vendor/packages', {
      name: unique('Interview kit'),
      description: 'Camera kit',
      components: [{ equipment: stock.equipment.id, quantity: 1 }],
    }),
    201,
  );
  return { pkg: res.body.package, stock };
}

/** A booked (pending) reservation of fresh equipment. */
export async function pendingRental(vendor, customer, hours = 0) {
  const stock = await stockedEquipment(vendor, { units: 1 });
  const rental = await booked(
    customer,
    selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      startAt: at(hours),
      endAt: at(hours + 24),
    }),
  );
  return { stock, ...rental };
}

/** The account behind a signed-in test client (from /auth/me). */
export async function accountOf(api) {
  const me = await api.get('/auth/me');
  return User.findById(me.body.user.id);
}

export async function grantModerator(api) {
  const user = await accountOf(api);
  await User.updateOne({ _id: user._id }, { $addToSet: { capabilities: 'moderator' } });
  return user;
}

export const oid = (value) => new mongoose.Types.ObjectId(String(value));
