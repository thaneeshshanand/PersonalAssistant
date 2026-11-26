import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// The reminder card's page, built on its own into out/card (D-121). Like the
// listening and speaking pages it is never served by the dev server, so it
// always runs the built files under the strict policy.
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/card'),
  base: '/',
  logLevel: 'warn',
  build: {
    outDir: resolve(import.meta.dirname, 'out/card'),
    emptyOutDir: true,
    // Nothing becomes an inline data address: the policy allows only files.
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: { input: resolve(import.meta.dirname, 'src/card/index.html') },
  },
  plugins: [tailwindcss()],
});
