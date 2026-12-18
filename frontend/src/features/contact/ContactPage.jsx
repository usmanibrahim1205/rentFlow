import {
  ArrowRight,
  ExternalLink,
  LifeBuoy,
  Mail,
  MessageCircle,
  Phone,
  Send,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { useState } from 'react';
import floContact from '../../assets/assistant/flo-contact.webp';
import FieldShell from '../../components/form/FieldShell.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Card from '../../components/ui/Card.jsx';
import Link from '../../components/ui/Link.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { checks, validateFields } from '../../lib/forms.js';
import { useOpenAssistant } from '../assistant/chat/AssistantChatContext.js';
import { useAuth } from '../auth/AuthContext.js';
import { CONTACT, contactMailto } from './contactDetails.js';

const SUBJECTS = [
  { value: 'General question', label: 'General question' },
  { value: 'Help with a booking', label: 'Help with a booking or reservation' },
  { value: 'Payments and deposits', label: 'Payments and deposits' },
  { value: 'Equipment question', label: 'Equipment question' },
  { value: 'Partnership', label: 'Partnering with RentFlow' },
  { value: 'Website problem', label: 'A problem with the website' },
  { value: 'Other', label: 'Other' },
];

const CHANNELS = [
  {
    icon: Mail,
    label: 'Email',
    value: CONTACT.email,
    href: `mailto:${CONTACT.email}`,
    action: `Email ${CONTACT.email}`,
  },
  {
    icon: Phone,
    label: 'Phone',
    value: CONTACT.phoneDisplay,
    href: `tel:${CONTACT.phone}`,
    action: `Call ${CONTACT.phoneDisplay}`,
  },
  {
    icon: MessageCircle,
    label: 'WhatsApp',
    badge: 'Flo Powered',
    value: 'Chat with Flo/Us on WhatsApp',
    href: `https://wa.me/${CONTACT.phone.replace(/\D/g, '')}`,
    action: `WhatsApp, Flo powered: chat with Flo or the RentFlow team (${CONTACT.phoneDisplay}), opens in a new tab`,
    external: true,
  },
];

/** A text input with a leading icon, on the shared field shell (label, hint, error). */
function IconField({ icon: Icon, label, error, ...props }) {
  return (
    <FieldShell label={<Required>{label}</Required>} error={error}>
      {({ className, ...control }) => (
        <div className="relative mt-1.5">
          <Icon
            aria-hidden="true"
            strokeWidth={1.75}
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted"
          />
          <input
            {...control}
            {...props}
            className={`${className.replace('mt-1.5', '')} min-h-11 pl-10`}
          />
        </div>
      )}
    </FieldShell>
  );
}

function Required({ children }) {
  return (
    <>
      {children}
      <span aria-hidden="true" className="ml-1 text-danger">
        *
      </span>
    </>
  );
}

/**
 * The message form. RentFlow has no public contact inbox API, so sending opens the
 * visitor's email app with the message addressed to support and ready to send —
 * nothing is stored or sent behind their back.
 */
function MessageForm() {
  const { status, user } = useAuth();
  const signedIn = status === 'authenticated';
  const [values, setValues] = useState({
    fullName: signedIn ? (user.fullName ?? '') : '',
    email: signedIn ? (user.email ?? '') : '',
    subject: '',
    message: '',
  });
  const [errors, setErrors] = useState({});
  const [opened, setOpened] = useState(false);
  const set = (field) => (event) => {
    setValues((v) => ({ ...v, [field]: event.target.value }));
    if (errors[field]) setErrors((e) => ({ ...e, [field]: undefined }));
  };

  function submit(event) {
    event.preventDefault();
    const found = validateFields(values, {
      fullName: checks.fullName,
      email: checks.email,
      subject: (value) => (value ? undefined : 'Choose a subject'),
      message: (value) =>
        value.trim().length >= 10 ? undefined : 'Write a message of at least 10 characters',
    });
    setErrors(found);
    if (Object.keys(found).length > 0) {
      event.currentTarget.elements.namedItem(Object.keys(found)[0])?.focus();
      return;
    }
    const href = contactMailto(values);
    window.location.href = href;
    setOpened(true);
  }

  return (
    <form noValidate onSubmit={submit} aria-label="Send us a message" className="mt-6 space-y-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <IconField
          icon={UserRound}
          label="Full name"
          name="fullName"
          autoComplete="name"
          placeholder="Enter your name"
          value={values.fullName}
          onChange={set('fullName')}
          error={errors.fullName}
        />
        <IconField
          icon={Mail}
          label="Email address"
          name="email"
          type="email"
          autoComplete="email"
          placeholder="Enter your email"
          value={values.email}
          onChange={set('email')}
          error={errors.email}
        />
      </div>
      <SelectField
        label={<Required>Subject</Required>}
        name="subject"
        placeholder="Select a subject"
        options={SUBJECTS}
        value={values.subject}
        onChange={set('subject')}
        error={errors.subject}
        className="[&_select]:min-h-11"
      />
      <TextAreaField
        label={<Required>Message</Required>}
        name="message"
        rows={6}
        maxLength={4000}
        placeholder="Write your message here…"
        value={values.message}
        onChange={set('message')}
        error={errors.message}
        className="[&_textarea]:resize-y"
      />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 pt-1">
        <button
          type="submit"
          className={`${buttonClass('primary', 'lg')} transition-[background-color,transform] active:scale-[0.97]`}
        >
          <Send aria-hidden="true" />
          Send message
        </button>
        <p className="max-w-xs text-xs leading-5 text-muted">
          Opens your email app with your message ready to send to {CONTACT.email}.
        </p>
      </div>
      {opened && (
        <p
          role="status"
          className="rf-reveal rounded-lg bg-success-soft px-3.5 py-2.5 text-sm text-success-ink"
        >
          Your email app should now be open with the message ready — press send there. If nothing
          opened, email us directly at{' '}
          <a
            href={`mailto:${CONTACT.email}`}
            className="font-semibold underline underline-offset-2"
          >
            {CONTACT.email}
          </a>
          .
        </p>
      )}
    </form>
  );
}

/** `/contact` — how to reach the RentFlow team (public). */
export default function ContactPage() {
  const { status, user } = useAuth();
  const customer = status === 'authenticated' && user?.role === 'customer';
  const vendor = status === 'authenticated' && user?.role === 'vendor';
  const openAssistant = useOpenAssistant();

  return (
    <div className="pt-6 pb-4 sm:pt-10">
      <section
        aria-labelledby="contact-heading"
        className="relative grid items-center gap-6 overflow-hidden rounded-3xl bg-[linear-gradient(120deg,var(--color-sf-lime-wash),var(--color-ivory)_70%)] px-6 py-8 sm:px-10 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] md:py-10 lg:px-14"
      >
        <div className="relative z-10">
          <p className="inline-flex rounded-full bg-sf-lime-soft px-3.5 py-1 text-sm font-semibold text-forest">
            Contact us
          </p>
          <h1
            id="contact-heading"
            className="mt-4 font-manrope text-[2.125rem] leading-[1.1] font-bold tracking-[-0.02em] text-ink sm:text-[2.75rem]"
          >
            We’re here to help
          </h1>
          <p className="mt-3 max-w-md text-[0.9375rem] leading-relaxed text-ink-soft sm:text-base">
            Have a question, need support or want to partner with RentFlow? Get in touch with our
            team. We’ll get back to you as soon as possible.
          </p>
        </div>
        <div className="relative flex justify-center md:justify-end">
          <span
            aria-hidden="true"
            className="absolute top-1/2 left-1/2 size-56 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,var(--color-sf-lime-soft)_0%,transparent_70%)] sm:size-72"
          />
          <img
            src={floContact}
            alt="Flo, the RentFlow mascot, holding a letter"
            width={640}
            height={585}
            className="relative w-52 drop-shadow-[0_18px_24px_rgb(15_46_32/0.18)] sm:w-64 md:w-full md:max-w-[19rem]"
          />
        </div>
      </section>

      <div className="mt-6 grid items-start gap-5 sm:mt-8 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:gap-6">
        <Card aria-labelledby="message-heading" className="p-5 sm:p-8">
          <h2
            id="message-heading"
            className="font-manrope text-[1.375rem] leading-tight font-bold text-ink sm:text-2xl"
          >
            Send us a message
          </h2>
          <p className="mt-1.5 text-sm text-ink-soft">
            Fill in the details below and our team will reach out to you.
          </p>
          <MessageForm />
        </Card>

        <div className="space-y-5">
          <Card aria-labelledby="ways-heading" className="p-5 sm:p-6">
            <h2 id="ways-heading" className="font-manrope text-lg font-bold text-ink">
              Other ways to reach us
            </h2>
            <ul className="mt-4 space-y-1">
              {!vendor && (
                <li>
                  <Link
                    {...(status === 'unauthenticated'
                      ? {
                          to: '/login',
                          state: {
                            from: { pathname: '/account/messages', search: '?start=support' },
                          },
                        }
                      : { to: '/account/messages', search: { start: 'support' } })}
                    className="group -mx-2 flex items-center gap-4 rounded-xl px-2 py-2.5 transition-colors duration-200 hover:bg-sf-hover"
                  >
                    <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-sf-sidebar text-forest">
                      <MessageCircle aria-hidden="true" strokeWidth={1.75} className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-ink">
                        Chat with support
                      </span>
                      <span className="block text-sm text-ink-soft">Message the RentFlow team</span>
                    </span>
                    <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-forest" />
                  </Link>
                </li>
              )}
              {CHANNELS.map(({ icon: Icon, label, badge, value, href, action, external }) => (
                <li key={label}>
                  <a
                    href={href}
                    aria-label={action}
                    {...(external && { target: '_blank', rel: 'noopener noreferrer' })}
                    className="group -mx-2 flex items-center gap-4 rounded-xl px-2 py-2.5 transition-colors duration-200 hover:bg-sf-hover"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-sf-lime-soft text-forest transition-colors duration-200 group-hover:bg-sf-lime"
                    >
                      <Icon strokeWidth={1.75} className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-ink">
                        {label}
                        {badge && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-sf-lime-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-forest">
                            <Sparkles aria-hidden="true" strokeWidth={2} className="size-3" />
                            {badge}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-sm text-ink-soft">{value}</span>
                    </span>
                    <ExternalLink
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="size-4 shrink-0 text-muted transition-colors group-hover:text-forest"
                    />
                  </a>
                </li>
              ))}
            </ul>
          </Card>

          <Card aria-labelledby="flo-heading" className="p-5 sm:p-6">
            <div className="flex items-start gap-4">
              <span
                aria-hidden="true"
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-sf-lime-soft text-forest"
              >
                <Sparkles strokeWidth={1.75} className="size-5" />
              </span>
              <div className="min-w-0">
                <h2 id="flo-heading" className="font-manrope text-lg font-bold text-ink">
                  Need a quick answer?
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-ink-soft">
                  Flo, our assistant, can help you find equipment, check what fits your event and
                  explain how renting works.
                </p>
                <Link
                  to="/assistant"
                  onClick={(event) => openAssistant(event)}
                  className={`${buttonClass('secondary')} mt-4 border-forest text-forest active:scale-[0.97]`}
                >
                  Ask Flo
                  <ArrowRight aria-hidden="true" />
                </Link>
              </div>
            </div>
          </Card>

          {!vendor && (
            <Card aria-labelledby="rental-help-heading" className="p-5 sm:p-6">
              <div className="flex items-start gap-4">
                <span
                  aria-hidden="true"
                  className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-sf-lime-soft text-forest"
                >
                  <LifeBuoy strokeWidth={1.75} className="size-5" />
                </span>
                <div className="min-w-0">
                  <h2 id="rental-help-heading" className="font-manrope text-lg font-bold text-ink">
                    Help with a rental
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-ink-soft">
                    {customer
                      ? 'Open a support request from your account and the rental team will follow up on that booking.'
                      : 'Sign in to open a support request about one of your bookings.'}
                  </p>
                  <Link
                    to={customer ? '/account/support' : '/login'}
                    className={`${buttonClass('secondary')} mt-4 border-forest text-forest active:scale-[0.97]`}
                  >
                    {customer ? 'Support requests' : 'Sign in'}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
