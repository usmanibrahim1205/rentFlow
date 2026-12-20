import { ArrowRight, Camera, Headset, Layers, Sparkles } from 'lucide-react';
import { useId } from 'react';
import { MEET_FLO_ART } from '../../../components/storefront/assets.js';
import EditorialImage from '../../../components/storefront/EditorialImage.jsx';
import { Reveal } from '../../../components/storefront/Section.jsx';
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
    text: 'Describe your shoot or event and get suggestions from this catalogue.',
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
        className="sf-press group flex min-h-16 items-center gap-3 rounded-[1.25rem] border border-linen bg-porcelain px-3 py-3 shadow-card transition-[border-color,background-color] duration-300 hover:border-forest/45 hover:bg-sf-canvas sm:gap-4 sm:px-4"
      >
        <span
          aria-hidden="true"
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-sf-lime-wash to-sf-lime text-forest sm:size-11"
        >
          <Icon strokeWidth={1.8} className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-extrabold text-forest sm:text-base">
            {entry.label}
          </span>
          <span
            id={descId}
            className="mt-0.5 block text-[0.8125rem] leading-snug text-ink-soft sm:text-sm"
          >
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
      className="relative isolate mt-16 overflow-hidden bg-sf-canvas sm:mt-24 lg:mt-32"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden bg-[linear-gradient(155deg,var(--color-sf-canvas)_32%,#dbe5cd_75%,#a0b58d)] lg:bg-[linear-gradient(105deg,var(--color-sf-canvas)_25%,#dbe5cd_54%,#a0b58d_76%,#607f5d)]"
      >
        <div className="absolute -top-[46%] -left-[34%] h-[155%] w-[100%] -rotate-14 rounded-[49%] bg-porcelain/35" />
        <div className="absolute top-[18%] -right-[50%] hidden h-[105%] w-[79%] -rotate-18 rounded-[48%] bg-forest/30 lg:block" />
        <div className="absolute -right-[15%] -bottom-[72%] h-[93%] w-[114%] -rotate-9 rounded-[50%] border-t-4 border-sf-sage-rim bg-sf-sage-swoosh/65 lg:-bottom-[82%] lg:h-[104%]" />
      </div>

      <div className="mx-auto grid w-full max-w-[100rem] items-center gap-x-6 gap-y-6 px-5 py-10 sm:px-8 md:grid-cols-2 md:py-12 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1fr)_minmax(0,1.42fr)] lg:gap-x-3 lg:px-[4%] lg:py-14 xl:gap-x-5">
        <div className="sf-reveal-item min-w-0 max-w-md">
          <p className="inline-flex items-center gap-2 rounded-full bg-sf-sidebar px-3.5 py-2 text-xs font-extrabold tracking-wide text-forest uppercase sm:text-sm">
            <Sparkles aria-hidden="true" strokeWidth={1.75} className="size-5" />
            RentFlow AI
          </p>
          <h2
            id="ai-title"
            className="mt-4 font-manrope text-[clamp(2.2rem,3.65vw,3.75rem)] leading-[1.02] font-extrabold tracking-[-0.045em] text-forest"
          >
            Meet Flo,{' '}
            <em className="block pt-1 text-[0.78em] leading-[1.06] font-bold text-forest">
              your event <br />
              rental assistant.
            </em>
          </h2>
          <span
            aria-hidden="true"
            className="mt-3 block h-2 w-32 -rotate-3 rounded-[50%] border-t-[3px] border-sf-sage-underline sm:mt-4 lg:w-38"
          />
          <p className="mt-3 max-w-[23rem] text-sm leading-relaxed text-ink-soft sm:text-base">
            Describe your shoot or event and Flo suggests real equipment from the catalogue, builds
            a package around your plan, or finds alternatives when something is booked.
          </p>
          {!disabled && (
            <div className="mt-5 sm:mt-6">
              <AssistantEntry
                variant="bare"
                className={`${sfButton('primary', 'lg')} min-w-40 gap-4 px-7 shadow-card`}
              >
                Ask Flo
                <ArrowRight aria-hidden="true" strokeWidth={1.75} className="sf-arrow" />
              </AssistantEntry>
            </div>
          )}
        </div>

        <div
          className="sf-reveal-item mx-auto w-full max-w-92 self-end lg:max-w-none"
          style={{ '--i': 1 }}
        >
          <EditorialImage
            image={MEET_FLO_ART}
            alt="Flo with a laptop, cinema camera, and studio lights"
            sizes="(min-width: 1024px) 29vw, (min-width: 405px) 368px, calc(100vw - 2.5rem)"
            className="block"
            imgClassName="h-auto w-full object-contain"
          />
        </div>
        <div
          className="sf-reveal-item min-w-0 rounded-[1.75rem] border border-white/80 bg-sf-sidebar p-4 shadow-[0_18px_45px_-26px_rgb(21_52_34/0.55)] sm:p-6 md:col-span-2 lg:col-span-1 xl:rounded-[2rem] xl:p-7"
          style={{ '--i': 2 }}
        >
          <h3 className="font-manrope text-[clamp(1.45rem,2.3vw,2.35rem)] leading-tight font-extrabold tracking-[-0.035em] text-forest">
            What are you creating?
          </h3>
          {disabled ? (
            <p
              role="status"
              className="mt-4 border-l-2 border-line-strong pl-3 text-sm text-ink-soft"
            >
              The assistant is unavailable right now. You can still browse and reserve as usual.
            </p>
          ) : (
            <>
              <ul className="mt-4 grid gap-2.5 sm:mt-5">
                {ENTRIES.map((entry, index) => (
                  <EntryLink key={entry.label} entry={entry} index={index} />
                ))}
              </ul>
              {!customer && (
                <p className="mt-4 text-sm text-ink-soft">
                  Sign in with a customer account to use it.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Reveal>
  );
}
