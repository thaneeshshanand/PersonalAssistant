import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Plugin, UserConfig } from 'vite';

// The listening page (D-102) and the speaking page (D-107) are each built on
// their own, into out/listen and out/speak, both for `npm run dev` and for the
// packaged app. They are never served by the dev server, so the windows that
// run a model always run the built files under the same strict policy.

const require = createRequire(import.meta.url);
/** The runtime package's own folder: the one the speech library itself resolves to. */
function packageRoot(name: string): string {
  let dir = dirname(require.resolve(name));
  while (dirname(dir) !== dir) {
    try {
      if ((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string }).name === name) return dir;
    } catch {
      // Not the package folder yet.
    }
    dir = dirname(dir);
  }
  throw new Error(`Cannot find ${name}`);
}
const ortDist = packageRoot('onnxruntime-web');

// The runtime loads one script and one WebAssembly file by name at run time.
// They are copied in beside the page so it never looks anywhere else.
const RUNTIME_FILES = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

function modelRuntime(): Plugin {
  return {
    name: 'model-runtime',
    generateBundle(_options, bundle) {
      // The library's own reference to the WebAssembly file makes a second
      // copy under assets/; only the one in ort/ is ever loaded.
      for (const name of Object.keys(bundle)) {
        if (/^assets\/ort-wasm.*\.wasm$/.test(name)) delete bundle[name];
      }
      for (const name of RUNTIME_FILES) {
        this.emitFile({ type: 'asset', fileName: `ort/${name}`, source: readFileSync(join(ortDist, 'dist', name)) });
      }
    },
  };
}

/** The build of one model page, from src/<name> into out/<name>. */
export function modelPageConfig(name: 'listen' | 'speak'): UserConfig {
  return {
    root: resolve(import.meta.dirname, 'src', name),
    base: '/',
    logLevel: 'warn',
    build: {
      outDir: resolve(import.meta.dirname, 'out', name),
      emptyOutDir: true,
      // Nothing becomes an inline data address: the policy allows only files.
      assetsInlineLimit: 0,
      modulePreload: false,
      chunkSizeWarningLimit: 4000,
      rollupOptions: { input: resolve(import.meta.dirname, 'src', name, 'index.html') },
    },
    plugins: [modelRuntime()],
  };
}
