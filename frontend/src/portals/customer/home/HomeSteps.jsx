import { CalendarCheck2, PackageOpen, ScanSearch } from 'lucide-react';
import { IVORY_GRAIN } from '../../../components/storefront/assets.js';
import { Container, Reveal } from '../../../components/storefront/Section.jsx';

/** The actual rental process, in the order it happens. */
const STEPS = [
  {
    icon: ScanSearch,
    title: 'Choose your gear',
    text: 'Browse equipment or a ready-made package. Rates and refundable deposits are listed up front.',
    detail: 'Equipment · Packages',
  },
  {
    icon: CalendarCheck2,
    title: 'Reserve your dates',
    text: 'Pick pickup and return times, check availability and send your booking. You are told the moment it is confirmed — no card payment is taken online.',
    detail: 'Availability checked',
  },
  {
    icon: PackageOpen,
    title: 'Pick up and create',
    text: 'Collect your equipment at pickup and return it at the end of your rental. Your refundable deposit is settled after the return inspection.',
    detail: 'Deposit settled on return',
  },
];

/** "From idea to reality." — how renting works, on the ivory grain. */
export default function HomeSteps() {
  return (
    <Reveal
      as="section"
      aria-labelledby="how-title"
      className="sf-grain border-b border-linen"
      style={{ '--sf-grain': `url(${IVORY_GRAIN})` }}
    >
      <Container className="grid gap-8 py-12 sm:gap-10 sm:py-20 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,2fr)] lg:gap-16 lg:py-24">
        <div className="sf-reveal-item">
          <p className="sf-eyebrow flex items-center gap-3 text-forest">
            How renting works
            <span aria-hidden="true" className="h-px w-8 bg-forest/30" />
          </p>
          <h2 id="how-title" className="mt-3 sf-headline text-ink">
            From idea to reality.
          </h2>
          <p className="mt-2 max-w-xs text-[0.9375rem] leading-relaxed text-ink-soft sm:mt-4">
            Three steps to your next creation.
          </p>
        </div>
        <ol className="grid gap-7 md:grid-cols-3 md:gap-0">
          {STEPS.map(({ icon: Icon, title, text, detail }, index) => (
            <li
              key={title}
              className={`sf-reveal-item relative grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-4 md:flex md:flex-col md:px-7 ${
                index > 0 ? 'md:border-l md:border-linen' : 'md:pl-0'
              }`}
              style={{ '--i': index + 1 }}
            >
              <div className="row-span-3 flex flex-col items-center gap-2 md:row-span-1 md:flex-row md:gap-4">
                <span
                  aria-hidden="true"
                  className="inline-flex size-11 items-center justify-center rounded-full bg-sf-tint text-forest ring-1 ring-forest/10 md:size-14"
                >
                  <Icon strokeWidth={1.4} className="size-5 md:size-6" />
                </span>
                <span
                  aria-hidden="true"
                  className="font-serif text-2xl leading-none text-sage md:text-4xl"
                >
                  {String(index + 1).padStart(2, '0')}
                </span>
              </div>
              <h3 className="mt-1 text-base font-bold text-ink md:mt-5">
                <span className="sr-only">Step {index + 1}: </span>
                {title}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-soft md:mt-2">{text}</p>
              <p className="pt-2.5 text-[0.6875rem] font-bold tracking-[0.14em] text-forest uppercase md:mt-auto md:pt-4">
                {detail}
              </p>
            </li>
          ))}
        </ol>
      </Container>
    </Reveal>
  );
}
