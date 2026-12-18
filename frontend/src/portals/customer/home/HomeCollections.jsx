import CategoryCover from '../../../components/storefront/CategoryCover.jsx';
import PackagePreview from '../../../components/storefront/PackagePreview.jsx';
import ProductCard from '../../../components/storefront/ProductCard.jsx';
import {
  Container,
  Reveal,
  SectionHeading,
  TextLink,
} from '../../../components/storefront/Section.jsx';
import { LoadFailure, QuietNote, SkeletonGrid } from '../../../components/storefront/States.jsx';
import { useMediaQuery } from '../../../lib/useMediaQuery.js';

const SHOWCASE_SIZE = 4;

const CATEGORY_LAYOUT =
  'grid grid-cols-2 gap-x-3 gap-y-5 sm:gap-x-4 lg:grid-cols-5 lg:gap-x-5 lg:gap-y-9';

function mobileCategoryOrder(categories) {
  const furniture = categories.findIndex(({ slug }) => slug === 'furniture-seating');
  const decor = categories.findIndex(({ slug }) => slug === 'decor-styling');
  if (furniture < 0 || decor < 0) return categories;

  const ordered = [...categories];
  ordered[furniture] = categories[decor];
  ordered[decor] = categories[furniture];
  return ordered;
}

/** "Find the right kit." — photography-led categories from the live catalogue. */
export function HomeCategories({ categories, equipment }) {
  const compact = useMediaQuery('(max-width: 63.999rem)');
  const items = compact && categories.data ? mobileCategoryOrder(categories.data) : categories.data;

  // Categories without an editorial cover use a real photo from that category
  // when the page already loaded one (no extra request per category).
  const photoFor = (slug) =>
    (equipment ?? []).find((x) => x.category?.slug === slug && x.primaryImage)?.primaryImage;

  return (
    <Reveal as="section" aria-labelledby="categories-title" className="pt-12 sm:pt-20 lg:pt-28">
      <Container>
        <SectionHeading
          id="categories-title"
          eyebrow="Explore the collection"
          title="Find the right kit."
          className="max-lg:[&>div:last-child]:hidden"
          action={<TextLink to="/equipment">View all categories</TextLink>}
        />
        {categories.status === 'error' ? (
          <LoadFailure
            className="mt-10"
            what="categories"
            error={categories.error}
            onRetry={categories.reload}
          />
        ) : !items ? (
          <SkeletonGrid
            count={5}
            className={`mt-6 sm:mt-8 lg:mt-10 ${CATEGORY_LAYOUT}`}
            itemClassName="aspect-square max-lg:[&:nth-of-type(n+6)]:hidden"
          />
        ) : items.length === 0 ? (
          <QuietNote className="mt-10">The catalogue is being prepared.</QuietNote>
        ) : (
          <ul
            className={`mt-6 pb-1 sm:mt-8 lg:mt-10 max-lg:[&>li:nth-child(n+5)]:hidden lg:pb-0 ${CATEGORY_LAYOUT}`}
          >
            {items.map((category, index) => (
              <CategoryCover
                key={category.slug}
                category={category}
                photo={photoFor(category.slug)}
                style={{ '--i': index % 5 }}
              />
            ))}
          </ul>
        )}
        <div className="mt-4 lg:hidden">
          <TextLink to="/equipment">View all categories</TextLink>
        </div>
      </Container>
    </Reveal>
  );
}

/** Up to four real listings, photographed ones first (catalogue order otherwise). */
function curate(items) {
  const pictured = items.filter((x) => x.primaryImage);
  const rest = items.filter((x) => !x.primaryImage);
  return [...pictured, ...rest].slice(0, SHOWCASE_SIZE);
}

/** "Your next creative setup." — a compact showcase of the newest listings. */
export function HomeShowcase({ equipment }) {
  return (
    <Reveal as="section" aria-labelledby="showcase-title" className="pt-12 sm:pt-20 lg:pt-28">
      <Container>
        <SectionHeading
          id="showcase-title"
          eyebrow="The equipment collection"
          title="Your next creative setup."
          action={<TextLink to="/equipment">Browse all equipment</TextLink>}
        />
        {equipment.status === 'error' ? (
          <LoadFailure
            className="mt-10"
            what="equipment"
            error={equipment.error}
            onRetry={equipment.reload}
          />
        ) : !equipment.data ? (
          <SkeletonGrid
            count={SHOWCASE_SIZE}
            className="mt-6 grid grid-cols-2 gap-3 sm:mt-8 sm:gap-4 lg:mt-10 lg:grid-cols-4 lg:gap-5"
            itemClassName="aspect-[4/5]"
          />
        ) : equipment.data.length === 0 ? (
          <QuietNote className="mt-10">No equipment is listed yet.</QuietNote>
        ) : (
          <>
            <ul className="mt-6 grid grid-cols-2 gap-3 sm:mt-8 sm:gap-4 lg:mt-10 lg:grid-cols-4 lg:gap-5">
              {curate(equipment.data).map((item, index) => (
                <ProductCard
                  key={item.slug}
                  item={item}
                  className="sf-reveal-item"
                  style={{ '--i': index }}
                />
              ))}
            </ul>
            <QuietNote className="sf-reveal-item mt-5" style={{ '--i': 2 }}>
              Stock shows units currently in service. Availability for your exact dates is checked
              when you choose them.
            </QuietNote>
          </>
        )}
      </Container>
    </Reveal>
  );
}

/** "Kits that work together." — vendor-defined packages (hidden when there are none). */
export function HomePackages({ packages }) {
  // Packages are optional: nothing to show (or a failure) leaves the section out.
  if (packages.status === 'error' || (packages.data && packages.data.length === 0)) return null;
  return (
    <Reveal as="section" aria-labelledby="packages-title" className="pt-12 sm:pt-20 lg:pt-28">
      <Container>
        <SectionHeading
          id="packages-title"
          eyebrow="Complete setups"
          title="Kits that work together."
          action={<TextLink to="/packages">View all packages</TextLink>}
        />
        {!packages.data ? (
          <SkeletonGrid
            count={2}
            className="mt-6 grid gap-4 sm:mt-8 sm:gap-5 lg:mt-10 lg:grid-cols-2"
            itemClassName="h-72"
          />
        ) : (
          <>
            <ul className="mt-6 grid gap-4 sm:mt-8 sm:gap-5 lg:mt-10 lg:grid-cols-2">
              {packages.data.map((pkg, index) => (
                <PackagePreview key={pkg.slug} pkg={pkg} style={{ '--i': index }} />
              ))}
            </ul>
            <QuietNote className="sf-reveal-item mt-5" style={{ '--i': 2 }}>
              Photography is illustrative. Each package lists exactly what it includes, and the full
              details are on its page.
            </QuietNote>
          </>
        )}
      </Container>
    </Reveal>
  );
}
