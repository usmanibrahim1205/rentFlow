import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  globalIgnores([
    'design-review/',
    '**/node_modules/',
    '**/dist/',
    // TanStack Start: build-time server bundle and the generated route tree
    '**/.output/',
    'frontend/src/routeTree.gen.ts',
    // Phase 9F lab-performance builds (generated, git-ignored)
    '**/dist-perf/',
    '**/dist-perf-baseline/',
    '.perf-baseline/',
    '**/coverage/',
    'playwright-report/',
    'test-results/',
    'blob-report/',
  ]),

  js.configs.recommended,

  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
    },
  },

  // Backend (Node.js)
  {
    files: ['backend/**/*.{js,mjs}'],
    languageOptions: { globals: globals.node },
  },

  // Cloudflare Email Worker
  {
    files: ['deploy/chatwoot/email-worker/worker.js'],
    languageOptions: {
      globals: { Response: 'readonly', fetch: 'readonly', btoa: 'readonly', console: 'readonly' },
    },
  },
  // Frontend (browser, React)
  {
    files: ['frontend/**/*.{js,jsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
  },
  {
    // TanStack Router file routes intentionally export the `Route` config beside
    // their components (fast refresh is handled by TanStack's code splitting).
    files: [
      'frontend/src/routes/**/*.jsx',
      'frontend/src/router.jsx',
      'frontend/src/pages/RouteErrorPage.jsx',
    ],
    rules: { 'react-refresh/only-export-components': 'off' },
  },

  // Tooling config files and end-to-end tests run in Node
  {
    files: [
      '*.config.js',
      'frontend/*.config.js',
      'frontend/vite-plugins/**/*.js',
      'backend/*.config.js',
      'e2e/**/*.js',
      'e2e-screens/**/*.js',
      'e2e-perf/**/*.js',
      'e2e-production/**/*.js',
      'e2e-demo/**/*.js',
      'integrations/**/*.{js,mjs}',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    // Playwright specs also contain callbacks that run inside the browser (page.evaluate).
    files: [
      'e2e/**/*.spec.js',
      'e2e-screens/**/*.spec.js',
      'e2e-perf/**/*.spec.js',
      'e2e-production/**/*.spec.js',
      'e2e-demo/**/*.spec.js',
      // Phase 10B screenshot harness (Node script driving a browser).
      'e2e-screens/**/*.mjs',
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },

  // Must be last: turns off rules that conflict with Prettier
  prettier,
]);
