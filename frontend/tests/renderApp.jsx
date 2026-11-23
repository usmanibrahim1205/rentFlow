import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from '../src/app/routes.jsx';
import AuthProvider from '../src/features/auth/AuthProvider.jsx';

/** Renders the real route table at `path`, wrapped in the real AuthProvider. */
export function renderApp(path = '/') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const utils = render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { ...utils, router };
}
