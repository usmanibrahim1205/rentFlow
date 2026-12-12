import { Stars } from '../../../features/reviews/StarRating.jsx';
import { reviewsApi } from '../../../features/reviews/reviews.api.js';
import { Container, Reveal, SectionHeading } from '../../../components/storefront/Section.jsx';
import { useResource } from '../../../lib/useResource.js';

const initialOf = (name = '') =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

/** One verified review, quoted. */
function TestimonialCard({ review, style }) {
  return (
    <li
      className="sf-reveal-item rounded-2xl border border-linen bg-sf-card p-5"
      style={style}
    >
      <Stars value={review.rating} label={`${review.rating} out of 5 stars`} />
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">“{review.body}”</p>
      <div className="mt-4 flex items-center gap-2.5 border-t border-linen pt-4">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-sf-tint text-xs font-semibold text-forest ring-1 ring-forest/10"
        >
          {initialOf(review.displayName)}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-ink">{review.displayName}</p>
          <p className="text-xs text-muted">Verified rental</p>
        </div>
      </div>
    </li>
  );
}

/**
 * "What our customers say" — real, verified shop reviews (highest-rated
 * first), never fabricated quotes. Hidden entirely until there are some.
 */
export default function HomeTestimonials() {
  const reviews = useResource(
    (signal) =>
      reviewsApi.forShop({ sort: 'highest', limit: 6 }, { signal }).then((r) => r.items),
    'home-testimonials',
  );
  if (reviews.status !== 'success' || reviews.data.length === 0) return null;

  return (
    <Reveal as="section" aria-labelledby="testimonials-title" className="pt-12 sm:pt-20 lg:pt-28">
      <Container>
        <SectionHeading
          id="testimonials-title"
          eyebrow="What customers say"
          title="Trusted for the details that matter."
        />
        <ul className="mt-6 grid gap-4 sm:mt-8 sm:grid-cols-2 lg:mt-10 lg:grid-cols-3 lg:gap-5">
          {reviews.data.map((review, index) => (
            <TestimonialCard key={review.id} review={review} style={{ '--i': index }} />
          ))}
        </ul>
      </Container>
    </Reveal>
  );
}
