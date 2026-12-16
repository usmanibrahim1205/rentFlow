import { ArrowRight, CalendarClock, ReceiptText, ShieldCheck } from 'lucide-react';
import Link from '../../../components/ui/Link.jsx';
import { HERO_IMAGE } from '../../../components/storefront/assets.js';
import EditorialImage from '../../../components/storefront/EditorialImage.jsx';
import { CONTAINER, sfButton } from '../../../components/storefront/styles.js';

const BENEFITS = [
  {
    icon: CalendarClock,
    title: 'Flexible rental periods',
    text: 'By the day, or by the hour where listed',
  },
  {
    icon: ReceiptText,
    title: 'Transparent pricing',
    text: 'Charges and deposits shown before you reserve',
  },
  {
    icon: ShieldCheck,
    title: 'Refundable deposits',
    text: 'Settled after return and inspection',
  },
];

/**
 * Cinematic hero (Phase C1). The approved photograph is the whole environment:
 * full-bleed from `lg`, its dark left side holding the headline. Below `lg` the
 * text sits on the matching forest and the photograph follows it, positioned
 * on the camera, so neither is cropped awkwardly. All text is real HTML.
 */
export default function HomeHero() {
  return (
    <section
      aria-labelledby="hero-title"
      data-surface="inverse"
      className="sf-hero relative isolate flex flex-col overflow-hidden bg-sf-hero text-ivory lg:min-h-(--hero-h)"
    >
      <div
        className={`${CONTAINER} relative z-10 pt-9 sm:pt-16 lg:flex lg:flex-1 lg:items-center lg:pt-(--hero-pad-top) lg:pb-(--hero-pad-bottom)`}
      >
        <div className="@container w-full max-w-[30rem] xl:max-w-[33rem]">
          <p
            className="sf-rise sf-eyebrow flex items-center gap-4 text-sf-sage-on-dark"
            style={{ '--d': '80ms' }}
          >
            EQUIPMENT RENTAL, REIMAGINED
            <span aria-hidden="true" className="h-px w-12 bg-ivory/35" />
          </p>
          <h1
            id="hero-title"
            className="mt-4 sf-display text-[length:min(var(--sf-display-size),13.9cqi)] text-ivory sm:mt-6 lg:mt-(--hero-gap) lg:text-[length:min(var(--hero-display),13.9cqi)]"
          >
            <span className="sf-line">
              <span style={{ '--d': '180ms' }}>Big moments.</span>
            </span>{' '}
            <span className="sf-line">
              <span style={{ '--d': '320ms' }}>
                <em className="text-sf-ivory-dim italic">Less ownership.</em>
              </span>
            </span>
          </h1>
          <p
            className="sf-rise mt-4 max-w-[27rem] sf-lead text-sf-on-dark sm:mt-6 lg:mt-(--hero-gap)"
            style={{ '--d': '520ms' }}
          >
            From intimate gatherings to grand celebrations, rent everything you need to bring your
            event to life.
          </p>
          <div
            className="sf-rise mt-6 grid gap-2.5 min-[420px]:flex min-[420px]:flex-wrap min-[420px]:gap-3 sm:mt-8 lg:mt-(--hero-gap-lg)"
            style={{ '--d': '640ms' }}
          >
            <Link to="/equipment" className={sfButton('light', 'lg')}>
              Explore equipment
              <ArrowRight aria-hidden="true" strokeWidth={1.75} className="sf-arrow" />
            </Link>
            <Link to="/packages" className={sfButton('outline-light', 'lg')}>
              Browse packages
            </Link>
          </div>
        </div>
      </div>

      {/* One photograph for every breakpoint (loaded once, eagerly): in flow below
          the text on phones and tablets, the full-bleed backdrop from lg. */}
      <div
        aria-hidden="true"
        className="relative -mt-2 aspect-[16/11] w-full overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_28%)] min-[480px]:aspect-[16/9] sm:-mt-10 md:aspect-[2/1] lg:absolute lg:inset-0 lg:mt-0 lg:aspect-auto lg:[mask-image:none]"
      >
        <EditorialImage
          image={HERO_IMAGE}
          priority
          sizes="(min-width: 1024px) 100vw, 160vw"
          className="sf-hero-media block size-full"
          imgClassName="size-full object-cover object-[78%_50%] sm:object-[72%_50%] lg:object-[30%_50%]"
        />
        <div className="absolute inset-0 hidden bg-[linear-gradient(90deg,#0b261c_0%,rgb(11_38_28/0.9)_24%,rgb(11_38_28/0.35)_46%,transparent_62%)] lg:block" />
        <div className="absolute inset-x-0 bottom-0 h-2/5 bg-[linear-gradient(to_top,rgb(8_30_22/0.9),transparent)]" />
      </div>

      <div
        className={`${CONTAINER} relative z-10 -mt-14 pb-5 sm:-mt-20 sm:pb-6 lg:mt-0 lg:pb-(--hero-pad-benefits)`}
      >
        <ul
          aria-label="Renting with RentFlow"
          className="sf-rise grid border-t border-ivory/15 pt-3 sm:grid-cols-3 sm:pt-5"
          style={{ '--d': '820ms' }}
        >
          {BENEFITS.map(({ icon: Icon, title, text }, index) => (
            <li
              key={title}
              className={`flex items-center gap-3 py-1.5 sm:gap-3.5 sm:py-1 ${
                index > 0 ? 'sm:border-l sm:border-ivory/15 sm:pl-6 lg:pl-10' : ''
              } ${index < BENEFITS.length - 1 ? 'sm:pr-4' : ''}`}
            >
              <Icon
                aria-hidden="true"
                strokeWidth={1.4}
                className="size-5 shrink-0 text-sf-sage-on-dark sm:size-6"
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ivory">{title}</span>
                <span className="block text-xs text-sf-on-dark-soft">{text}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
