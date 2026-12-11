import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../auth/password.js';
import { Session } from '../auth/session.model.js';
import { User } from '../users/user.model.js';
import {
  audit,
  consumeLinkToken,
  endChallenges,
  issueChallenge,
  peekLinkToken,
} from './challenges.js';
import { revokeWhatsappLinksForUser } from '../whatsapp/linking.service.js';

/**
 * E-mail ownership verification, e-mail change and password recovery (Milestone A).
 * Every operation is audited without secrets; every failure answer is generic where an
 * answer could reveal whether an account exists.
 */

const alreadyVerified = () =>
  new ApiError(409, 'ALREADY_VERIFIED', 'Your email address is already verified.');

/** Sends (or re-sends) the verification link for the pending new address, else the current one. */
export async function sendEmailVerification(
  { env, user, ip = null, notify = null },
  now = new Date(),
) {
  const target = user.pendingEmail ?? user.email;
  if (!user.pendingEmail && user.emailVerifiedAt) throw alreadyVerified();
  try {
    const issued = await issueChallenge(
      { env, user, purpose: 'email_verification', target, ip, notify },
      now,
    );
    await audit(
      {
        user,
        action: 'email_verification_requested',
        channel: 'email',
        address: target,
        ip,
        challenge: issued.challengeId,
      },
      now,
    );
    return issued;
  } catch (error) {
    if (error?.statusCode === 429) {
      await audit(
        {
          user,
          action: 'email_verification_throttled',
          outcome: 'failure',
          reason: error.code,
          ip,
        },
        now,
      );
    }
    throw error;
  }
}

/**
 * Confirms an e-mail address from a link token. Works without a session (the link may be
 * opened on another device). Verifies the current address, or completes a pending change.
 */
export async function confirmEmail({ env, token, ip = null }, now = new Date()) {
  let challenge;
  try {
    challenge = await consumeLinkToken({ env, purpose: 'email_verification', token }, now);
  } catch (error) {
    const peeked = await peekLinkToken(env, 'email_verification', token).catch(() => null);
    await audit(
      {
        user: peeked?.user ?? null,
        action: 'email_verification_failed',
        outcome: 'failure',
        reason: error.code,
        ip,
      },
      now,
    );
    throw error;
  }
  const user = await User.findById(challenge.user);
  const fail = async (reason) => {
    await audit(
      {
        user: challenge.user,
        action: 'email_verification_failed',
        outcome: 'failure',
        reason,
        ip,
        challenge,
      },
      now,
    );
    throw new ApiError(400, 'TOKEN_CANCELLED', 'This link no longer applies to your account.');
  };
  if (!user || user.status !== 'active') return fail('ACCOUNT_INACTIVE');

  if (user.pendingEmail && challenge.target === user.pendingEmail) {
    const previous = user.email;
    let updated;
    try {
      updated = await User.findOneAndUpdate(
        { _id: user._id, pendingEmail: challenge.target },
        { $set: { email: challenge.target, emailVerifiedAt: now, pendingEmail: null } },
        { returnDocument: 'after' },
      );
    } catch (error) {
      if (error?.code === 11000) {
        await audit(
          {
            user,
            action: 'email_verification_failed',
            outcome: 'failure',
            reason: 'EMAIL_IN_USE',
            ip,
            challenge,
          },
          now,
        );
        throw new ApiError(
          409,
          'EMAIL_IN_USE',
          'An account with this email address already exists',
        );
      }
      throw error;
    }
    if (!updated) return fail('PENDING_EMAIL_CHANGED');
    // Recovery links sent to the old address no longer apply.
    await endChallenges(
      { user: user._id, purpose: 'password_reset' },
      'cancelled',
      'Email changed',
      now,
    );
    await audit(
      {
        user,
        action: 'email_changed',
        outcome: 'success',
        channel: 'email',
        address: challenge.target,
        ip,
        challenge,
      },
      now,
    );
    await audit(
      {
        user,
        action: 'email_verified',
        outcome: 'success',
        channel: 'email',
        address: challenge.target,
        ip,
        challenge,
      },
      now,
    );
    return {
      email: updated.email,
      emailVerifiedAt: updated.emailVerifiedAt,
      changed: true,
      previous,
    };
  }

  if (challenge.target === user.email) {
    const updated = await User.findOneAndUpdate(
      { _id: user._id, email: challenge.target },
      [{ $set: { emailVerifiedAt: { $ifNull: ['$emailVerifiedAt', now] } } }],
      { returnDocument: 'after', updatePipeline: true },
    );
    if (!updated) return fail('EMAIL_CHANGED');
    await audit(
      {
        user,
        action: 'email_verified',
        outcome: 'success',
        channel: 'email',
        address: challenge.target,
        ip,
        challenge,
      },
      now,
    );
    return { email: updated.email, emailVerifiedAt: updated.emailVerifiedAt, changed: false };
  }
  return fail('ADDRESS_NO_LONGER_ON_ACCOUNT');
}

