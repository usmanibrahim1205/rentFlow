import { ApiError } from '../../utils/ApiError.js';
import { User } from '../users/user.model.js';
import { createUser } from '../users/users.service.js';
import { clearSessionCookie, cookieNames, setSessionCookie } from './cookies.js';
import { verifyAgainstDummy, verifyPassword } from './password.js';
import { createSession, revokeSessionToken } from './sessions.js';

const invalidCredentials = () =>
  new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password');

export function createAuthController({ env, csrf }) {
  const sessionCookie = cookieNames(env).session;

  /** Revokes any existing session, then starts a fresh one (prevents session fixation). */
  async function startSession(req, res, user) {
    const previous = req.cookies?.[sessionCookie];
    if (previous) await revokeSessionToken(previous, env);

    const { token } = await createSession(user, env);
    setSessionCookie(res, env, token);
    csrf.rotate(res);
  }

  return {
    async register(req, res) {
      // The schema rejects any `role` field; public sign-up always creates customers.
      const user = await createUser(req.body, 'customer');
      await startSession(req, res, user);
      res.status(201).json({ user });
    },

    async login(req, res) {
      const { email, password, portal } = req.body;
      const user = await User.findOne({ email }).select('+passwordHash');

      const passwordOk = user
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

    csrfToken(req, res) {
      res.set('Cache-Control', 'no-store');
      res.json({ csrfToken: csrf.issueToken(req, res) });
    },
  };
}
