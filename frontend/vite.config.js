import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import externalizeShellScripts from './vite-plugins/externalizeShellScripts.js';

/**
 * TanStack Start in SPA mode.
 *
 * The Express backend stays the only server in production: it serves the API and the
 * built client from FRONTEND_DIST_DIR (frontend/dist). Start therefore prerenders a
 * single HTML shell and writes it as dist/index.html, which Express already returns
 * for every client-side route. Start's own server bundle is only used at build time
 * to render that shell and is kept out of dist/.
 */
export default defineConfig(({ mode }) => ({
  plugins: [
    tanstackStart({
      srcDirectory: 'src',
      router: {
        routesDirectory: 'routes',
        // Generated from src/routes/ on every dev/build run (committed, never edited).
        // Start always writes a TypeScript footer, so the file keeps the .ts name;
        // Vite compiles it like the rest of the app.
        generatedRouteTree: 'routeTree.gen.ts',
        autoCodeSplitting: true,
        quoteStyle: 'single',
        semicolons: true,
      },
      spa: {
        enabled: true,
        prerender: { outputPath: '/index' },
      },
    }),
    // The React plugin must come after the Start plugin.
    react(),
    tailwindcss(),
    // The backend's Content-Security-Policy allows no inline scripts.
    externalizeShellScripts(),
  ],
  environments: {
    client: { build: { outDir: 'dist', assetsDir: mode === 'pages' ? 'app-assets' : 'assets' } },
    ssr: { build: { outDir: '.output/server' } },
  },
  server: {
    port: 5173,
    // The backend's CORS allow-list expects this exact origin.
    strictPort: true,
  },
  preview: {
    port: 4173,
  },
}));