/** Starts an e-mail change: the new address must be verified before it replaces the old one. */
export async function requestEmailChange(
  { env, user, email, currentPassword, ip = null, notify = null },
  now = new Date(),
) {
  const withHash = await User.findById(user._id).select('+passwordHash');
  if (!withHash || !(await verifyPassword(withHash.passwordHash, currentPassword))) {
    await audit(
      { user, action: 'email_change_requested', outcome: 'failure', reason: 'BAD_PASSWORD', ip },
      now,
    );
    throw ApiError.validation(
      [{ location: 'body', path: 'currentPassword', message: 'Current password is incorrect' }],
      'Current password is incorrect',
    );
  }
  if (email === user.email) {
    throw ApiError.validation([
      { location: 'body', path: 'email', message: 'This is already your email address' },
    ]);
  }
  if (await User.exists({ email })) {
    throw new ApiError(409, 'EMAIL_IN_USE', 'An account with this email address already exists');
  }
  // Issue first: if it is throttled, nothing about the account changes.
  const issued = await issueChallenge(
    { env, user, purpose: 'email_verification', target: email, ip, notify },
    now,
  );
  await User.updateOne({ _id: user._id }, { $set: { pendingEmail: email } });
  user.pendingEmail = email;
  await audit(
    {
      user,
      action: 'email_change_requested',
      outcome: 'success',
      channel: 'email',
      address: email,
      ip,
      challenge: issued.challengeId,
    },
    now,
  );
  return issued;
}

export async function cancelEmailChange({ user }, now = new Date()) {
  if (!user.pendingEmail) return { cancelled: false };
  await endChallenges(
    { user: user._id, purpose: 'email_verification' },
    'cancelled',
    'Email change cancelled',
    now,
  );
  await User.updateOne({ _id: user._id }, { $set: { pendingEmail: null } });
  user.pendingEmail = null;
  return { cancelled: true };
}

/**
 * Forgot-password request. Never reveals whether the address belongs to an account:
 * the caller answers the same way, at the same time, whatever happens here.
 */
export async function requestPasswordReset(
  { env, email, ip = null, notify = null },
  now = new Date(),
) {
  const user = await User.findOne({ email });
  if (!user || user.status !== 'active') {
    // Comparable work for unknown addresses, and an audit record without a user.
    await verifyAgainstDummy('timing');
    await audit(
      {
        action: 'password_reset_requested',
        outcome: 'failure',
        reason: 'NO_ACTIVE_ACCOUNT',
        channel: 'email',
        address: email,
        ip,
      },
      now,
    );
    return { issued: false };
  }
  try {
    const issued = await issueChallenge(
      { env, user, purpose: 'password_reset', target: user.email, ip, notify },
      now,
    );
    await audit(
      {
        user,
        action: 'password_reset_requested',
        outcome: 'success',
        channel: 'email',
        address: user.email,
        ip,
        challenge: issued.challengeId,
      },
      now,
    );
    return { issued: true, ...issued };
  } catch (error) {
    if (error?.statusCode !== 429) throw error;
    await audit(
      { user, action: 'password_reset_throttled', outcome: 'failure', reason: error.code, ip },
      now,
    );
    return { issued: false };
  }
}

