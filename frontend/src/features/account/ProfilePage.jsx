import { Bell, Lock } from 'lucide-react';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import ActionRow from '../../components/ui/ActionRow.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { KeyValueList } from '../inventory/ui.jsx';
import EmailSecuritySection from './EmailSecuritySection.jsx';
import { useProfileForm } from './useProfileForm.js';

const ROLE_LABELS = { customer: 'Customer', vendor: 'Vendor staff' };
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' });
const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || '?';

/** `/vendor/account` — the vendor's own profile (shared form logic with the customer profile). */
export default function ProfilePage() {
  const { user, fullName, setFullName, fieldErrors, message, pending, handleSubmit } =
    useProfileForm();

  return (
    <div className="max-w-4xl space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader title="Your profile" description="Your staff account in this shop." />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card aria-labelledby="details-heading" className="p-4 sm:p-5">
          <div className="mb-4 flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-carbon text-sm font-semibold text-brand-mark"
            >
              {initials(user.fullName)}
            </span>
            <div className="min-w-0">
              <h2 id="details-heading" className="text-base font-semibold text-ink">
                Account details
              </h2>
              <p className="truncate text-[0.8125rem] text-muted">{user.fullName}</p>
            </div>
          </div>
          <KeyValueList
            items={[
              { label: 'Email', value: <span className="break-all">{user.email}</span> },
              { label: 'Account type', value: ROLE_LABELS[user.role] ?? user.role },
              { label: 'Member since', value: dateFormat.format(new Date(user.createdAt)) },
            ]}
          />
          <div className="mt-4 border-t border-line pt-4">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
              <Lock aria-hidden="true" strokeWidth={1.75} className="size-4" />
              Email and password
            </h3>
            <EmailSecuritySection />
          </div>
        </Card>

        <Card aria-labelledby="name-heading" className="p-4 sm:p-5">
          <CardHeader
            id="name-heading"
            title="Your name"
            description="Shown to colleagues in records you create, such as support replies."
            className="mb-4"
          />
          <form noValidate onSubmit={handleSubmit} className="space-y-4">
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
            <div className="flex justify-end border-t border-line pt-4">
              <Button type="submit" loading={pending} loadingLabel="Saving…">
                Save changes
              </Button>
            </div>
          </form>
        </Card>
      </div>

      <Card className="px-4 py-2 sm:px-5" aria-label="Related">
        <ul className="divide-y divide-line">
          <ActionRow
            to="/vendor/notifications"
            leading={<IconTile icon={Bell} size="sm" />}
            title="Notifications"
            description="Alerts for the shop: new requests, overdue rentals and delivery problems."
          />
        </ul>
      </Card>
    </div>
  );
}
