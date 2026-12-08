import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The Machine Manager pane (Spec 2041): a second build of apps/web, run after the dashboard's.
 * The dashboard's build empties `dist`; this one adds `dist/pane/` to it, and `copy-dashboard`
 * carries both into the codev package. It emits exactly two files under stable names, which
 * Tower's landing page loads by relative URL and Tower's `/pane/` route serves:
 * `machine-manager-pane.js` (one self-contained script, no code splitting) and
 * `machine-manager-pane.css`. No `eval`, `new Function` or `data:` fonts, for Codev Cloud's CSP.
 */
export default defineConfig({
  plugins: [react()],
  base: './',
  publicDir: false,
  // Library mode leaves `process.env` alone; React's production build needs it replaced.
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/pane',
    emptyOutDir: false,
    sourcemap: false,
    // Class fields stay native: lowered, esbuild's helpers land outside the IIFE, as globals on the host page.
    target: 'es2022',
    cssCodeSplit: false,
    lib: {
      entry: 'src/pane/main.tsx',
      formats: ['iife'],
      // Vite requires a name for an IIFE. The entry exports nothing, so the IIFE assigns
      // nothing to it: the pane's one global is `window.codevMachineManagerPane`.
      name: 'codevMachineManagerPaneBundle',
      fileName: () => 'machine-manager-pane.js',
      cssFileName: 'machine-manager-pane',
    },
  },
});
