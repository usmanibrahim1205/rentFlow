import { api } from '../../lib/api/client.js';

export const authApi = {
  /** Restores the session from the HTTP-only cookie. Rejects with 401 when signed out. */
  me: (options) => api.get('/auth/me', options),
  login: ({ email, password, portal }) => api.post('/auth/login', { email, password, portal }),
  register: ({ fullName, email, password }) =>
    api.post('/auth/register', { fullName, email, password }),
  logout: () => api.post('/auth/logout'),
  updateProfile: ({ fullName }) => api.patch('/users/me', { fullName }),
};
