import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { User } from '../users/user.model.js';
import { Session } from './session.model.js';

const JWT_OPTIONS = Object.freeze({
  algorithm: 'HS256',
  issuer: 'rentflow-api',
  audience: 'rentflow-web',
});

const isObjectId = (value) => typeof value === 'string' && mongoose.isValidObjectId(value);

function verifyToken(token, env) {
  try {
    return jwt.verify(token, env.JWT_SECRET, {
      algorithms: [JWT_OPTIONS.algorithm], // never accept "none" or other algorithms
      issuer: JWT_OPTIONS.issuer,
      audience: JWT_OPTIONS.audience,
    });
  } catch {
    return null; // bad signature, expired, malformed, wrong issuer/audience
  }
}

/** Creates a server-side session and the signed JWT that references it. */
export async function createSession(user, env) {
  const expiresAt = new Date(Date.now() + env.sessionTtlMs);
  const session = await Session.create({ user: user._id, expiresAt });

  const token = jwt.sign({ sid: session.id }, env.JWT_SECRET, {
    ...JWT_OPTIONS,
    subject: user.id,
    expiresIn: Math.floor(env.sessionTtlMs / 1000),
  });

  return { token, expiresAt };
}

/**
 * Resolves a session cookie to an active user. Returns null unless the JWT is
 * valid AND its session still exists AND the user is still active.
 */
export async function resolveSession(token, env) {
  const claims = verifyToken(token, env);
  if (!claims || !isObjectId(claims.sid) || !isObjectId(claims.sub)) return null;

  const session = await Session.findById(claims.sid).lean();
  if (!session || session.user.toString() !== claims.sub || session.expiresAt <= new Date()) {
    return null;
  }

  const user = await User.findById(claims.sub);
  if (!user || user.status !== 'active') return null;

  return { user, sessionId: session._id.toString(), expiresAt: session.expiresAt };
}

/** Deletes the session a token refers to, making that token unusable. */
export async function revokeSessionToken(token, env) {
  const claims = verifyToken(token, env);
  if (claims && isObjectId(claims.sid)) {
    await Session.deleteOne({ _id: claims.sid });
  }
}
