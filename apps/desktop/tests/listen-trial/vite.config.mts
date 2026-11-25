import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { modelPageConfig } from '../../model-page.vite.mts';

// The listening trial's page, built like the listening page into out/listen-trial.
const base = modelPageConfig('listen');
const root = resolve(import.meta.dirname, 'page');
export default defineConfig({
  ...base,
  root,
  build: {
    ...base.build,
    outDir: resolve(import.meta.dirname, '../../out/listen-trial'),
    rollupOptions: { input: resolve(root, 'index.html') },
  },
});
