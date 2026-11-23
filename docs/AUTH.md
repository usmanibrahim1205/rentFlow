# Authentication and access control

This document describes how RentFlow authenticates users and enforces roles (Phase 2).

## Roles

| Role       | Who                  | How the account is created                                      |
| ---------- | -------------------- | --------------------------------------------------------------- |
| `customer` | People renting gear  | Public registration (`POST /api/v1/auth/register`)              |
| `vendor`   | The business's staff | `npm run vendor:create -w backend` (development bootstrap only) |

Public registration can never create a vendor: the request schema is strict (an extra `role`
field is rejected with 422) and the server hard-codes `role: 'customer'`.

The vendor bootstrap script refuses to run when `NODE_ENV=production`, refuses non-local
MongoDB hosts unless `--allow-remote-db` is passed, never modifies an existing account, and
reads the password from a hidden prompt (or `VENDOR_PASSWORD` for automation) so it does not
end up in shell history.

## User model (`users` collection)

| Field          | Notes                                                         |
| -------------- | ------------------------------------------------------------- |
| `email`        | Trimmed, lowercased, ≤ 254 chars, **unique index**            |
| `fullName`     | Trimmed, whitespace collapsed, 2–100 chars, no markup/control |
| `passwordHash` | Argon2id PHC string; `select: false`; never serialised        |
| `role`         | `customer` \| `vendor`                                        |
| `status`       | `active` \| `disabled` (disabled accounts cannot sign in)     |
| `createdAt`    | Mongoose timestamps                                           |
| `updatedAt`    | Mongoose timestamps                                           |

Because emails are stored lowercased, the plain unique index enforces case-insensitive
uniqueness. A race between two simultaneous registrations is caught by the index (E11000 →
409 `EMAIL_IN_USE`).

## Passwords

- Argon2id with the OWASP baseline parameters: 19 MiB memory, 2 iterations, 1 lane.
- 8–128 characters. The upper bound keeps hashing cost bounded.
- Sign-in for an unknown email still runs an Argon2 verification against a dummy hash, so
  response time does not reveal whether an account exists.

## Sessions: signed JWT + server-side session record

On sign-in or registration the server:

1. creates a `sessions` document `{ user, expiresAt }`;
2. signs a JWT (HS256, `JWT_SECRET`) with claims `sub` (user id), `sid` (session id),
   `iss: rentflow-api`, `aud: rentflow-web` and `exp` (default 7 days);
3. sets it in the session cookie.

On every authenticated request the server verifies the JWT (signature, algorithm pinned to
HS256, issuer, audience, expiry), **then** loads the session by `sid` and checks that it
belongs to `sub` and has not expired, **then** loads the user and requires `status: active`.
The role used for authorization is always the one stored in MongoDB, never anything in the
token or the request.

Sign-out deletes the session document, so the JWT is unusable immediately even though it has
not expired. Expired session documents are removed by a TTL index on `expiresAt`. Signing in
again from the same browser revokes that browser's previous session (no session fixation).

### Why this design

A pure stateless JWT cannot be revoked before it expires, which makes "sign out" cosmetic.
A refresh-token system would solve that but adds a second token, rotation and reuse
detection. Here the JWT provides integrity and expiry, and one indexed lookup in `sessions`
makes every session revocable.

Tradeoffs:

- One extra MongoDB read per authenticated request (by `_id`, so it is indexed and cheap).
- No sliding expiry: a session ends `SESSION_TTL_DAYS` after sign-in, then the user signs in
  again.
- "Sign out everywhere", password change and email change are not implemented yet. The
  `user` index on `sessions` is there so a later phase can revoke all of a user's sessions
  with one query.

## Cookies

| Cookie                           | Contents                     | Attributes                                    |
| -------------------------------- | ---------------------------- | --------------------------------------------- |
| `rf_session` (`__Host-` in prod) | Session JWT                  | HttpOnly, SameSite=Lax, Path=/, Max-Age = TTL |
| `rf_csrf` (`__Host-` in prod)    | Random CSRF nonce (32 bytes) | HttpOnly, SameSite=Lax, Path=/, Max-Age = TTL |

