import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useResource } from '../../lib/useResource.js';
import { authApi } from '../auth/auth.api.js';
import { notificationsApi } from '../notifications/notifications.api.js';

/** Query key of the account's sign-in methods (password, Google). */
export const METHODS_KEY = ['auth', 'methods'];

/** The account's sign-in methods, shared by the security and Google cards (one request). */
export function useSignInMethods() {
  return useQuery({
    queryKey: METHODS_KEY,
    queryFn: ({ signal }) => authApi.methods({ signal }).then((r) => r.methods),
  });
}

/** The saved notification preferences (phone included), shared by the phone and preferences cards. */
export function usePreferences() {
  const resource = useResource(
    (signal) => notificationsApi.preferences({ signal }).then((r) => r.preferences),
    'preferences',
  );
  const [version, setVersion] = useState(0);
  return {
    resource,
    version,
    update(preferences) {
      resource.setData(preferences);
      setVersion((v) => v + 1);
    },
  };
}

/** Marks the Mobile number field of the preferences form ("Add a mobile number" focuses it). */
export const PHONE_FIELD = 'data-phone-field';
