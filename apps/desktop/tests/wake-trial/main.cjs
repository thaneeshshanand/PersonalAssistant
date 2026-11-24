// Throwaway Electron main for the wake trial (features/always-listening.md,
// step 1). One hidden window, its own in-memory session, serving only the
// trial page, the models and the recordings, under the listening page's policy.
const { app, BrowserWindow, net, protocol, session } = require('electron');
const { join, normalize, sep } = require('node:path');
const { pathToFileURL } = require('node:url');

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const desktop = join(__dirname, '..', '..');
const roots = {
  '/models/': process.env.WAKE_MODELS,
  '/speech-model/': join(desktop, 'resources', 'speech-model'),
  '/audio/': process.env.WAKE_AUDIO,
};
const page = join(desktop, 'out', 'wake-trial');

if (app.commandLine.hasSwitch('use-file-for-fake-audio-capture')) {
  app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox');
}
app.enableSandbox();
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const inside = (root, path) => {
  const file = normalize(join(root, path));
  return file.startsWith(root + sep) ? file : null;
};

app.whenReady().then(() => {
  const ses = session.fromPartition('wake-trial');
  ses.protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const prefix = Object.keys(roots).find((p) => path.startsWith(p));
    const file = prefix ? inside(roots[prefix], path.slice(prefix.length)) : inside(page, path);
    if (!file) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    if (file.endsWith('.mjs') || file.endsWith('.js')) headers.set('Content-Type', 'text/javascript');
    if (file.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    headers.set('Content-Security-Policy', CSP);
    return new Response(response.body, { status: response.status, headers });
  });
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('app://trial/') }));
  ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'media'));
  ses.setPermissionCheckHandler((_contents, permission) => permission === 'media');
  const window = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  void window.loadURL('app://trial/index.html');
});
