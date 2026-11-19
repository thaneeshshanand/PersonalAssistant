// Runs after the app folder is assembled and before it is signed.
const { execFileSync } = require('node:child_process');
const { existsSync, rmSync } = require('node:fs');
const { join } = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const contents = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents');

  // The app itself makes no network requests, so the blanket permission for
  // unencrypted ones that Electron apps are normally given is taken away.
  execFileSync('plutil', [
    '-replace',
    'NSAppTransportSecurity',
    '-json',
    '{"NSAllowsArbitraryLoads":false}',
    join(contents, 'Info.plist'),
  ]);

  // Electron's own sample app comes along with the copy of Electron being
  // packaged. It is never loaded, so neither it nor its checksum belongs in the result.
  const sample = join(contents, 'Resources', 'default_app.asar');
  if (existsSync(sample)) {
    rmSync(sample);
    execFileSync('plutil', [
      '-remove',
      'ElectronAsarIntegrity.Resources/default_app\\.asar',
      join(contents, 'Info.plist'),
    ]);
  }
};
