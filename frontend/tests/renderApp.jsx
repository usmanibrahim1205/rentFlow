import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from '../src/app/routes.jsx';
import AuthProvider from '../src/features/auth/AuthProvider.jsx';
import RentalCartProvider from '../src/features/rental/RentalCartProvider.jsx';

/** Renders the real route table at `path`, wrapped in the real providers. */
export function renderApp(path = '/') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const utils = render(
    <AuthProvider>
      <RentalCartProvider>
        <RouterProvider router={router} />
      </RentalCartProvider>
    </AuthProvider>,
  );
  return { ...utils, router };
}
