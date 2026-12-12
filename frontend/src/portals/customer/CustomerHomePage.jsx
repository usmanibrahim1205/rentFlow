import { catalogApi } from '../../features/catalog/catalog.api.js';
import { rentalApi } from '../../features/rental/rental.api.js';
import { CONTAINER } from '../../components/storefront/styles.js';
import RecentlyViewedSection from '../../features/browsing/RecentlyViewedSection.jsx';
import { useResource } from '../../lib/useResource.js';
import HomeAssistant from './home/HomeAssistant.jsx';
import { HomeCategories, HomePackages, HomeShowcase } from './home/HomeCollections.jsx';
import HomeHero from './home/HomeHero.jsx';
import HomeSteps from './home/HomeSteps.jsx';
import HomeTestimonials from './home/HomeTestimonials.jsx';

// One bounded catalogue request feeds the showcase (four cards) and supplies real
// photos for categories that have no editorial cover.
const EQUIPMENT_SAMPLE = 8;
const PACKAGE_LIMIT = 4;

/**
 * Customer homepage (`/`, Phase C1 — Forest Editorial storefront): cinematic
 * hero, photography-led categories, a compact equipment showcase, packages, the
 * RentFlow AI band, how renting works, and verified customer reviews. Every
 * listing, price, count, stock figure and quote comes from the API; editorial
 * photography only sets the scene.
 */
export default function CustomerHomePage() {
  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'home-categories',
  );
  const equipment = useResource(
    (signal) =>
      catalogApi
        .equipmentList({ sort: 'newest', limit: EQUIPMENT_SAMPLE }, { signal })
        .then((r) => r.items),
    'home-equipment',
  );
  const packages = useResource(
    (signal) => rentalApi.packages({ signal }).then((r) => r.items.slice(0, PACKAGE_LIMIT)),
    'home-packages',
  );

  return (
    <>
      <HomeHero />
      <HomeCategories categories={categories} equipment={equipment.data} />
      <HomeShowcase equipment={equipment} />
      <HomePackages packages={packages} />
      <div className={CONTAINER}>
        <RecentlyViewedSection title="Pick up where you left off" className="py-10" />
      </div>
      <HomeAssistant />
      <HomeSteps />
      <HomeTestimonials />
    </>
  );
}
