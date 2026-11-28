import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { modelPageConfig } from '../../model-page.vite.mts';

// The interrupt trial's listening page, built like the listening page into out/interrupt-trial.
const base = modelPageConfig('listen');
const root = resolve(import.meta.dirname, 'listen');
export default defineConfig({
  ...base,
  root,
  build: {
    ...base.build,
    outDir: resolve(import.meta.dirname, '../../out/interrupt-trial'),
    rollupOptions: { input: resolve(root, 'index.html') },
  },
});