/** Whether a reset link can still be used (no state change). */
export async function checkResetToken({ env, token }, now = new Date()) {
  const challenge = await peekLinkToken(env, 'password_reset', token);
  if (!challenge) return { valid: false, reason: 'TOKEN_INVALID' };
  if (challenge.status === 'consumed') return { valid: false, reason: 'TOKEN_USED' };
  if (challenge.status === 'superseded') return { valid: false, reason: 'TOKEN_SUPERSEDED' };
  if (challenge.status !== 'active') return { valid: false, reason: 'TOKEN_CANCELLED' };
  if (challenge.expiresAt <= now) return { valid: false, reason: 'TOKEN_EXPIRED' };
  return { valid: true, expiresAt: challenge.expiresAt };
}

/**
 * Completes a password reset with a single-use link token (atomic: two concurrent
 * submissions of the same token cannot both succeed). Revokes every session of the
 * account. A completed reset proves control of the account e-mail address.
 */
export async function resetPassword({ env, token, password, ip = null }, now = new Date()) {
  let challenge;
  try {
    challenge = await consumeLinkToken({ env, purpose: 'password_reset', token }, now);
  } catch (error) {
    const peeked = await peekLinkToken(env, 'password_reset', token).catch(() => null);
    await audit(
      {
        user: peeked?.user ?? null,
        action: 'password_reset_failed',
        outcome: 'failure',
        reason: error.code,
        ip,
      },
      now,
    );
    throw error;
  }
  const user = await User.findById(challenge.user);
  if (!user || user.status !== 'active' || user.email !== challenge.target) {
    await audit(
      {
        user: challenge.user,
        action: 'password_reset_failed',
        outcome: 'failure',
        reason: 'ACCOUNT_CHANGED',
        ip,
        challenge,
      },
      now,
    );
    throw new ApiError(400, 'TOKEN_CANCELLED', 'This link no longer applies to your account.');
  }
  const passwordHash = await hashPassword(password);
  // Batch A (account pre-hijacking): if the address was never verified, whoever set the
  // account up did not prove they own it — a Google identity linked to it could belong to
  // a squatter. The reset proves ownership now, so the owner starts from a clean account:
  // the Google link is removed (with every session, below). Verified accounts keep theirs.
  const unlinked = await User.updateOne(
    { _id: user._id, emailVerifiedAt: null, 'google.sub': op({ $exists: true }) },
    { $unset: { google: 1 } },
  );
  if (unlinked.modifiedCount === 1) {
    await audit(
      {
        user,
        action: 'google_unlinked',
        outcome: 'success',
        reason: 'password_reset_unverified_email',
        ip,
      },
      now,
    );
  }
  await User.updateOne(
    { _id: user._id },
    [
      {
        $set: {
          // $literal: an Argon2 PHC string starts with "$", which a pipeline would read as
          // a field path.
          passwordHash: { $literal: passwordHash },
          passwordChangedAt: now,
          emailVerifiedAt: { $ifNull: ['$emailVerifiedAt', now] },
        },
      },
    ],
    { updatePipeline: true },
  );
  const sessions = await Session.deleteMany({ user: user._id });
  // Batch E: a password reset also disconnects WhatsApp (Flo) — the account must be
  // reconnected from a signed-in session.
  await revokeWhatsappLinksForUser(user._id, 'password_changed', now);
  await endChallenges(
    { user: user._id, purpose: 'password_reset' },
    'cancelled',
    'Password was reset',
    now,
  );
  await audit(
    {
      user,
      action: 'password_reset_completed',
      outcome: 'success',
      channel: 'email',
      address: user.email,
      ip,
      challenge,
    },
    now,
  );
  return { reset: true, sessionsRevoked: sessions.deletedCount };
}
