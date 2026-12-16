import { defineConfig } from 'vite';

/**
 * Dev-only config for the `examples/` page (`pnpm dev:example`). Kept minimal — no React plugin
 * dependency; esbuild's automatic JSX runtime transpiles the .tsx (HMR full-reload is fine for a
 * smoke page). The example is never built into the published package.
 */
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  // Vite's dependency scan compiles JSX the classic way and so never sees the automatic runtime the
  // page's modules import. Left to find it on the first page load, Vite bundles again under that page
  // and reloads it, and a page that misses the reload never renders (#2381, the Playwright suite's
  // first tests on a fresh checkout).
  optimizeDeps: { include: ['react/jsx-dev-runtime'] },
});
