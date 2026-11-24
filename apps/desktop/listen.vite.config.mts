import { defineConfig } from 'vite';
import { modelPageConfig } from './model-page.vite.mjs';

// The listening window's page, built on its own into out/listen (D-102).
export default defineConfig(modelPageConfig('listen'));
