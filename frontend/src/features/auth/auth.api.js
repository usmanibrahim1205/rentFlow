import { api } from '../../lib/api/client.js';

export const authApi = {
  /** Restores the session from the HTTP-only cookie. Rejects with 401 when signed out. */
  me: (options) => api.get('/auth/me', options),
  login: ({ email, password, portal }) => api.post('/auth/login', { email, password, portal }),
  register: ({ fullName, email, password }) =>
    api.post('/auth/register', { fullName, email, password }),
  logout: () => api.post('/auth/logout'),
  updateProfile: ({ fullName }) => api.patch('/users/me', { fullName }),

  // ---- account security (Milestone A) ------------------------------------------------------
  // Link tokens travel in the request body only (never in a URL the server sees).
  verifyEmail: (token) => api.post('/auth/email/verify', { token }),
  resendVerification: () => api.post('/auth/email/verification'),
  changeEmail: ({ email, currentPassword }) =>
    api.post('/auth/email/change', { email, currentPassword }),
  cancelEmailChange: () => api.delete('/auth/email/change'),
  forgotPassword: (email) => api.post('/auth/password/forgot', { email }),
  checkResetToken: (token) => api.post('/auth/password/reset/check', { token }),
  resetPassword: ({ token, password }) => api.post('/auth/password/reset', { token, password }),

  // ---- Google sign-in (Batch A) ------------------------------------------------------------
  providers: (options) => api.get('/auth/providers', options),
  methods: (options) => api.get('/auth/methods', options),
  /** Returns `{ url }` on Google; the browser then navigates there. */
  startGoogle: ({ intent = 'login', returnTo, currentPassword }) =>
    api.post('/auth/google/start', {
      intent,
      ...(returnTo && { returnTo }),
      ...(currentPassword && { currentPassword }),
    }),
  googleSignup: (options) => api.get('/auth/google/signup', options),
  completeGoogleSignup: ({ fullName }) => api.post('/auth/google/signup', { fullName }),
  cancelGoogleSignup: () => api.delete('/auth/google/signup'),
  unlinkGoogle: () => api.delete('/auth/google'),
};
