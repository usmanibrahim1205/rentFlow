import FormMessage from '../../components/form/FormMessage.jsx';
import SubmitButton from '../../components/form/SubmitButton.jsx';
import TextField from '../../components/form/TextField.jsx';
import { useProfileForm } from './useProfileForm.js';
import PreferencesSection from '../notifications/PreferencesSection.jsx';

const ROLE_LABELS = { customer: 'Customer', vendor: 'Vendor staff' };

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' });

/** Vendor profile view and edit (customers use CustomerProfilePage since Phase 9C). */
export default function ProfilePage() {
  const { user, fullName, setFullName, fieldErrors, message, pending, handleSubmit } =
    useProfileForm();

  return (
    <section className="max-w-xl py-12">
      <h1 className="text-2xl font-semibold tracking-tight">Your profile</h1>

      <dl className="mt-8 grid grid-cols-[8rem_1fr] gap-y-3 border-y border-line py-5 text-sm">
        <dt className="text-muted">Email</dt>
        <dd className="break-all">{user.email}</dd>
        <dt className="text-muted">Account type</dt>
        <dd>{ROLE_LABELS[user.role] ?? user.role}</dd>
        <dt className="text-muted">Member since</dt>
        <dd>{dateFormat.format(new Date(user.createdAt))}</dd>
      </dl>

      <form noValidate onSubmit={handleSubmit} className="mt-8 max-w-sm space-y-5">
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
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save changes
        </SubmitButton>
      </form>
      <p className="mt-6 text-xs text-muted">
        Changing your email address or password is not available yet.
      </p>
      {user.role === 'customer' && <PreferencesSection />}
    </section>
  );
}
