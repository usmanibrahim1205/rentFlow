import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { User } from '../users/user.model.js';
import { canonicalLinkCode, linkCodeHash, newLinkCode } from './secrets.js';
import {
  WhatsappAudit,
  WhatsappContact,
  WhatsappLink,
  WhatsappLinkChallenge,
} from './whatsapp.models.js';

/**
 * Batch E — WhatsApp ↔ RentFlow account linking.
 *
 *   website (session + CSRF)  POST /customer/whatsapp/link        → code, 10 min, single use
 *   WhatsApp (verified chat)  "LINK 4K7Q-M2XP"                     → challenge claimed by that chat
 *   website (session + CSRF)  POST /customer/whatsapp/link/confirm → shows •••• last digits; link
 *
 * Both sides are required: the code alone (stolen, shoulder-surfed, phished) only lets the
 * attacker's chat CLAIM the challenge; the account holder then sees the masked number on
 * the website and must confirm it (or reject it). A matching phone number is never treated
 * as proof. Linking needs an active customer account with a verified e-mail. One active
 * link per account and per chat (unique partial indexes), so concurrent confirmations
 * cannot both succeed, and relinking requires disconnecting first.
 */

export const CHALLENGE_TTL_MS = 10 * 60_000;
export const CONFIRM_WINDOW_MS = 10 * 60_000;
export const CHALLENGES_PER_HOUR = 5;
export const LINK_FAILURES_PER_HOUR = 5;
const HOUR = 3600_000;

/** The masked chat identity shown to the account owner (Batch F: privacy ids are labelled). */
export const maskedPhone = (last4, idKind = 'phone') =>
  last4 ? (idKind === 'lid' ? `private WhatsApp ID •••• ${last4}` : `•••• ${last4}`) : null;

export async function audit(fields, now = new Date()) {
  try {
    await WhatsappAudit.create({ ...fields, at: now });
  } catch {
    // Auditing never breaks the flow it records.
  }
}

/** Account eligibility for linking and for every private WhatsApp turn. */
export function eligibility(user) {
  if (!user) return 'ACCOUNT_NOT_FOUND';
  if (user.status !== 'active') return 'ACCOUNT_NOT_ACTIVE';
  if (user.role !== 'customer') return 'NOT_A_CUSTOMER';
  if (!user.emailVerifiedAt) return 'EMAIL_NOT_VERIFIED';
  return null;
}

const notFound = () => ApiError.notFound('Linking request not found');

