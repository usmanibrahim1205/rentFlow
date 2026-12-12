/** RentFlow's public contact details (Contact page and footer). */
export const CONTACT = {
  email: 'support@rentflow.software',
  phone: '+923014570720', // calls and WhatsApp
  phoneDisplay: '+92 301 4570720',
};

/** The mailto: link the contact form opens: addressed to support, subject and message filled in. */
export function contactMailto({ fullName, email, subject, message }) {
  const body = `${message.trim()}\n\n—\n${fullName.trim()}\n${email.trim()}`;
  return `mailto:${CONTACT.email}?subject=${encodeURIComponent(
    `[RentFlow] ${subject}`,
  )}&body=${encodeURIComponent(body)}`;
}
