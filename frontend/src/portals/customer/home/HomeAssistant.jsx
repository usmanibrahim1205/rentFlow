import { ArrowRight, Camera, Headset, Layers, Sparkles } from 'lucide-react';
import { useId } from 'react';
import { AI_BACKDROP } from '../../../components/storefront/assets.js';
import EditorialImage from '../../../components/storefront/EditorialImage.jsx';
import { Container, Reveal } from '../../../components/storefront/Section.jsx';
import { sfButton } from '../../../components/storefront/styles.js';
import { aiApi } from '../../../features/assistant/assistant.api.js';
import AssistantEntry from '../../../features/assistant/AssistantEntry.jsx';
import { useAuth } from '../../../features/auth/AuthContext.js';
import { useResource } from '../../../lib/useResource.js';

/** The assistant's real entry points: each pre-fills the composer, nothing more. */
const ENTRIES = [
  {
    icon: Camera,
    label: 'Help me choose equipment',
    text: 'Describe your shoot or event; get suggestions from this catalogue.',
    prompt: 'Help me choose equipment for ',
  },
  {
    icon: Layers,
    label: 'Build a rental package',
    text: 'Turn your plan into a list of items you can review and reserve.',
    prompt: 'Build a rental package for ',
    context: { intent: 'package' },
  },
  {
    icon: Headset,
    label: 'Get rental support',
    text: 'Ask about your reservations, pickup, returns or deposits.',
    prompt: 'What is the status of my reservations?',
    context: { intent: 'rental' },
  },
];

function EntryLink({ entry, index }) {
  const descId = useId();
  const Icon = entry.icon;
  return (
    <li className="sf-reveal-item" style={{ '--i': index + 1 }}>
      <AssistantEntry
        prompt={entry.prompt}
        context={entry.context}
        variant="bare"
        aria-label={entry.label}
        aria-describedby={descId}
        className="sf-press group flex min-h-16 items-center gap-3 rounded-2xl border border-linen bg-porcelain px-3 py-3 min-[400px]:gap-4 min-[400px]:px-4 transition-[border-color,background-color] duration-300 hover:border-forest/40 hover:bg-white"
      >
        <span
          aria-hidden="true"
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-sf-tint text-forest transition-colors duration-300 group-hover:bg-forest group-hover:text-ivory"
        >
          <Icon strokeWidth={1.6} className="size-[1.125rem]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-ink">{entry.label}</span>
          <span id={descId} className="mt-0.5 block text-xs leading-snug text-muted">
            {entry.text}
          </span>
        </span>
        <ArrowRight
          aria-hidden="true"
          strokeWidth={1.75}
          className="sf-arrow size-4 shrink-0 text-forest"
        />
      </AssistantEntry>
    </li>
  );
}

/**
 * RentFlow AI band (Phase C1): the forest atmosphere with one slow light drift,
 * and a solid ivory panel of the assistant's three real entry points. Honest
 * about sign-in and provider state; never a simulated conversation. Hidden for
 * staff accounts.
 */
export default function HomeAssistant() {
  const { status, user } = useAuth();
  const customer = status === 'authenticated' && user.role === 'customer';
  const ai = useResource(
    (signal) => (customer ? aiApi.status({ signal }).then((r) => r.status) : Promise.resolve(null)),
    `home-ai:${customer}`,
  );
  if (user?.role === 'vendor') return null;
  const disabled = customer && ai.data?.enabled === false;

  return (
    <Reveal
      as="section"
      aria-labelledby="ai-title"
      data-surface="inverse"
      className="relative isolate mt-16 overflow-hidden bg-pine text-ivory sm:mt-24 lg:mt-32"
    >
      <div aria-hidden="true" className="absolute inset-0 -z-10">
        <EditorialImage
          image={AI_BACKDROP}
          sizes="100vw"
          className="sf-drift block size-full"
          imgClassName="size-full object-cover"
        />
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgb(16_39_31/0.82),rgb(16_39_31/0.35)_60%,rgb(16_39_31/0.1))]" />
      </div>

      <Container className="grid gap-8 py-12 sm:gap-10 sm:py-20 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-16 lg:py-24">
        <div className="max-w-xl">
          <p className="sf-reveal-item sf-eyebrow flex items-center gap-3 text-sf-sage-on-dark">
            <Sparkles aria-hidden="true" strokeWidth={1.5} className="size-4 text-sf-sage-pale" />
            RentFlow AI
          </p>
          <h2
            id="ai-title"
            className="sf-reveal-item mt-3 sf-headline text-ivory sm:mt-4"
            style={{ '--i': 1 }}
          >
            Your vision. <span className="italic">Our expertise.</span>
          </h2>
          <p className="sf-reveal-item mt-4 sf-lead text-sf-on-dark sm:mt-5" style={{ '--i': 2 }}>
            Describe your shoot or event and the assistant suggests real equipment from this
            catalogue with actual prices, builds a package around your plan, or finds alternatives
            when something is booked. It never reserves anything for you — you review and decide.
          </p>
          {!disabled && (
            <div className="sf-reveal-item mt-6 sm:mt-8" style={{ '--i': 3 }}>
              <AssistantEntry variant="bare" className={sfButton('light', 'lg')}>
                Ask RentFlow
                <ArrowRight aria-hidden="true" strokeWidth={1.75} className="sf-arrow" />
              </AssistantEntry>
            </div>
          )}
        </div>

        <div className="relative">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-10 -right-10 size-56 rounded-full bg-[radial-gradient(closest-side,rgb(196_214_160/0.45),transparent)] blur-2xl"
          />
          <div
            data-surface="default"
            className="sf-reveal-item relative rounded-3xl border border-ivory/25 bg-ivory p-4 text-ink min-[400px]:p-5 shadow-[0_30px_60px_-30px_rgb(0_0_0/0.6)] sm:p-6"
          >
            <h3 className="sf-title text-ink">What are you creating?</h3>
            {disabled ? (
              <p
                role="status"
                className="mt-4 border-l-2 border-line-strong pl-3 text-sm text-ink-soft"
              >
                The assistant is unavailable right now. You can still browse and reserve as usual.
              </p>
            ) : (
              <>
                <ul className="mt-4 grid gap-2">
                  {ENTRIES.map((entry, index) => (
                    <EntryLink key={entry.label} entry={entry} index={index} />
                  ))}
                </ul>
                {!customer && (
                  <p className="mt-4 text-xs text-muted">
                    Sign in with a customer account to use it.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </Container>
    </Reveal>
  );
}
