import { runTransaction } from '../../config/transactions.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { Reservation } from '../reservations/reservation.model.js';
import { flagLateReturnRisk, flagTurnaroundRisks } from './attention.js';
import { flagMissedPickups } from './missedPickup.js';
import { getOperationalSettings } from './settings.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Records `overdue` for rentals whose units are still out after the expected
 * return. Reads never depend on this: API responses derive the status from
 * the timestamps (see effectiveStatus). The sweep only persists it, with a
 * system history entry and the moment each unit became overdue.
 *
 * Idempotent and safe on several servers: each update is conditional on the
 * reservation still being active/partially returned with its end passed, so a
 * second run (or a second server) matches nothing, and a rental extended or
 * returned a moment earlier is never overwritten.
 */
export async function markOverdueRentals({ now = new Date(), batchSize = 200 } = {}) {
  const due = await Reservation.find(
    { status: op({ $in: ['active', 'partially_returned'] }), endAt: op({ $lte: now }) },
    { _id: 1, status: 1, endAt: 1 },
  )
    .sort({ endAt: 1 })
    .limit(batchSize)
    .lean();

  let marked = 0;
  for (const { _id, status, endAt } of due) {
    // Status change + rental.overdue event in one transaction.
    marked += await runTransaction(async (session) => {
      const updated = await Reservation.findOneAndUpdate(
        {
          _id,
          status,
          endAt,
          allocations: op({ $elemMatch: { state: 'checked_out' } }),
        },
        {
          $set: {
            status: 'overdue',
            statusReason: 'Not returned by the expected time',
            'allocations.$[out].overdueSince': endAt,
          },
          $push: {
            statusHistory: {
              from: status,
              to: 'overdue',
              at: now,
              actorType: 'system',
              actor: null,
              reason: 'Expected return time passed',
            },
          },
          $inc: { __v: 1 },
        },
        {
          arrayFilters: [{ 'out.state': 'checked_out', 'out.overdueSince': null }],
          session,
          returnDocument: 'after',
        },
      );
      if (!updated) return 0;
      await reservationEvent(session, 'rental.overdue', updated, { actorType: 'system' });
      return 1;
    });
  }
  return marked;
}

/**
 * Flags upcoming bookings put at risk by overdue rentals (same unit, pickup
 * within buffer + 24 h) and legacy back-to-back bookings that leave less than
 * the turnaround buffer. Flags are idempotent and never change a booking.
 */
export async function detectRisks({ now = new Date() } = {}) {
  const { turnaroundMinutes } = await getOperationalSettings();
  const bufferMs = turnaroundMinutes * 60_000;
  const overdue = await Reservation.find(
    {
      $or: [
        { status: 'overdue' },
        { status: op({ $in: ['active', 'partially_returned'] }), endAt: op({ $lte: now }) },
      ],
    },
    { reference: 1, allocations: 1 },
  )
    .limit(500)
    .lean();
  let flagged = 0;
  for (const rental of overdue) {
    flagged += await flagLateReturnRisk(rental, { now, lookaheadMs: bufferMs + DAY_MS });
  }
  flagged += await flagTurnaroundRisks({ now, bufferMs, horizonMs: 14 * DAY_MS });
  return flagged;
}

export async function runOperationsSweep({ now = new Date() } = {}) {
  const overdue = await markOverdueRentals({ now });
  const flagged = await detectRisks({ now });
  // Business state (automation Phase 1): independent of n8n and of the automation worker.
  const missedPickups = await flagMissedPickups({ now });
  return { overdue, flagged, missedPickups };
}

/** Periodic sweep (overlapping runs skipped, errors logged and retried next tick). */
export function startOperationsSweeper({ intervalMs, logger = console }) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { overdue, flagged, missedPickups } = await runOperationsSweep();
      if (overdue > 0) logger.log(`Marked ${overdue} rental(s) overdue.`);
      if (flagged > 0) logger.log(`Flagged ${flagged} reservation risk(s).`);
      if (missedPickups > 0) logger.log(`Flagged ${missedPickups} missed pickup(s).`);
    } catch (error) {
      logger.error(`Operations sweep failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
