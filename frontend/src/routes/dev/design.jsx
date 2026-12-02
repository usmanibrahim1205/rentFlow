import { createFileRoute, lazyRouteComponent, notFound } from '@tanstack/react-router';

// Development-only design preview (Phase 9A). `import.meta.env.DEV` is statically
// false in production builds, so the page and its chunk are removed there and the
// path answers "not found".
export const Route = createFileRoute('/dev/design')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: import.meta.env.DEV
    ? lazyRouteComponent(() => import('../../dev/DesignPreviewPage.jsx'))
    : () => null,
});
