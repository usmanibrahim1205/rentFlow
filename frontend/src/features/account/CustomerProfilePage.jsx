import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import PreferencesSection from '../notifications/PreferencesSection.jsx';
import AccountHeader from './AccountHeader.jsx';
import { useProfileForm } from './useProfileForm.js';

const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' });

/** `/account` — the customer's profile: existing editable field and notification preferences. */
export default function CustomerProfilePage() {
  const { user, fullName, setFullName, fieldErrors, message, pending, handleSubmit } =
    useProfileForm();

  return (
    <div>
      <AccountHeader overline="Account" title="Your profile" />

      <section aria-labelledby="details-heading" className="py-8">
        <h2 id="details-heading" className="type-section">
          Account details
        </h2>
        <dl className="mt-4 grid max-w-xl gap-x-6 border-y border-line text-sm sm:grid-cols-[9rem_1fr]">
          <dt className="pt-3 text-muted sm:py-3">Email</dt>
          <dd className="pb-3 break-all sm:py-3">{user.email}</dd>
          <dt className="border-t border-line pt-3 text-muted sm:py-3">Member since</dt>
          <dd className="pb-3 sm:border-t sm:border-line sm:py-3">
            {dateFormat.format(new Date(user.createdAt))}
          </dd>
        </dl>
        <p className="mt-3 text-xs text-muted">
          Changing your email address or password is not available yet.
        </p>
      </section>

      <section aria-labelledby="name-heading" className="border-t border-line py-8">
        <h2 id="name-heading" className="type-section">
          Your name
        </h2>
        <p className="mt-1 text-sm text-ink-soft">
          Used on your reservations and by the rental team.
        </p>
        <form noValidate onSubmit={handleSubmit} className="mt-5 max-w-sm space-y-4">
          <FormMessage tone={message.tone}>{message.text}</FormMessage>
          <TextField
            label="Full name"
            name="fullName"
            autoComplete="name"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            error={fieldErrors.fullName}
            required
          />
          <Button type="submit" loading={pending} loadingLabel="Saving…">
            Save changes
          </Button>
        </form>
      </section>

      <PreferencesSection />
    </div>
  );
}
