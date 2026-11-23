import { Link } from 'react-router';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { catalogApi } from '../../features/catalog/catalog.api.js';
import { useResource } from '../../lib/useResource.js';

export default function CustomerHomePage() {
  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'home-categories',
  );

  return (
    <div className="py-16">
      <section className="max-w-2xl">
        <p className="text-sm font-medium text-accent">Equipment rentals</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          Camera, photography and event equipment rentals
        </h1>
        <p className="mt-4 text-ink-soft">
          Browse professional cameras, lenses, lighting and event gear, with daily rates and
          deposits shown up front.
        </p>
        <Link to="/equipment" className={`${buttonStyles.primary} mt-6`}>
          Browse all equipment
        </Link>
      </section>

      <section className="mt-16 border-t border-line pt-8" aria-labelledby="categories-heading">
        <h2 id="categories-heading" className="text-base font-semibold">
          Browse by category
        </h2>
        {categories.status === 'error' ? (
          <div className="mt-4">
            <LoadError error={categories.error} onRetry={categories.reload} what="categories" />
          </div>
        ) : !categories.data ? (
          <p className="mt-4 text-sm text-muted">Loading categories…</p>
        ) : categories.data.length === 0 ? (
          <p className="mt-4 text-sm text-muted">The catalogue is being prepared.</p>
        ) : (
          <ul className="mt-4 grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
            {categories.data.map((category) => (
              <li key={category.slug} className="bg-paper">
                <Link
                  to={`/equipment?category=${category.slug}`}
                  className="flex h-full flex-col px-5 py-4 hover:bg-surface"
                >
                  <span className="font-medium">{category.name}</span>
                  {category.description && (
                    <span className="mt-1 line-clamp-2 text-sm text-ink-soft">
                      {category.description}
                    </span>
                  )}
                  <span className="mt-2 text-xs text-muted">
                    {category.equipmentCount} item{category.equipmentCount === 1 ? '' : 's'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
