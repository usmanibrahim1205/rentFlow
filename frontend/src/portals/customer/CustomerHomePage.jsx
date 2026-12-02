import { ArrowRight, ArrowUpRight } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { aiApi } from '../../features/assistant/assistant.api.js';
import AssistantEntry from '../../features/assistant/AssistantEntry.jsx';
import { useAuth } from '../../features/auth/AuthContext.js';
import { catalogApi } from '../../features/catalog/catalog.api.js';
import EquipmentTile from '../../features/catalog/EquipmentTile.jsx';
import ProductImage from '../../features/catalog/ProductImage.jsx';
import PackageTile from '../../features/rental/PackageTile.jsx';
import { rentalApi } from '../../features/rental/rental.api.js';
import { useResource } from '../../lib/useResource.js';

const FRAME = 'mx-auto max-w-storefront px-4 sm:px-6 lg:px-8';
const SELECTION_SIZE = 8;

function SectionTitle({ id, overline, title, action }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div>
        <p className="type-overline text-muted">{overline}</p>
        <h2 id={id} className="mt-2 type-headline">
          {title}
        </h2>
      </div>
      {action}
    </div>
  );
}

function ArrowLink({ to, children }) {
  return (
    <Link
      {...linkTo(to)}
      className="group inline-flex min-h-10 items-center gap-2 text-sm font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
    >
      {children}
      <ArrowRight
        aria-hidden="true"
        className="size-4 transition-transform group-hover:translate-x-0.5"
      />
    </Link>
  );
}

