import { op } from '../../utils/query.js';
import { Reservation } from '../reservations/reservation.model.js';
import { User } from '../users/user.model.js';

/**
 * Phase 6: runs the automatic AI inspection analyses queued on allocations by return-photo
 * uploads (`allocations.autoAnalysis`). The queue lives in MongoDB, so a restart only
 * delays an analysis until the next sweep. Each run is claimed with a conditional update
 * (one server runs it), and the assistant itself refuses unchanged evidence, the daily cap
 * and the per-user AI limits — so Gemini is never called twice for the same photos.
 * Results are suggestions for staff review only.
 */
const LEASE_MS = 10 * 60_000; // a crashed run becomes due again after this
const WAIT_FOR_RETURN_MS = 15 * 60_000; // photos added before the return was recorded
const CAP_RETRY_MS = 60 * 60_000;
const MAX_ATTEMPTS = 3;
const DROP = new Set([
  'ai_disabled',
  'policy',
  'not_returned',
  'already_analysed',
  'no_return_photos',
]);

async function setPending(reservationId, allocationId, expectedDueAt, value) {
  const res = await Reservation.updateOne(
    {
      _id: reservationId,
      allocations: op({ $elemMatch: { _id: allocationId, 'autoAnalysis.dueAt': expectedDueAt } }),
    },
    { $set: { 'allocations.$.autoAnalysis': value } },
  );
  return res.modifiedCount === 1;
}

export async function runPendingAnalyses({ inspection, now = new Date(), limit = 10 } = {}) {
  const report = { ran: 0, skipped: 0, waiting: 0, retried: 0, dropped: 0 };
  if (!inspection) return report; // stays queued until a server with AI wiring sweeps
  const docs = await Reservation.find(
    { 'allocations.autoAnalysis.dueAt': op({ $lte: now }) },
    { allocations: 1 },
  )
    .sort({ 'allocations.autoAnalysis.dueAt': 1 })
    .limit(limit)
    .lean();

  for (const doc of docs) {
    for (const a of doc.allocations ?? []) {
      const pending = a.autoAnalysis;
      if (!pending?.dueAt || pending.dueAt > now) continue;
      if (a.state === 'checked_out') {
        // Photos came before the return was recorded: look again a little later.
        await setPending(doc._id, a._id, pending.dueAt, {
          ...pending,
          dueAt: new Date(now.getTime() + WAIT_FOR_RETURN_MS),
        });
        report.waiting += 1;
        continue;
      }
      if (a.state !== 'returned') {
        await setPending(doc._id, a._id, pending.dueAt, null); // inspected / lost: too late
        report.dropped += 1;
        continue;
      }
      const lease = new Date(now.getTime() + LEASE_MS);
      // Claim: a newer upload (new dueAt) or another server wins instead.
      if (!(await setPending(doc._id, a._id, pending.dueAt, { ...pending, dueAt: lease }))) {
        continue;
      }
      const user = await User.findById(pending.requestedBy);
      if (user?.role !== 'vendor' || user.status !== 'active') {
        await setPending(doc._id, a._id, lease, null);
        report.dropped += 1;
        continue;
      }
      try {
        const result = await inspection.autoAnalyse(user, doc._id, a.unit, { now });
        if (result?.skipped === 'daily_cap') {
          await setPending(doc._id, a._id, lease, {
            ...pending,
            dueAt: new Date(now.getTime() + CAP_RETRY_MS),
          });
          report.skipped += 1;
        } else {
          await setPending(doc._id, a._id, lease, null);
          if (result?.analysis) report.ran += 1;
          else if (DROP.has(result?.skipped)) report.skipped += 1;
        }
      } catch (error) {
        const attempts = (pending.attempts ?? 0) + 1;
        const retry = attempts < MAX_ATTEMPTS;
        await setPending(
          doc._id,
          a._id,
          lease,
          retry
            ? {
                ...pending,
                attempts,
                lastError: String(error?.code ?? error?.message ?? 'failed').slice(0, 120),
                dueAt: new Date(now.getTime() + attempts * 5 * 60_000),
              }
            : null, // staff can still start the analysis themselves
        );
        if (retry) report.retried += 1;
        else report.dropped += 1;
      }
    }
  }
  return report;
}
