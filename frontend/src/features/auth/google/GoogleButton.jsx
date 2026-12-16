import { LoaderCircle } from 'lucide-react';
import FormMessage from '../../../components/form/FormMessage.jsx';
import { formErrorsFrom } from '../../../lib/forms.js';
import { useGoogleAvailability, useStartGoogle } from './useGoogleSignIn.js';

/** Google's four-colour "G" mark (sign-in button branding). */
function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="size-5 shrink-0">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * "Continue with Google" for the customer sign-in and registration pages. Renders
 * nothing when the API has Google sign-in switched off. `returnTo` is a same-site path
 * the API re-validates before redirecting there.
 */
export default function GoogleButton({ returnTo, label = 'Continue with Google' }) {
  const available = useGoogleAvailability();
  const { start, pending, error } = useStartGoogle();
  if (!available) return null;
  return (
    <div className="mt-5 space-y-3">
      <div className="flex items-center gap-3 text-xs text-muted" aria-hidden="true">
        <span className="h-px flex-1 bg-line" />
        or continue with
        <span className="h-px flex-1 bg-line" />
      </div>
      <button
        type="button"
        onClick={() => start({ intent: 'login', returnTo })}
        disabled={pending}
        aria-busy={pending || undefined}
        className="flex min-h-11 w-full items-center justify-center gap-3 rounded-xl border border-linen bg-porcelain px-4 text-sm font-bold text-ink shadow-card transition-colors hover:bg-canvas disabled:opacity-60"
      >
        {pending ? (
          <LoaderCircle aria-hidden="true" className="size-5 animate-spin" />
        ) : (
          <GoogleMark />
        )}
        {pending ? 'Opening Google…' : label}
      </button>
      <p className="text-xs text-muted">
        RentFlow only receives your name, email address and Google account ID — no access to your
        Gmail, Drive or Calendar.
      </p>
      {error && <FormMessage>{formErrorsFrom(error).message}</FormMessage>}
    </div>
  );
}

export { GoogleMark };
