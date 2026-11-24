import { defineConfig } from 'vite';
import { modelPageConfig } from './model-page.vite.mjs';

// The speaking window's page, built on its own into out/speak (D-107).
export default defineConfig(modelPageConfig('speak'));
