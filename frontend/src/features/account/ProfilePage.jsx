import Link from '../../components/ui/Link.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import SectionHeader from '../../components/ui/SectionHeader.jsx';
import { useProfileForm } from './useProfileForm.js';

const ROLE_LABELS = { customer: 'Customer', vendor: 'Vendor staff' };
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' });

/** `/vendor/account` — the vendor's own profile (shared form logic with the customer profile). */
export default function ProfilePage() {
  const { user, fullName, setFullName, fieldErrors, message, pending, handleSubmit } =
    useProfileForm();

  return (
    <div className="max-w-3xl pb-12">
      <PageHeader title="Your profile" meta={<span>Your staff account in this shop.</span>} />

      <section aria-labelledby="details-heading">
        <SectionHeader id="details-heading" title="Account details" rule={false} />
        <dl className="grid max-w-xl gap-x-6 border-y border-line text-sm sm:grid-cols-[9rem_1fr]">
          <dt className="pt-3 text-muted sm:py-3">Email</dt>
          <dd className="pb-3 break-all sm:py-3">{user.email}</dd>
          <dt className="border-t border-line pt-3 text-muted sm:py-3">Account type</dt>
          <dd className="pb-3 sm:border-t sm:border-line sm:py-3">
            {ROLE_LABELS[user.role] ?? user.role}
          </dd>
          <dt className="border-t border-line pt-3 text-muted sm:py-3">Member since</dt>
          <dd className="pb-3 sm:border-t sm:border-line sm:py-3">
            {dateFormat.format(new Date(user.createdAt))}
          </dd>
        </dl>
        <p className="mt-3 max-w-xl type-caption text-muted">
          Changing your email address or password is not available yet.
        </p>
      </section>

      <section aria-labelledby="name-heading" className="pt-8">
        <SectionHeader
          id="name-heading"
          title="Your name"
          description="Shown to colleagues in records you create, such as support replies."
        />
        <form noValidate onSubmit={handleSubmit} className="max-w-sm space-y-4">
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

      <p className="pt-8 text-sm text-ink-soft">
        Alerts for the shop are under{' '}
        <Link to="/vendor/notifications" className="underline underline-offset-4">
          Notifications
        </Link>
        .
      </p>
    </div>
  );
}
