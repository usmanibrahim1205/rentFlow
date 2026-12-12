import { CalendarDays, Mail, MailCheck, Pencil, Phone, ShieldCheck, UserRound } from 'lucide-react';
import { useRef, useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import PreferencesSection, { PhoneVerificationCard } from '../notifications/PreferencesSection.jsx';
import WhatsappSection from '../whatsapp/WhatsappSection.jsx';
import AccountHeader from './AccountHeader.jsx';
import {
  EmailStatusBadge,
  EmailVerificationPanel,
  PasswordResetPanel,
} from './EmailSecuritySection.jsx';
import ProfileCard, { ProfileField } from './ProfileCard.jsx';
import { usePreferences, useSignInMethods } from './profileData.js';
import GoogleAccountCard from './SignInMethodsSection.jsx';
import { useProfileForm } from './useProfileForm.js';

const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' });
const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || '?';

/** Name (editable), email, phone and membership. Editing opens in place. */
function PersonalInformationCard({ phone, ...props }) {
  const { user, fullName, setFullName, fieldErrors, message, pending, handleSubmit } =
    useProfileForm();
  const [editing, setEditing] = useState(false);
  const field = useRef(null);
  const editButton = useRef(null);

  const saved = message.tone === 'success' && message.text;
  // A successful save closes the editor; its success message stays visible.
  const submit = async (event) => {
    if (await handleSubmit(event)) {
      setEditing(false);
      requestAnimationFrame(() => editButton.current?.focus());
    }
  };

  const cancel = () => {
    setFullName(user.fullName);
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  };

  return (
    <ProfileCard
      icon={UserRound}
      title="Personal information"
      description="Your details for rentals and communication."
      action={
        !editing && (
          <Button
            ref={editButton}
            variant="secondary"
            size="sm"
            icon={Pencil}
            onClick={() => {
              setEditing(true);
              requestAnimationFrame(() => field.current?.querySelector('input')?.focus());
            }}
            aria-label="Edit your name"
          >
            Edit
          </Button>
        )
      }
      {...props}
    >
      <div className="flex items-center gap-4">
        <span
          aria-hidden="true"
          className="inline-flex size-16 shrink-0 items-center justify-center rounded-full bg-forest font-manrope text-xl font-bold text-ivory ring-4 ring-sf-lime-soft"
        >
          {initials(user.fullName)}
        </span>
        <div className="min-w-0">
          <p className="font-manrope text-lg leading-tight font-bold break-words text-ink">
            {user.fullName}
          </p>
          <p className="mt-0.5 text-sm text-ink-soft">RentFlow customer</p>
        </div>
      </div>

      {saved && !editing && (
        <div className="rf-reveal mt-4">
          <FormMessage tone="success">{message.text}</FormMessage>
        </div>
      )}

      {editing ? (
        <form
          noValidate
          onSubmit={submit}
          aria-label="Edit your name"
          className="rf-reveal mt-5 space-y-4 rounded-xl border border-line bg-ivory/60 p-4"
        >
          {message.tone === 'error' && <FormMessage tone="error">{message.text}</FormMessage>}
          <div ref={field} className="max-w-sm">
            <TextField
              label="Full name"
              name="fullName"
              autoComplete="name"
              value={fullName}
              hint="Used on your reservations and by the rental team."
              onChange={(event) => setFullName(event.target.value)}
              error={fieldErrors.fullName}
              required
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={pending} loadingLabel="Saving…">
              Save changes
            </Button>
            <Button variant="ghost" onClick={cancel} disabled={pending}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <dl className="mt-4 divide-y divide-line border-t border-line">
          <ProfileField icon={UserRound} label="Full name">
            {user.fullName}
          </ProfileField>
          <ProfileField icon={Mail} label="Email">
            {user.email}
          </ProfileField>
          <ProfileField icon={Phone} label="Phone">
            {phone ? (
              <span className="tabular-nums">{phone}</span>
            ) : (
              <span className="font-normal text-muted">Not added</span>
            )}
          </ProfileField>
          <ProfileField icon={CalendarDays} label="Member since">
            {dateFormat.format(new Date(user.createdAt))}
          </ProfileField>
        </dl>
      )}
    </ProfileCard>
  );
}

/** Password recovery, with whether the account has a password at all. */
function SecurityCard(props) {
  const methods = useSignInMethods();
  const hasPassword = methods.data?.password;
  return (
    <ProfileCard
      icon={ShieldCheck}
      title="Password and security"
      description="Reset your password with a link sent to your email address."
      status={
        methods.data ? (
          <StatusBadge tone={hasPassword ? 'positive' : 'neutral'}>
            {hasPassword ? 'Password set' : 'No password'}
          </StatusBadge>
        ) : null
      }
      {...props}
    >
      <p className="mb-3 text-sm text-ink-soft">
        {hasPassword === false
          ? 'You sign in with Google only. A reset link lets you set a password as well.'
          : 'Resetting your password signs you out on every device and ends any WhatsApp connection.'}
      </p>
      <PasswordResetPanel />
    </ProfileCard>
  );
}

/**
 * `/account` — the customer's profile: one card per section on the Warm Ivory page.
 * Two columns from `xl` (each column flows on its own, so short cards never leave
 * gaps); a single stack below, in reading order (the `order` classes).
 */
export default function CustomerProfilePage() {
  const preferences = usePreferences();

  return (
    <div className="rf-profile">
      <AccountHeader
        overline="Account"
        title="Your profile"
        description="Manage your personal information, account security and communication preferences."
      />

      <div className="flex flex-col gap-5 pt-6 pb-4 sm:pt-8 xl:grid xl:grid-cols-2 xl:items-start">
        <div className="contents xl:flex xl:flex-col xl:gap-5">
          <PersonalInformationCard
            phone={preferences.resource.data?.phone}
            className="max-xl:order-1"
          />
          <PreferencesSection preferences={preferences} className="max-xl:order-7" />
        </div>
        <div className="contents xl:flex xl:flex-col xl:gap-5">
          <ProfileCard
            icon={MailCheck}
            title="Email verification"
            description="Confirming your address makes sure account and rental emails reach you."
            status={<EmailStatusBadge />}
            className="max-xl:order-2"
          >
            <EmailVerificationPanel />
          </ProfileCard>
          <PhoneVerificationCard preferences={preferences} className="max-xl:order-3" />
          <SecurityCard className="max-xl:order-4" />
          <GoogleAccountCard className="max-xl:order-5" />
          <WhatsappSection className="max-xl:order-6" />
        </div>
      </div>
    </div>
  );
}
