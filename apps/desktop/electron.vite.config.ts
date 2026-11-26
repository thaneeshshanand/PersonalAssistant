import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Workspace packages are TypeScript source, so they are bundled rather than
// left as runtime requires. Native modules stay external.
const workspacePackages = ['@assistant/core', '@assistant/protocol'];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: workspacePackages },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // The core runs in its own process; this is that process's entry.
          core: resolve(__dirname, 'src/core-host/entry.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      // A sandboxed preload cannot require node_modules, so it is self-contained.
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // The listening window has its own, smaller bridge.
          listen: resolve(__dirname, 'src/preload/listen.ts'),
          // So has the speaking window.
          speak: resolve(__dirname, 'src/preload/speak.ts'),
          // And the reminder card.
          card: resolve(__dirname, 'src/preload/card.ts'),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
