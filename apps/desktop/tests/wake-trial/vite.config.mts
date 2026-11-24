import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { modelPageConfig } from '../../model-page.vite.mts';

// The wake trial's page, built like the listening page into out/wake-trial.
const base = modelPageConfig('listen');
const root = resolve(import.meta.dirname, 'page');
export default defineConfig({
  ...base,
  root,
  build: {
    ...base.build,
    outDir: resolve(import.meta.dirname, '../../out/wake-trial'),
    rollupOptions: { input: resolve(root, 'index.html') },
  },
});