export function createLinkingService({ env }) {
  const linkLifetimeMs = (env.FLO_WHATSAPP_LINK_DAYS ?? 180) * 24 * HOUR;

  // ---- website side ----------------------------------------------------------------------

  async function status(user, now = new Date()) {
    const link = await WhatsappLink.findOne({ user: user._id, status: 'active' }).lean();
    if (link && new Date(link.expiresAt) <= now) await expire(link, now);
    const active = link && new Date(link.expiresAt) > now ? link : null;
    const pending = await WhatsappLinkChallenge.findOne({
      user: user._id,
      status: op({ $in: ['issued', 'claimed'] }),
    })
      .sort({ issuedAt: -1 })
      .lean();
    const pendingOpen =
      pending &&
      ((pending.status === 'issued' && new Date(pending.expiresAt) > now) ||
        (pending.status === 'claimed' && new Date(pending.confirmBy) > now))
        ? pending
        : null;
    return {
      enabled: Boolean(env.FLO_WHATSAPP_ENABLED),
      eligible: eligibility(user) === null,
      ineligibleReason: eligibility(user),
      link: active
        ? {
            status: 'active',
            phone: maskedPhone(active.phoneLast4, active.idKind),
            linkedAt: active.linkedAt,
            expiresAt: active.expiresAt,
          }
        : null,
      pending: pendingOpen
        ? {
            id: String(pendingOpen._id),
            status: pendingOpen.status,
            expiresAt:
              pendingOpen.status === 'issued' ? pendingOpen.expiresAt : pendingOpen.confirmBy,
            phone:
              pendingOpen.status === 'claimed'
                ? maskedPhone(pendingOpen.phoneLast4, pendingOpen.idKind)
                : null,
          }
        : null,
    };
  }

  async function issue(user, now = new Date()) {
    if (!env.FLO_WHATSAPP_ENABLED) {
      throw new ApiError(
        503,
        'WHATSAPP_ASSISTANT_DISABLED',
        'The WhatsApp assistant is not enabled',
      );
    }
    const reason = eligibility(user);
    if (reason) {
      await audit({ action: 'link_refused', outcome: 'refused', reason, user: user._id }, now);
      throw new ApiError(
        403,
        reason,
        reason === 'EMAIL_NOT_VERIFIED'
          ? 'Verify your e-mail address before connecting WhatsApp.'
          : 'This account cannot connect WhatsApp.',
      );
    }
    if (
      await WhatsappLink.exists({ user: user._id, status: 'active', expiresAt: op({ $gt: now }) })
    ) {
      throw new ApiError(
        409,
        'WHATSAPP_ALREADY_LINKED',
        'A WhatsApp number is already connected. Disconnect it first to connect another one.',
      );
    }
    const recent = await WhatsappLinkChallenge.countDocuments({
      user: user._id,
      issuedAt: op({ $gt: new Date(now.getTime() - HOUR) }),
    });
    if (recent >= CHALLENGES_PER_HOUR) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many linking codes. Please try again later.');
    }
    // A new code replaces any open one (only the newest code works).
    await WhatsappLinkChallenge.updateMany(
      { user: user._id, status: op({ $in: ['issued', 'claimed'] }) },
      { $set: { status: 'cancelled', finishedAt: now } },
    );
    let code;
    let doc;
    for (let i = 0; i < 3 && !doc; i += 1) {
      code = newLinkCode();
      try {
        doc = await WhatsappLinkChallenge.create({
          user: user._id,
          codeHash: linkCodeHash(env, code),
          issuedAt: now,
          expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
        });
      } catch (error) {
        if (error?.code !== 11000) throw error;
      }
    }
    if (!doc) throw new ApiError(503, 'TRY_AGAIN', 'Please try again');
    await audit({ action: 'link_challenge_issued', outcome: 'success', user: user._id }, now);
    return {
      id: String(doc._id),
      code,
      message: `LINK ${code}`,
      expiresAt: doc.expiresAt,
    };
  }

  const ownedChallenge = (user, id) => {
    if (!mongoose.isValidObjectId(id)) throw notFound();
    return { _id: new mongoose.Types.ObjectId(String(id)), user: user._id };
  };

  async function confirm(user, id, now = new Date()) {
    const reason = eligibility(user);
    if (reason) throw new ApiError(403, reason, 'This account cannot connect WhatsApp.');
    const scope = ownedChallenge(user, id);
    const existing = await WhatsappLinkChallenge.findOne(scope).lean();
    if (!existing) throw notFound();
    if (existing.status !== 'claimed') {
      throw new ApiError(
        409,
        'LINK_NOT_CONFIRMABLE',
        existing.status === 'issued'
          ? 'Send the code from WhatsApp first.'
          : 'This linking request is no longer open. Start again.',
        [{ status: existing.status }],
      );
    }
    // Single use: only one confirmation can move the challenge out of `claimed`.
    const challenge = await WhatsappLinkChallenge.findOneAndUpdate(
      { ...scope, status: 'claimed', confirmBy: op({ $gt: now }) },
      { $set: { status: 'confirmed', finishedAt: now } },
      { returnDocument: 'after' },
    ).lean();
    if (!challenge) {
      await WhatsappLinkChallenge.updateOne(
        { ...scope, status: 'claimed' },
        { $set: { status: 'expired', finishedAt: now } },
      );
      throw new ApiError(409, 'LINK_EXPIRED', 'This linking request expired. Start again.');
    }
    const contact = await WhatsappContact.findById(challenge.contact, { status: 1 }).lean();
    if (!contact || contact.status !== 'active') {
      throw new ApiError(
        409,
        'LINK_NOT_CONFIRMABLE',
        'This WhatsApp chat can no longer be linked.',
      );
    }
    let link;
    try {
      link = await WhatsappLink.create({
        user: user._id,
        contact: challenge.contact,
        phoneLast4: challenge.phoneLast4,
        idKind: challenge.idKind ?? 'phone',
        challenge: challenge._id,
        linkedAt: now,
        expiresAt: new Date(now.getTime() + linkLifetimeMs),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      await WhatsappLinkChallenge.updateOne(
        { _id: challenge._id },
        { $set: { status: 'cancelled' } },
      );
      await audit(
        { action: 'link_refused', outcome: 'refused', reason: 'ALREADY_LINKED', user: user._id },
        now,
      );
      throw new ApiError(
        409,
        'WHATSAPP_ALREADY_LINKED',
        'This account or this WhatsApp number is already connected. Disconnect the existing connection first.',
      );
    }
    // A new identity behind the chat: earlier conversation context is never reused.
    await WhatsappContact.updateOne(
      { _id: challenge.contact },
      { $inc: { contextEpoch: 1 }, $set: { summary: '' } },
    );
    await audit(
      {
        action: 'link_confirmed',
        outcome: 'success',
        user: user._id,
        contact: challenge.contact,
      },
      now,
    );
    return status(user, now).then((s) => ({ ...s, linkId: String(link._id) }));
  }

  async function reject(user, id, now = new Date()) {
    const scope = ownedChallenge(user, id);
    const updated = await WhatsappLinkChallenge.findOneAndUpdate(
      { ...scope, status: op({ $in: ['issued', 'claimed'] }) },
      { $set: { status: 'rejected', finishedAt: now } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw notFound();
    await audit(
      {
        action: 'link_rejected',
        outcome: 'info',
        user: user._id,
        contact: updated.contact ?? null,
        reason: updated.contact ? 'NOT_MY_NUMBER' : 'CANCELLED',
      },
      now,
    );
    return status(user, now);
  }

  async function revokeLink(link, reason, now = new Date()) {
    const result = await WhatsappLink.updateOne(
      { _id: link._id, status: 'active' },
      { $set: { status: 'revoked', revokedAt: now, revokedReason: reason } },
    );
    if (result.modifiedCount === 1) {
      await WhatsappContact.updateOne(
        { _id: link.contact },
        { $inc: { contextEpoch: 1 }, $set: { summary: '' } },
      );
      await audit(
        {
          action: 'link_revoked',
          outcome: 'success',
          reason,
          user: link.user,
          contact: link.contact,
        },
        now,
      );
    }
    return result.modifiedCount === 1;
  }

  async function expire(link, now) {
    const result = await WhatsappLink.updateOne(
      { _id: link._id, status: 'active' },
      { $set: { status: 'expired', revokedAt: now, revokedReason: 'expired' } },
    );
    if (result.modifiedCount === 1) {
      await WhatsappContact.updateOne({ _id: link.contact }, { $inc: { contextEpoch: 1 } });
      await audit(
        {
          action: 'link_revoked',
          outcome: 'info',
          reason: 'expired',
          user: link.user,
          contact: link.contact,
        },
        now,
      );
    }
  }

  /** The customer disconnects WhatsApp from account settings. */
  async function revoke(user, now = new Date()) {
    const link = await WhatsappLink.findOne({ user: user._id, status: 'active' }).lean();
    if (!link) throw ApiError.notFound('No WhatsApp number is connected');
    await revokeLink(link, 'customer', now);
    return status(user, now);
  }

  // ---- WhatsApp side -------------------------------------------------------------------------

  /**
   * "LINK <code>" from a verified WhatsApp chat. Returns { outcome } — never whether a code
   * belongs to some account beyond "valid / not valid".
   */
  async function claim(contact, rawCode, now = new Date()) {
    const since = new Date(now.getTime() - HOUR);
    const failures = (contact.linkFailures ?? []).filter((d) => new Date(d) > since);
    if (failures.length >= LINK_FAILURES_PER_HOUR) {
      await audit(
        { action: 'link_code_failed', outcome: 'refused', reason: 'LOCKED', contact: contact._id },
        now,
      );
      return { outcome: 'locked' };
    }
    const fail = async (reason) => {
      await WhatsappContact.updateOne(
        { _id: contact._id },
        { $push: { linkFailures: { $each: [now], $slice: -10 } } },
      );
      await audit(
        { action: 'link_code_failed', outcome: 'refused', reason, contact: contact._id },
        now,
      );
      return { outcome: 'invalid' };
    };
    const code = canonicalLinkCode(rawCode);
    if (!code) return fail('MALFORMED');
    const candidate = await WhatsappLinkChallenge.findOne({
      codeHash: linkCodeHash(env, code),
      status: 'issued',
      expiresAt: op({ $gt: now }),
    }).lean();
    if (!candidate) return fail('INVALID_OR_EXPIRED');
    const existing = await WhatsappLink.findOne({
      contact: contact._id,
      status: 'active',
      expiresAt: op({ $gt: now }),
    }).lean();
    if (existing) {
      await WhatsappLinkChallenge.updateOne(
        { _id: candidate._id, status: 'issued' },
        { $set: { status: 'cancelled', finishedAt: now } },
      );
      const same = String(existing.user) === String(candidate.user);
      await audit(
        {
          action: 'link_refused',
          outcome: 'refused',
          reason: same ? 'ALREADY_LINKED_SAME' : 'CONTACT_LINKED_ELSEWHERE',
          contact: contact._id,
          user: candidate.user,
        },
        now,
      );
      return { outcome: same ? 'already_linked' : 'linked_elsewhere' };
    }
    // Single use: one chat claims the challenge, atomically.
    const claimed = await WhatsappLinkChallenge.findOneAndUpdate(
      { _id: candidate._id, status: 'issued', expiresAt: op({ $gt: now }) },
      {
        $set: {
          status: 'claimed',
          contact: contact._id,
          phoneLast4: contact.phoneLast4,
          idKind: contact.idKind ?? 'phone',
          claimedAt: now,
          confirmBy: new Date(now.getTime() + CONFIRM_WINDOW_MS),
        },
      },
      { returnDocument: 'after' },
    ).lean();
    if (!claimed) return fail('RACE_LOST');
    await audit(
      { action: 'link_code_claimed', outcome: 'success', contact: contact._id, user: claimed.user },
      now,
    );
    return { outcome: 'claimed', confirmBy: claimed.confirmBy };
  }

  /** DISCONNECT typed in WhatsApp. */
  async function revokeFromWhatsapp(contact, now = new Date()) {
    const link = await WhatsappLink.findOne({ contact: contact._id, status: 'active' }).lean();
    if (!link) return false;
    return revokeLink(link, 'whatsapp_command', now);
  }

  /**
   * The verified customer behind a chat, re-validated for EVERY private turn: link active
   * and unexpired; account exists, active, customer, e-mail verified; no password change
   * since the link was made (which revokes it). Returns { link, user } or null.
   */
  async function activeLinkFor(contact, now = new Date()) {
    const link = await WhatsappLink.findOne({ contact: contact._id, status: 'active' }).lean();
    if (!link) return null;
    if (new Date(link.expiresAt) <= now) {
      await expire(link, now);
      return null;
    }
    const user = await User.findById(link.user);
    const reason = eligibility(user);
    if (reason) {
      await revokeLink(
        link,
        reason === 'ACCOUNT_NOT_ACTIVE' ? 'account_disabled' : reason.toLowerCase(),
        now,
      );
      await audit(
        {
          action: 'authorization_failed',
          outcome: 'refused',
          reason,
          contact: contact._id,
          user: link.user,
        },
        now,
      );
      return null;
    }
    if (user.passwordChangedAt && new Date(user.passwordChangedAt) > new Date(link.linkedAt)) {
      await revokeLink(link, 'password_changed', now);
      return null;
    }
    return { link, user };
  }

  return {
    status,
    issue,
    confirm,
    reject,
    revoke,
    claim,
    revokeFromWhatsapp,
    activeLinkFor,
  };
}

/**
 * Security hook: revokes every active WhatsApp link of an account (password reset or
 * change, account disabled). Safe to call when the module is unused.
 */
export async function revokeWhatsappLinksForUser(userId, reason, now = new Date()) {
  const links = await WhatsappLink.find({ user: userId, status: 'active' }).lean();
  for (const link of links) {
    const result = await WhatsappLink.updateOne(
      { _id: link._id, status: 'active' },
      { $set: { status: 'revoked', revokedAt: now, revokedReason: reason } },
    );
    if (result.modifiedCount === 1) {
      await WhatsappContact.updateOne(
        { _id: link.contact },
        { $inc: { contextEpoch: 1 }, $set: { summary: '' } },
      );
      await audit(
        {
          action: 'link_revoked',
          outcome: 'success',
          reason,
          user: link.user,
          contact: link.contact,
        },
        now,
      );
    }
  }
  return links.length;
}
