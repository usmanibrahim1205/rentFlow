import { ApiError } from '../../utils/ApiError.js';
import { User } from '../users/user.model.js';
import { createUser } from '../users/users.service.js';
import { startBrowserSession } from './browserSession.js';
import { clearSessionCookie, cookieNames } from './cookies.js';
import { verifyAgainstDummy, verifyPassword } from './password.js';
import { revokeSessionToken } from './sessions.js';
import {
  cancelEmailChange,
  checkResetToken,
  confirmEmail,
  requestEmailChange,
  requestPasswordReset,
  resetPassword,
  sendEmailVerification,
} from '../accountSecurity/accountSecurity.service.js';
import { audit } from '../accountSecurity/challenges.js';
import { createSecurityNotifier } from '../accountSecurity/notify.js';

/** The generic answer to a forgot-password request, whatever happened. */
export const FORGOT_PASSWORD_MESSAGE =
  'If an account uses that email address, we have sent it a link to reset the password. The link expires soon and can be used once.';

const challengeView = (issued) => ({
  expiresAt: issued.expiresAt,
  retryAfterSeconds: issued.retryAfterSeconds,
});

const invalidCredentials = () =>
  new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password');

export function createAuthController({ env, csrf }) {
  const sessionCookie = cookieNames(env).session;
  const notify = createSecurityNotifier(env);

  /** Revokes any existing session, then starts a fresh one (prevents session fixation). */
  const startSession = (req, res, user) => startBrowserSession({ req, res, env, csrf, user });

  return {
    async register(req, res) {
      // The schema rejects any `role` field; public sign-up always creates customers.
      const user = await createUser(req.body, 'customer');
      await startSession(req, res, user);
      await audit({ user, action: 'account_registered', outcome: 'success', ip: req.ip });
      // Milestone A: the new address is challenged straight away. A delivery problem must
      // never undo a successful registration; the account can ask for a new link.
      let verification = null;
      try {
        verification = challengeView(
          await sendEmailVerification({ env, user, ip: req.ip, notify }),
        );
      } catch (error) {
        if (error?.statusCode !== 429)
          console.error('[auth] verification not queued:', error?.message);
      }
      res.status(201).json({ user, verification });
    },

    async login(req, res) {
      const { email, password, portal } = req.body;
      const user = await User.findOne({ email }).select('+passwordHash');

      // A Google-only account has no password (Batch A): it fails like an unknown email,
      // after the same hashing work, so the response does not reveal how it signs in.
      const passwordOk = user?.passwordHash
        ? await verifyPassword(user.passwordHash, password)
        : await verifyAgainstDummy(password);

      // Same response for unknown email, wrong password, disabled account and
      // wrong portal, so the endpoint does not reveal which accounts exist.
      if (!passwordOk || user.status !== 'active' || user.role !== portal) {
        throw invalidCredentials();
      }

      await startSession(req, res, user);
      res.json({ user });
    },

    async logout(req, res) {
      const token = req.cookies?.[sessionCookie];
      if (token) await revokeSessionToken(token, env);
      clearSessionCookie(res, env);
      csrf.rotate(res);
      res.status(204).end();
    },

    me(req, res) {
      res.json({ user: req.user, session: { expiresAt: req.auth.expiresAt } });
    },

    // ---- e-mail verification and change (Milestone A) -------------------------------------

    async resendVerification(req, res) {
      const issued = await sendEmailVerification({ env, user: req.user, ip: req.ip, notify });
      res.status(202).json({ verification: challengeView(issued) });
    },

    async verifyEmail(req, res) {
      const result = await confirmEmail({ env, token: req.body.token, ip: req.ip });
      res.json({
        verified: true,
        email: result.email,
        emailVerifiedAt: result.emailVerifiedAt,
        changed: result.changed,
      });
    },

    async requestEmailChange(req, res) {
      const issued = await requestEmailChange({
        env,
        user: req.user,
        email: req.body.email,
        currentPassword: req.body.currentPassword,
        ip: req.ip,
        notify,
      });
      res
        .status(202)
        .json({ pendingEmail: req.user.pendingEmail, verification: challengeView(issued) });
    },

    async cancelEmailChange(req, res) {
      res.json(await cancelEmailChange({ user: req.user }));
    },

    // ---- password recovery (Milestone A) --------------------------------------------------

    forgotPassword(req, res) {
      // Answered before any lookup, so neither the response nor its timing reveals whether
      // the address has an account. The work continues in the background.
      requestPasswordReset({ env, email: req.body.email, ip: req.ip, notify }).catch((error) =>
        console.error('[auth] password reset request failed:', error?.message),
      );
      res.status(202).json({ message: FORGOT_PASSWORD_MESSAGE });
    },

    async checkResetToken(req, res) {
      res.set('Cache-Control', 'no-store');
      res.json(await checkResetToken({ env, token: req.body.token }));
    },

    async resetPassword(req, res) {
      const result = await resetPassword({
        env,
        token: req.body.token,
        password: req.body.password,
        ip: req.ip,
      });
      // Every session was revoked (including this browser's, if it had one).
      clearSessionCookie(res, env);
      csrf.rotate(res);
      res.json({ reset: result.reset });
    },

    csrfToken(req, res) {
      res.set('Cache-Control', 'no-store');
      res.json({ csrfToken: csrf.issueToken(req, res) });
    },
  };
}
