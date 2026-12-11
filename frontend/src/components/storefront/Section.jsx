import { ArrowRight } from 'lucide-react';
import Link from '../ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { CONTAINER } from './styles.js';
import { useReveal } from './useReveal.js';

/** Storefront content frame (80rem, editorial gutters). */
export function Container({ as: Tag = 'div', className = '', children, ...props }) {
  return (
    <Tag className={`${CONTAINER} ${className}`} {...props}>
      {children}
    </Tag>
  );
}

/**
 * Block that reveals its `.sf-reveal-item` children as it scrolls into view
 * (see useReveal). Without JavaScript support or with reduced motion it is a
 * plain wrapper.
 */
export function Reveal({ as: Tag = 'div', className = '', children, ...props }) {
  const ref = useReveal();
  return (
    <Tag ref={ref} className={className} {...props}>
      {children}
    </Tag>
  );
}

/**
 * Editorial section heading: tracked eyebrow with a short rule, a serif
 * headline and an optional trailing text link. `tone="dark"` on forest bands.
 */
export function SectionHeading({ id, eyebrow, title, action, tone = 'light', className = '' }) {
  const dark = tone === 'dark';
  return (
    <div className={`flex flex-wrap items-end justify-between gap-x-8 gap-y-4 ${className}`.trim()}>
      <div className="sf-reveal-item max-w-3xl">
        <p
          className={`sf-eyebrow flex items-center gap-3 ${dark ? 'text-sf-sage-on-dark' : 'text-forest'}`}
        >
          {eyebrow}
          <span
            aria-hidden="true"
            className={`h-px w-8 ${dark ? 'bg-ivory/35' : 'bg-forest/30'}`}
          />
        </p>
        <h2 id={id} className={`mt-3 sf-headline ${dark ? 'text-ivory' : 'text-ink'}`}>
          {title}
        </h2>
      </div>
      {action && (
        <div className="sf-reveal-item" style={{ '--i': 1 }}>
          {action}
        </div>
      )}
    </div>
  );
}

/** Quiet text link with an underline that withdraws and an arrow that nudges on hover. */
export function TextLink({ to, children, tone = 'light', className = '', ...props }) {
  return (
    <Link
      {...linkTo(to)}
      className={`group inline-flex min-h-11 items-center gap-2 text-sm font-semibold ${
        tone === 'dark' ? 'text-ivory' : 'text-forest'
      } ${className}`}
      {...props}
    >
      <span className="sf-underline pb-0.5">{children}</span>
      <ArrowRight aria-hidden="true" strokeWidth={1.75} className="sf-arrow size-4" />
    </Link>
  );
}
