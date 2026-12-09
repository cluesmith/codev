import { defineConfig, type PluginOption } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(async ({ command }) => {
  const plugins: PluginOption[] = [react()];
  // Spec 2136: the conversation scenarios' stub Tower, only when Playwright starts the dev server
  // (`CODEV_WEB_FIXTURES=1`, playwright.config.ts) and never in a build.
  if (command === 'serve' && process.env.CODEV_WEB_FIXTURES === '1') {
    const { stubTowerPlugin } = await import('./playwright/fixture/stub-tower');
    plugins.push(stubTowerPlugin());
  }
  return {
    plugins,
    server: {
      proxy: {
        '/api': 'http://localhost:4200',
        '/ws': {
          target: 'ws://localhost:4200',
          ws: true,
        },
        '/terminal': 'http://localhost:4200',
        '/annotation': 'http://localhost:4200',
      },
    },
    base: './',
    build: {
      outDir: 'dist',
      sourcemap: true,
    },
  };
});
