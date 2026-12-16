import business from '../../assets/assistant/flo-business.webp';
import welcome from '../../assets/assistant/flo-welcome.webp';
import thinking from '../../assets/assistant/flo-thinking.webp';
import searching from '../../assets/assistant/flo-searching.webp';
import explaining from '../../assets/assistant/flo-explaining.webp';
import excited from '../../assets/assistant/flo-excited.webp';
import processing from '../../assets/assistant/flo-processing.webp';
import error from '../../assets/assistant/flo-error.webp';
import mail from '../../assets/assistant/flo-contact.webp';

/**
 * Flo, the Ask RentFlow mascot. The approved artwork lives in `/avatars`; the
 * files here are 192 px WebP derivatives of it (no new art). Every placement
 * (launcher, mini chat header, assistant messages, full page, welcome and
 * thinking rows, event plans) goes through AssistantAvatar.
 *
 * States are driven by real application state only:
 *   idle / welcome — greeting and empty conversation
 *   thinking       — a message is being answered
 *   searching      — a plan is being re-priced against the catalogue
 *   explaining     — an answer carrying an event plan
 *   excited        — a plan that fits the stated budget
 *   processing     — a rental request is being prepared or submitted
 *   success        — a request was submitted (pending shop confirmation)
 *   mail           — email instructions or a link to check
 *   error          — a failure, or a plan with unavailable items
 */
export const MASCOT_STATES = [
  'idle',
  'welcome',
  'thinking',
  'searching',
  'explaining',
  'excited',
  'processing',
  'success',
  'mail',
  'error',
];

export const ASSISTANT_MASCOT = {
  src: welcome,
  states: {
    idle: welcome,
    welcome,
    thinking,
    searching,
    explaining,
    excited,
    processing,
    success: excited,
    mail,
    error,
  },
};

export const BUSINESS_MASCOT = {
  src: business,
  states: { ...ASSISTANT_MASCOT.states, idle: business, welcome: business },
};

export function mascotSrc(mascot, state) {
  return mascot?.states?.[state] ?? mascot?.src ?? null;
}