- In production both are `Secure` and use the `__Host-` prefix (Secure, Path=/, no Domain),
  so they cannot be set or overwritten by another subdomain.
- In development they are not `Secure`, because the dev servers use plain
  `http://localhost`.
- The frontend never sees the JWT. Nothing auth-related is stored in `localStorage` or
  `sessionStorage`; the CSRF token is held in memory only.
- `SameSite=Lax` requires the frontend and API to be **same-site** in production (for
  example `app.example.com` + `api.example.com`, or one origin behind a reverse proxy). In
  development `localhost:5173` and `localhost:5000` are same-site.

## CSRF protection

Signed double-submit tokens (`backend/src/middleware/csrf.js`):

- `GET /api/v1/auth/csrf` sets the HTTP-only nonce cookie (if missing) and returns
  `csrfToken = HMAC-SHA256(CSRF_SECRET, nonce)`.
- Every `POST`/`PUT`/`PATCH`/`DELETE` under `/api/v1` must send `X-CSRF-Token`. The server
  recomputes the HMAC from the cookie and compares in constant time. Otherwise it returns
  403 `CSRF_INVALID`. This also covers login and registration (login CSRF).
- The nonce is rotated on sign-in, registration and sign-out.
- A malicious site can make the browser send cookies, but it cannot read the token (CORS
  blocks the response) or attach the custom header (the CORS preflight is rejected for
  origins outside `CLIENT_ORIGINS`). `SameSite=Lax` is a second layer.

The frontend client (`frontend/src/lib/api/client.js`) fetches the token lazily, attaches it
to unsafe requests, and on `CSRF_INVALID` fetches a fresh token and retries once.

## Authorization

- `authenticate` (`backend/src/middleware/auth.js`) resolves the session and sets `req.user`.
  It returns 401 `UNAUTHENTICATED` otherwise and clears an invalid cookie.
- `requireRole(...roles)` returns 403 `FORBIDDEN` for other roles.
- `/api/v1/customer/*` and `/api/v1/vendor/*` apply `authenticate` + `requireRole` at the
  router level, so every endpoint added there later is protected by default.
- `/api/v1/users/me` is available to every signed-in role and only ever touches the caller's
  own record.
- The login form's `portal` value is not a role. It narrows which accounts may sign in through
  that form, and a mismatch returns the same generic 401.

Frontend guards (`RequireAuth`) redirect signed-out users to the right sign-in page and show
an access-denied page for the wrong role. They are a UX convenience, not a security boundary.

## Abuse protection

- Sign-in: `LOGIN_RATE_LIMIT_MAX` failed attempts per IP per 15 minutes (successful sign-ins
  are not counted).
- Registration: `REGISTER_RATE_LIMIT_MAX` per IP per hour.
- Global API limit: 300 requests per IP per 15 minutes.
- All failures (unknown email, wrong password, disabled account, wrong portal) return the same
  generic message.
- Registration does answer 409 for an email that is already registered. That is a deliberate
  usability tradeoff and is limited by the registration rate limit.
- Strict Zod schemas reject unknown fields; Mongoose `sanitizeFilter` blocks operator
  injection; request bodies are capped at 100 kB.
- Request logs record method, path and status only. Bodies, cookies and tokens are never
  logged, and 500 responses hide internal details in production.

## Known limitations

- The rate limiter's store is in memory: counts reset on restart and are not shared between
  multiple API instances. Behind a reverse proxy, Express `trust proxy` must be configured so
  limits apply per client IP.
- No email verification, password reset, password change, account lockout per email, MFA or
  "sign out everywhere".
- Vendors can only be created with the development bootstrap script; a production-safe
  staff-management flow belongs to a later phase.
