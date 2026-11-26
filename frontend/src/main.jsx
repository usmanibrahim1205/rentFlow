import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { router } from './app/router.jsx';
import AuthProvider from './features/auth/AuthProvider.jsx';
import RentalCartProvider from './features/rental/RentalCartProvider.jsx';
import ToastProvider from './components/ui/ToastProvider.jsx';
// Self-hosted variable fonts (OFL-1.1), bundled by Vite: no runtime font CDN.
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
import './styles/index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <RentalCartProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </RentalCartProvider>
    </AuthProvider>
  </StrictMode>,
);
