import { useState } from 'react';
import { checks, formErrorsFrom, validateFields } from '../../lib/forms.js';
import { useAuth } from '../auth/AuthContext.js';

/**
 * Profile edit state and submission, shared by the customer and vendor profile pages.
 * `handleSubmit` resolves to whether the profile was saved.
 */
export function useProfileForm() {
  const { user, updateProfile } = useAuth();
  const [fullName, setFullName] = useState(user.fullName);
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState({ tone: 'error', text: '' });
  const [pending, setPending] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateFields({ fullName }, { fullName: checks.fullName });
    setFieldErrors(errors);
    setMessage({ tone: 'error', text: '' });
    if (Object.keys(errors).length > 0) return false;

    setPending(true);
    try {
      const updated = await updateProfile({ fullName });
      setFullName(updated.fullName);
      setMessage({ tone: 'success', text: 'Profile updated.' });
      return true;
    } catch (error) {
      const result = formErrorsFrom(error);
      setFieldErrors(result.fieldErrors);
      setMessage({ tone: 'error', text: result.message });
      return false;
    } finally {
      setPending(false);
    }
  }

  return { user, fullName, setFullName, fieldErrors, message, pending, handleSubmit };
}
