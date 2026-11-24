import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { ApiError } from '../utils/ApiError.js';

/**
 * Multi-document transactions need MongoDB running as a replica set (or a
 * sharded cluster / Atlas). Reservation and allocation-sensitive inventory
 * writes refuse to run without them instead of falling back to unsafe logic.
 */
let transactionsSupported = null;

export async function supportsTransactions() {
  if (transactionsSupported === true) return true;
  const db = mongoose.connection.db;
  if (!db) return false;
  const hello = await db.admin().command({ hello: 1 });
  transactionsSupported = Boolean(hello.setName) || hello.msg === 'isdbgrid';
  return transactionsSupported;
}

/** Test hook: forget the cached capability (e.g. after reconnecting elsewhere). */
export function resetTransactionSupportCache() {
  transactionsSupported = null;
}

export async function assertTransactionsSupported() {
  if (!(await supportsTransactions())) {
    throw new ApiError(
      503,
      'TRANSACTIONS_UNAVAILABLE',
      'Reservations need MongoDB running as a replica set (or MongoDB Atlas). ' +
        'See "Database setup" in the README to start a local replica set.',
    );
  }
}

const WRITE_CONFLICT = 112;

export function isTransientTransactionError(error) {
  return (
    error?.code === WRITE_CONFLICT ||
    (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'))
  );
}

function isUnknownCommitResult(error) {
  return (
    typeof error?.hasErrorLabel === 'function' &&
    error.hasErrorLabel('UnknownTransactionCommitResult')
  );
}

export const DEFAULT_MAX_ATTEMPTS = 8;

/** Exponential backoff with jitter: ~10, 20, 40 … ms (capped), plus 0–25 ms. */
function backoff(attempt) {
  return Math.min(10 * 2 ** (attempt - 1), 400) + Math.floor(Math.random() * 25);
}

/**
 * Runs `work(session, attempt)` inside a snapshot-isolated, majority-committed
 * transaction. Write conflicts (TransientTransactionError) are retried a
 * bounded number of times with backoff; when the budget is exhausted the
 * caller gets a 503 TRY_AGAIN instead of an unbounded wait. Any other error
 * aborts the transaction and is rethrown, so partial writes never persist.
 */
export async function runTransaction(work, { maxAttempts = DEFAULT_MAX_ATTEMPTS, onRetry } = {}) {
  await assertTransactionsSupported();

  for (let attempt = 1; ; attempt += 1) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });
      const result = await work(session, attempt);

      // A commit whose outcome is unknown (e.g. network blip) is safe to retry.
      for (let commitTry = 1; ; commitTry += 1) {
        try {
          await session.commitTransaction();
          break;
        } catch (error) {
          if (isUnknownCommitResult(error) && commitTry < 3) continue;
          throw error;
        }
      }
      return result;
    } catch (error) {
      if (session.inTransaction()) {
        await session.abortTransaction().catch(() => {});
      }
      if (isTransientTransactionError(error)) {
        if (attempt < maxAttempts) {
          onRetry?.(attempt, error);
          await sleep(backoff(attempt));
          continue;
        }
        throw new ApiError(
          503,
          'TRY_AGAIN',
          'This item is in high demand right now. Please try again in a moment.',
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }
}