/** Hero: real catalogue photos when they exist, a typographic panel otherwise. */
function Hero({ equipment }) {
  const pictured = (equipment ?? []).filter((x) => x.primaryImage).slice(0, 3);
  return (
    <section
      aria-labelledby="hero-title"
      data-surface="inverse"
      className="bg-inverse text-on-inverse"
    >
      <div
        className={`${FRAME} grid gap-12 py-16 sm:py-20 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:py-24`}
      >
        <div>
          <p className="type-overline text-on-inverse-muted">Professional equipment rental</p>
          <h1 id="hero-title" className="mt-5 type-display">
            Create more.
            <br />
            Own less<span className="text-lime">.</span>
          </h1>
          <p className="mt-6 max-w-md text-base text-on-inverse-muted sm:text-lg">
            Cinema cameras, lenses, lighting and audio — hired by the hour or the day, with rental
            charges and refundable deposits shown before you reserve.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/equipment" className={buttonClass('accent', 'lg')}>
              Explore equipment
            </Link>
            <Link
              to="/packages"
              className={`${buttonClass('ghost', 'lg')} border border-line-inverse text-on-inverse hover:bg-inverse-raised hover:text-on-inverse`}
            >
              Browse packages
            </Link>
          </div>
        </div>

        {equipment === undefined || equipment === null ? (
          // Reserve the photo strip while the catalogue loads (no layout jump).
          <div aria-hidden="true" className="grid grid-cols-3 gap-2">
            {[0, 1, 2].map((n) => (
              <span key={n} className="aspect-square animate-pulse bg-inverse-raised" />
            ))}
          </div>
        ) : pictured.length > 0 ? (
          <figure>
            <ul className="grid grid-cols-3 gap-2">
              {pictured.map((item, index) => (
                <li key={item.slug}>
                  <Link to={`/equipment/${item.slug}`} className="group block">
                    <ProductImage
                      image={item.primaryImage}
                      alt={item.name}
                      priority={index === 0}
                      ratio="aspect-square"
                      sizes="(min-width: 1024px) 15vw, 33vw"
                      className="bg-inverse-raised [&_img]:group-hover:scale-[1.02]"
                    />
                    <span className="mt-2 flex items-center justify-between gap-2 text-xs text-on-inverse-muted group-hover:text-on-inverse">
                      <span className="truncate">{item.name}</span>
                      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <figcaption className="sr-only">Equipment from the RentFlow catalogue</figcaption>
          </figure>
        ) : (
          <div
            aria-hidden="true"
            data-decorative="true"
            className="hidden border-l border-line-inverse pl-8 lg:block"
          >
            {['Cameras', 'Lenses', 'Lighting', 'Audio'].map((word) => (
              <p
                key={word}
                className="font-display text-5xl leading-tight font-semibold text-inverse-raised"
              >
                {word}
              </p>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function Categories({ categories, equipment }) {
  // Category imagery: a photo of real equipment in that category, when the
  // bounded selection already loaded one (no extra requests per category).
  const pictureFor = (slug) =>
    (equipment ?? []).find((x) => x.category?.slug === slug && x.primaryImage)?.primaryImage;

  return (
    <section aria-labelledby="categories-title" className={`${FRAME} pt-20 sm:pt-24`}>
      <SectionTitle
        id="categories-title"
        overline="Categories"
        title="Find the right kit"
        action={<ArrowLink to="/equipment">View the full catalogue</ArrowLink>}
      />
      {categories.status === 'error' ? (
        <div className="mt-8">
          <LoadError error={categories.error} onRetry={categories.reload} what="categories" />
        </div>
      ) : !categories.data ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-busy="true">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-24 w-full" />
          ))}
        </div>
      ) : categories.data.length === 0 ? (
        <p className="mt-8 text-sm text-muted">The catalogue is being prepared.</p>
      ) : (
        <ul className="mt-8 grid border-t border-l border-line sm:grid-cols-2 lg:grid-cols-3">
          {categories.data.map((category) => {
            const picture = pictureFor(category.slug);
            return (
              <li key={category.slug} className="border-r border-b border-line">
                <Link
                  {...linkTo(`/equipment?category=${category.slug}`)}
                  className="group flex h-full items-center gap-4 p-4 hover:bg-surface sm:p-5"
                >
                  <ProductImage
                    image={picture}
                    alt=""
                    ratio="aspect-square"
                    sizes="80px"
                    className="w-16 shrink-0 sm:w-20 [&_span]:hidden"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-ink group-hover:underline group-hover:underline-offset-4">
                      {category.name}
                    </span>
                    {category.description && (
                      <span className="mt-0.5 line-clamp-2 block text-sm text-ink-soft">
                        {category.description}
                      </span>
                    )}
                    <span className="mt-1 block text-xs text-muted tabular-nums">
                      {category.equipmentCount} item{category.equipmentCount === 1 ? '' : 's'}
                    </span>
                  </span>
                  <ArrowRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Selection({ equipment }) {
  return (
    <section aria-labelledby="selection-title" className={`${FRAME} pt-20 sm:pt-24`}>
      <SectionTitle
        id="selection-title"
        overline="Catalogue"
        title="Explore equipment"
        action={<ArrowLink to="/equipment">Browse all equipment</ArrowLink>}
      />
      {equipment.status === 'error' ? (
        <div className="mt-8">
          <LoadError error={equipment.error} onRetry={equipment.reload} what="equipment" />
        </div>
      ) : !equipment.data ? (
        <div className="mt-8 grid grid-cols-2 gap-6 lg:grid-cols-4" aria-busy="true">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="aspect-[4/3] w-full" />
          ))}
        </div>
      ) : equipment.data.length === 0 ? (
        <p className="mt-8 text-sm text-muted">No equipment is listed yet.</p>
      ) : (
        <ul className="mt-8 grid grid-cols-1 gap-x-6 gap-y-10 min-[360px]:grid-cols-2 lg:grid-cols-4">
          {equipment.data.map((item) => (
            <EquipmentTile key={item.slug} item={item} as="h3" />
          ))}
        </ul>
      )}
    </section>
  );
}

function Packages() {
  const packages = useResource(
    (signal) => rentalApi.packages({ signal }).then((r) => r.items.slice(0, 3)),
    'home-packages',
  );
  // Nothing to show (or a failure) simply leaves the section out: packages are optional.
  if (packages.status === 'error' || (packages.data && packages.data.length === 0)) return null;
  return (
    <section aria-labelledby="packages-title" className={`${FRAME} pt-20 sm:pt-24`}>
      <SectionTitle
        id="packages-title"
        overline="Packages"
        title="Kits that work together"
        action={<ArrowLink to="/packages">All packages</ArrowLink>}
      />
      {!packages.data ? (
        <div className="mt-8 grid gap-8 md:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-64 w-full" />
          ))}
        </div>
      ) : (
        <ul className="mt-8 grid gap-x-8 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
          {packages.data.map((pkg) => (
            <PackageTile key={pkg.slug} pkg={pkg} as="h3" />
          ))}
        </ul>
      )}
    </section>
  );
}

/** "Your project. Our intelligence." — honest about sign-in and provider state. */
function Assistant() {
  const { status, user } = useAuth();
  const customer = status === 'authenticated' && user.role === 'customer';
  const ai = useResource(
    (signal) => (customer ? aiApi.status({ signal }).then((r) => r.status) : Promise.resolve(null)),
    `home-ai:${customer}`,
  );
  if (user?.role === 'vendor') return null;
  const disabled = customer && ai.data?.enabled === false;

  return (
    <section aria-labelledby="ai-title" className="mt-24 border-y border-line bg-surface">
      <div className={`${FRAME} grid gap-10 py-16 lg:grid-cols-[1fr_1.1fr] lg:items-start`}>
        <div>
          <p className="type-overline text-muted">RentFlow AI</p>
          <h2 id="ai-title" className="mt-2 type-headline">
            Your project.
            <br />
            Our intelligence.
          </h2>
        </div>
        <div>
          <p className="max-w-xl text-base text-ink-soft">
            Describe your shoot or event and the assistant suggests real equipment from this
            catalogue with actual prices, builds a package around your plan, or finds alternatives
            when something is booked. It never reserves anything for you — you review and decide.
          </p>
          {disabled ? (
            <p
              role="status"
              className="mt-6 border-l-2 border-line-strong pl-3 text-sm text-ink-soft"
            >
              The assistant is unavailable right now. You can still browse and reserve as usual.
            </p>
          ) : (
            <>
              <div className="mt-6 flex flex-wrap gap-2">
                <AssistantEntry prompt="Help me choose equipment for " variant="primary">
                  Help me choose equipment
                </AssistantEntry>
                <AssistantEntry
                  prompt="Build a rental package for "
                  context={{ intent: 'package' }}
                  variant="secondary"
                >
                  Build a rental package
                </AssistantEntry>
                <AssistantEntry
                  prompt="What is the status of my reservations?"
                  context={{ intent: 'rental' }}
                  variant="secondary"
                >
                  Get rental support
                </AssistantEntry>
              </div>
              {!customer && (
                <p className="mt-3 text-xs text-muted">
                  Sign in with a customer account to use it.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  {
    title: 'Choose your gear',
    text: 'Browse equipment or a ready-made package. Rates and refundable deposits are listed up front.',
  },
  {
    title: 'Reserve your dates',
    text: 'Pick pickup and return times, check availability and send a reservation request. The rental team confirms it — nothing is charged online.',
  },
  {
    title: 'Pick up and create',
    text: 'Collect your equipment at pickup. Your deposit is refunded after the equipment is returned and inspected.',
  },
];

function HowItWorks() {
  return (
    <section aria-labelledby="how-title" className={`${FRAME} pt-20 sm:pt-24`}>
      <p className="type-overline text-muted">How renting works</p>
      <h2 id="how-title" className="mt-2 type-headline">
        Three steps to set
      </h2>
      <ol className="mt-10 grid gap-10 md:grid-cols-3 md:gap-8">
        {STEPS.map((step, index) => (
          <li key={step.title} className="border-t-2 border-ink pt-5">
            <p className="font-mono text-sm text-muted" aria-hidden="true">
              0{index + 1}
            </p>
            <h3 className="mt-3 type-section">{step.title}</h3>
            <p className="mt-2 text-sm text-ink-soft">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Customer homepage (`/`): editorial storefront built only from real catalogue data. */
export default function CustomerHomePage() {
  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'home-categories',
  );
  const equipment = useResource(
    (signal) =>
      catalogApi
        .equipmentList({ sort: 'newest', limit: SELECTION_SIZE }, { signal })
        .then((r) => r.items),
    'home-equipment',
  );

  return (
    <>
      <Hero equipment={equipment.data} />
      <Categories categories={categories} equipment={equipment.data} />
      <Selection equipment={equipment} />
      <Packages />
      <Assistant />
      <HowItWorks />
    </>
  );
}
