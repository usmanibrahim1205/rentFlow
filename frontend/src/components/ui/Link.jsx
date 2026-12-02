import { Link as RouterLink } from '@tanstack/react-router';

/**
 * TanStack Router's <Link> with RentFlow's default active matching.
 *
 * TanStack marks a link "active" (class `active`, aria-current="page") when the
 * current path starts with its target, so a link to "/" or "/vendor" would claim to
 * be the current page everywhere. Ordinary links here only count as current on an
 * exact path match; navigation links that should match nested pages pass their own
 * `activeOptions` (see `navLinkProps` in lib/routing.js).
 */
export default function Link({ ref, ...props }) {
  return <RouterLink activeOptions={{ exact: true, includeSearch: false }} {...props} ref={ref} />;
}
