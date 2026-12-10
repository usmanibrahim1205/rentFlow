import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { Reservation } from '../reservations/reservation.model.js';
import { loadReservation } from './common.js';
import { HandoverCredential } from './handover.model.js';
import { effectiveStatus } from './lifecycle.js';

/**
 * Batch B QR / code handover verification.
 *
 *   QR payload   RFH1.<credential id>.<32-byte secret, base64url>
 *   manual code  8 characters from an unambiguous alphabet, shown as XXXX-XXXX
 *
 * Neither contains personal, payment or reservation data: the vendor's server
 * look-up is what reveals the rental, and only to an authenticated vendor.
 * Purpose-bound (pickup | return), bound to the reservation and its customer,
 * valid for 15 minutes, single use, superseded when the customer regenerates,
 * locked after 5 wrong manual codes. Verification is read-only; consumption
 * happens inside the checkout / return transaction (`consumeInTx`).
 */

export const HANDOVER_TTL_MS = 15 * 60_000;
export const MAX_FAILED_CODES = 5;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;
const TOKEN_PATTERN = /^RFH1\.([a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/;
const PICKUP_STATUSES = ['ready_for_pickup'];
const RETURN_STATUSES = ['active', 'overdue', 'partially_returned'];
/** Units may be handed over at most this long before the booked start (rental.service). */
const EARLY_PICKUP_MS = 2 * 60 * 60 * 1000;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const codeHashOf = (credentialId, code) => sha256(`${credentialId}:${code}`);
const sameHash = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Upper-cases and removes separators; null when it cannot be a code. */
export function normalizeCode(value) {
  const code = String(value ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH) return null;
  return [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

function newCode() {
  return Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join('');
}

/** The credential a reservation in this state may show, or null. */
export function handoverPurposeFor(status) {
  if (PICKUP_STATUSES.includes(status)) return 'pickup';
  if (RETURN_STATUSES.includes(status)) return 'return';
  return null;
}

const failure = (status, code, message) => new ApiError(status, code, message);
const INVALID = () =>
  failure(
    404,
    'CREDENTIAL_INVALID',
    'This handover code is not valid. Ask the customer to show it again.',
  );

/** Explains why a stored credential cannot be used now, or returns null. */
function stateProblem(credential, now) {
  switch (credential.status) {
    case 'used':
      return failure(409, 'CREDENTIAL_USED', 'This handover code was already used.');
    case 'superseded':
      return failure(
        409,
        'CREDENTIAL_SUPERSEDED',
        'A newer code was generated. Ask the customer to show the latest one.',
      );
    case 'locked':
      return failure(
        423,
        'CREDENTIAL_LOCKED',
        'Too many wrong codes were entered. Ask the customer to generate a new code.',
      );
    default:
      break;
  }
  if (credential.expiresAt <= now) {
    return failure(
      410,
      'CREDENTIAL_EXPIRED',
      'This handover code has expired. Ask the customer to refresh it.',
    );
  }
  return null;
}

/** Finds the credential a QR payload or a (reference, code) pair points at; throws when invalid. */
async function resolve({ token, reference, code, reservationId }, session = null) {
  if (token) {
    const match = TOKEN_PATTERN.exec(String(token).trim());
    if (!match) throw INVALID();
    const credential = await HandoverCredential.findById(match[1]).session(session);
    if (!credential || !sameHash(credential.secretHash, sha256(match[2]))) throw INVALID();
    return { credential, method: 'qr' };
  }
  const normalized = normalizeCode(code);
  let reservation = reservationId;
  if (!reservation) {
    const doc = await Reservation.findOne({ reference }, { _id: 1 }).session(session).lean();
    reservation = doc?._id;
  }
  if (!normalized || !reservation) throw INVALID();
  // The newest credential of the rental is the one the customer can be showing.
  const credential = await HandoverCredential.findOne({ reservation })
    .sort({ createdAt: -1, _id: -1 })
    .session(session);
  if (!credential) throw INVALID();
  if (!sameHash(credential.codeHash, codeHashOf(String(credential._id), normalized))) {
    const error = INVALID();
    error.wrongCodeFor = credential._id;
    throw error;
  }
  return { credential, method: 'code' };
}

/** Counts a wrong manual code (outside any transaction) and locks after the limit. */
export async function recordWrongCode(credentialId, now = new Date()) {
  const updated = await HandoverCredential.findOneAndUpdate(
    { _id: credentialId, status: 'active' },
    { $inc: { failedAttempts: 1 } },
    { returnDocument: 'after' },
  );
  if (updated && updated.failedAttempts >= MAX_FAILED_CODES) {
    await HandoverCredential.updateOne(
      { _id: credentialId, status: 'active' },
      { $set: { status: 'locked', lockedAt: now } },
    );
  }
}

/** Why the rental cannot be handed over for this purpose right now (vendor guidance). */
function eligibilityProblems(doc, purpose, now) {
  const status = effectiveStatus(doc, now);
  const problems = [];
  if (purpose === 'pickup') {
    if (!PICKUP_STATUSES.includes(status)) {
      problems.push(`The rental is ${status.replaceAll('_', ' ')}, not ready for pickup`);
    } else if (doc.startAt.getTime() - now.getTime() > EARLY_PICKUP_MS) {
      problems.push('Pickup is possible from two hours before the booked start time');
    }
  } else if (!RETURN_STATUSES.includes(status)) {
    problems.push(`The rental is ${status.replaceAll('_', ' ')}, so nothing is out to return`);
  }
  return problems;
}

export function createHandoverService() {
  /** Customer: a fresh credential for the current stage; older ones are superseded. */
  function issue(user, reference, now = new Date()) {
    return runTransaction(async (session) => {
      const doc = await loadReservation({ customer: user._id, reference }, session);
      const purpose = handoverPurposeFor(effectiveStatus(doc, now));
      if (!purpose) {
        throw new ApiError(
          409,
          'HANDOVER_NOT_AVAILABLE',
          'A handover code is available once the equipment is ready for pickup, and while it is with you.',
        );
      }
      await HandoverCredential.updateMany(
        { reservation: doc._id, status: 'active' },
        { $set: { status: 'superseded', supersededAt: now } },
        { session },
      );
      const _id = new mongoose.Types.ObjectId();
      const secret = randomBytes(32).toString('base64url');
      const code = newCode();
      const [credential] = await HandoverCredential.create(
        [
          {
            _id,
            reservation: doc._id,
            customer: doc.customer,
            purpose,
            secretHash: sha256(secret),
            codeHash: codeHashOf(String(_id), code),
            expiresAt: new Date(now.getTime() + HANDOVER_TTL_MS),
          },
        ],
        { session },
      );
      // Concurrent generations for one rental serialise on the reservation.
      await Reservation.updateOne({ _id: doc._id }, { $inc: { __v: 1 } }, { session });
      return {
        reservation: doc,
        credential,
        token: `RFH1.${_id}.${secret}`,
        code: `${code.slice(0, 4)}-${code.slice(4)}`,
      };
    });
  }

  /** Customer: what can be shown now (no secrets). */
  async function status(user, reference, now = new Date()) {
    const doc = await Reservation.findOne({ customer: user._id, reference });
    if (!doc) throw ApiError.notFound('Reservation not found');
    const purpose = handoverPurposeFor(effectiveStatus(doc, now));
    const active = purpose
      ? await HandoverCredential.findOne({
          reservation: doc._id,
          purpose,
          status: 'active',
          expiresAt: op({ $gt: now }),
        }).lean()
      : null;
    return { reservation: doc, purpose, active };
  }

  /** Vendor: read-only verification. Never consumes the credential. */
  async function verify(input, now = new Date()) {
    let resolved;
    try {
      resolved = await resolve(input);
    } catch (error) {
      if (error.wrongCodeFor) await recordWrongCode(error.wrongCodeFor, now);
      throw error;
    }
    const { credential, method } = resolved;
    const problem = stateProblem(credential, now);
    if (problem) throw problem;
    const doc = await Reservation.findById(credential.reservation);
    if (!doc || String(doc.customer) !== String(credential.customer)) throw INVALID();
    return {
      credential,
      method,
      reservation: doc,
      problems: eligibilityProblems(doc, credential.purpose, now),
    };
  }

  return { issue, status, verify };
}

/**
 * Consumes a credential inside the checkout / return transaction. The update is
 * conditional on the credential still being active, unexpired, for this
 * purpose, this reservation and its customer, so two concurrent confirmations
 * can never both use it, and an aborted handover leaves it unused.
 */
export async function consumeInTx(session, doc, purpose, input, { actor, now }) {
  const { credential, method } = await resolve({ ...input, reservationId: doc._id }, session);
  if (String(credential.reservation) !== String(doc._id)) {
    throw failure(409, 'CREDENTIAL_OTHER_RENTAL', 'This code belongs to a different rental.');
  }
  if (credential.purpose !== purpose) {
    throw failure(
      409,
      'CREDENTIAL_WRONG_PURPOSE',
      credential.purpose === 'pickup'
        ? 'This is a pickup code. It cannot confirm a return.'
        : 'This is a return code. It cannot confirm a pickup.',
    );
  }
  const problem = stateProblem(credential, now);
  if (problem) throw problem;
  const used = await HandoverCredential.findOneAndUpdate(
    {
      _id: credential._id,
      reservation: doc._id,
      customer: doc.customer,
      purpose,
      status: 'active',
      expiresAt: op({ $gt: now }),
    },
    { $set: { status: 'used', usedAt: now, usedBy: actor, usedWith: method } },
    { session, returnDocument: 'after' },
  );
  if (!used) throw failure(409, 'CREDENTIAL_USED', 'This handover code was already used.');
  await reservationEvent(session, 'handover.verified', doc, {
    actorType: 'vendor',
    actor,
    data: { purpose, method },
  });
  return used;
}

/** Customer-facing view: the secret parts appear only in the issuing response. */
export function customerCredentialView({ reservation, credential, token, code }) {
  return {
    purpose: credential.purpose,
    reference: reservation.reference,
    expiresAt: credential.expiresAt,
    ...(token && { token }),
    ...(code && { code }),
    handover:
      credential.purpose === 'pickup'
        ? { kind: 'pickup', from: reservation.startAt }
        : { kind: 'return', dueAt: reservation.endAt },
  };
}
