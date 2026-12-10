# Google sign-in (Batch A)

Customers can create an account, sign in, and link or unlink Google from
**Account → Profile → Sign-in methods**. Vendor (staff) accounts never use Google.
Password sign-in is unchanged. Without credentials the feature is off: the buttons are hidden
and `/auth/google/*` reports `GOOGLE_AUTH_UNAVAILABLE`.

> **Status:** implemented and tested against a simulated Google provider and against
> `google-auth-library`'s real ID-token verification with locally generated keys. A sign-in
> with a real Google account has **not** been tried, because no OAuth client exists yet.
> Do that once, end to end, before calling it ready for production.

## 1. Create the OAuth client (Google Cloud Console)

1. Open <https://console.cloud.google.com/>, then create or select a project.
2. Go to **APIs & Services → OAuth consent screen**:
   - User type **External**. Fill in the app name (RentFlow), the support e-mail and the
     developer contact.
   - Scopes: add only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`.
     These are non-sensitive, so Google does not need to verify the app for them.
   - While the app is in **Testing**, only the listed test users can sign in. Publish it
     ("In production") before real customers use it.
3. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins**:
     - development: `http://localhost:5173`
     - production: `https://<your-domain>`
   - **Authorized redirect URIs** (the backend callback; it must match exactly):
     - development: `http://localhost:5000/api/v1/auth/google/callback`
     - production: `https://<your-domain>/api/v1/auth/google/callback`
4. Copy the client ID and the client secret.

## 2. Configure RentFlow

Set these in `backend/.env` (development) or in the production env file. Never commit them.
Never put them in the frontend: the browser only ever sees Google's authorization URL.

| Variable | Required | Notes |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | with the secret | must end in `.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | with the ID | set both or neither; startup fails otherwise |
| `GOOGLE_REDIRECT_URI` | no | defaults to `http://localhost:<PORT>/api/v1/auth/google/callback` in development and `<APP_BASE_URL origin>/api/v1/auth/google/callback` in production; production requires `https` |
| `GOOGLE_AUTH_RATE_LIMIT_MAX` | no | Google sign-in starts per IP per 15 minutes (default 30) |

Restart the backend. `GET /api/v1/auth/providers` then returns `{ "google": true }`.

## 3. How it works

1. **Start** (`POST /auth/google/start`, CSRF-protected): the server creates a single-use
   attempt (random `state`, `nonce` and PKCE verifier) that lasts 10 minutes. The attempt is
   bound to an HTTP-only cookie and stored as a hash. The browser goes to Google with
   `scope=openid email profile`, `code_challenge_method=S256` and `prompt=select_account`.
2. **Callback** (`GET /auth/google/callback`): the attempt is consumed first, atomically, by
   cookie and state. A replayed, expired or foreign callback finds nothing. The code is
   exchanged with the PKCE verifier, then the ID token is verified on the server: signature,
   `iss`, `aud`, `azp`, `exp`/`iat` (5-minute skew), `nonce`, `sub` and
   `email_verified = true`.
3. **Result**:
   - **Known Google account** (`google.sub` already linked): a normal RentFlow session starts.
     The rotation, CSRF and cookies are the same as for password sign-in.
   - **New Google account**: a 15-minute sign-up ticket. The customer confirms their name and
     accepts the terms on `/register/google`; the account is then created as a customer with
     no password. The e-mail counts as verified only when Google is authoritative for it
     (Gmail, or a Workspace `hd` domain). Otherwise RentFlow sends its own confirmation.
   - **E-mail already used by a RentFlow account**: refused (`account_exists`). **Accounts are
     never linked by e-mail match.** The owner signs in with their password and links Google
     from their profile.
4. **Link** requires a signed-in customer, the current password and a CSRF-protected POST.
   The callback must come back to the same session. **Unlink** is refused while Google is
   the account's only sign-in method; the customer sets a password first.
   A password reset on an account whose e-mail was never verified also removes its Google
   link, together with every session. The reset proves who owns the address, so a Google
   account linked by someone else beforehand (account pre-hijacking) cannot keep access.
5. `returnTo` accepts same-site paths only: no `//`, no backslashes, no `/api`, no auth pages.
   This prevents open redirects.

Security events (`google_signin`, `google_signin_failed`, `google_linked`,
`google_link_failed`, `google_unlinked`) are written to the account-security audit log
without tokens or codes.

## 4. Testing

`backend/tests/googleAuth.test.js` uses a fake provider and never calls Google. One test
verifies real RS256 ID tokens with `google-auth-library` against a local key set. To try the
real flow in development: configure a client with the development origin and redirect URI,
add your Google account as a test user, start backend and frontend, and use
**Continue with Google** on `/login`.
