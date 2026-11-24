#!/usr/bin/env node
// Checks the packaged app from the outside:  npm run package:verify  [-- --live]
//
// An installed build cannot be driven by the test tools, because it refuses a
// debugger. So this looks at what was built (switches fixed into the binary,
// signatures, layout) and then runs the app's own --self-test under conditions
// an attacker might set up. Every launch uses a throwaway data folder and a
// stand-in keychain, so nothing real is touched.
//
// --live also asks the model one short question through the bundled engine,
// which uses the Claude subscription.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { MODELS, sha256Of } from './speech-model.mjs';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const appName = 'Personal Assistant';
const app = join(desktop, 'release', `mac-${process.arch}`, `${appName}.app`);
const live = process.argv.includes('--live');
const MICROPHONE_SENTENCE =
  'So you can talk to the assistant. The sound is turned into text on this Mac and is not kept or sent anywhere.';

if (!existsSync(app)) {
  console.error(`No packaged app at ${app}. Run "npm run package" first.`);
  process.exit(2);
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-verify-')));
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `\n      ${detail}` : ''}`);
};
const check = async (name, run) => {
  try {
    const outcome = await run();
    record(name, outcome.ok, outcome.detail);
  } catch (error) {
    record(name, false, error instanceof Error ? error.message : String(error));
  }
};

const binaryOf = (bundle) => join(bundle, 'Contents', 'MacOS', appName);
const resourcesOf = (bundle) => join(bundle, 'Contents', 'Resources');
const tool = (command, args) => spawnSync(command, args, { encoding: 'utf8' });

/** Starts the app with a fresh data folder of its own and waits for it to end. */
function launch(args, { env = {}, bundle = app, timeoutMs = 60_000 } = {}) {
  const dataDir = mkdtempSync(join(scratch, 'data-'));
  const run = spawnSync(binaryOf(bundle), [...args, `--user-data-dir=${dataDir}`], {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, USER: process.env.USER, ...env },
  });
  let report = null;
  const start = run.stdout.indexOf('{\n');
  if (start !== -1) {
    try {
      report = JSON.parse(run.stdout.slice(start, run.stdout.lastIndexOf('}') + 1));
    } catch {
      report = null;
    }
  }
  return { status: run.status, signal: run.signal, stdout: run.stdout, stderr: run.stderr, report, dataDir };
}

const selfTest = ['--self-test', '--use-mock-keychain'];
const failedChecks = (report) =>
  (report?.checks ?? []).filter((item) => !item.ok).map((item) => `${item.name}: ${item.detail}`).join('; ');

// --- What was built ----------------------------------------------------------

await check('switches fixed into the binary', async () => {
  const wire = await getCurrentFuseWire(app);
  const expected = {
    RunAsNode: false,
    EnableNodeOptionsEnvironmentVariable: false,
    EnableNodeCliInspectArguments: false,
    OnlyLoadAppFromAsar: true,
    EnableEmbeddedAsarIntegrityValidation: true,
    EnableCookieEncryption: true,
    GrantFileProtocolExtraPrivileges: false,
  };
  const wrong = Object.entries(expected).filter(
    ([name, on]) => wire[FuseV1Options[name]] !== (on ? FuseState.ENABLE : FuseState.DISABLE),
  );
  return { ok: wrong.length === 0, detail: wrong.map(([name]) => `${name} is not as expected`).join(', ') };
});

await check('app signature is valid, with the hardened runtime', async () => {
  const verified = tool('codesign', ['--verify', '--deep', '--strict', app]);
  const described = tool('codesign', ['-dvv', app]).stderr;
  const flags = /flags=\S+/.exec(described)?.[0] ?? 'no flags';
  const signer = /Authority=(.+)/.exec(described)?.[1] ?? (described.includes('Signature=adhoc') ? 'ad hoc (this Mac only)' : 'unknown');
  return {
    ok: verified.status === 0 && flags.includes('runtime'),
    detail: `${flags}, signed: ${signer}${verified.status === 0 ? '' : `, ${verified.stderr.trim()}`}`,
  };
});

await check('entitlements are exactly the minimum', async () => {
  const xml = tool('codesign', ['-d', '--entitlements', '-', '--xml', app]).stdout;
  const granted = [...xml.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]).sort();
  // The microphone is for the listening window (D-102). No camera, no network server, nothing else.
  const expected = [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.disable-library-validation',
    'com.apple.security.device.audio-input',
  ];
  return { ok: granted.join() === expected.join(), detail: granted.join(', ') };
});

await check('asks for the microphone with a true sentence', async () => {
  const plist = tool('plutil', ['-extract', 'NSMicrophoneUsageDescription', 'raw', join(app, 'Contents', 'Info.plist')]);
  return { ok: plist.stdout.trim() === MICROPHONE_SENTENCE, detail: plist.stdout.trim() || plist.stderr.trim() };
});

for (const model of MODELS) {
  const manifest = JSON.parse(readFileSync(join(desktop, model.manifest), 'utf8'));
  const label = { 'speech-model': 'the speech model', 'voice-model': 'the voice model', 'wake-model': 'the wake model' }[model.folder];
  await check(`${label} is exactly the pinned files`, async () => {
    const folder = join(resourcesOf(app), model.folder);
    const found = [];
    const walk = (dir, prefix) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
        else found.push(`${prefix}${entry.name}`);
      }
    };
    walk(folder, '');
    const pinned = Object.keys(manifest.files).sort();
    const wrong = [];
    for (const [name, expected] of Object.entries(manifest.files)) {
      const file = join(folder, name);
      if (!existsSync(file) || (await sha256Of(file)) !== expected.sha256) wrong.push(name);
    }
    return {
      ok: found.sort().join() === pinned.join() && wrong.length === 0,
      detail: `${found.length} files${wrong.length ? `; not matching: ${wrong.join(', ')}` : ''}`,
    };
  });
}

await check("bundled Claude engine still carries Anthropic's signature", async () => {
  const engine = join(resourcesOf(app), 'claude-engine', 'claude');
  const verified = tool('codesign', ['--verify', '--strict', engine]);
  const described = tool('codesign', ['-dvv', engine]).stderr;
  return {
    ok: verified.status === 0 && described.includes('TeamIdentifier=Q6L2SF6YDW'),
    detail: /Authority=(.+)/.exec(described)?.[1] ?? 'no signing authority found',
  };
});

await check('nothing unexpected in the bundle', async () => {
  const resources = readdirSync(resourcesOf(app)).filter((name) => !name.endsWith('.lproj'));
  const loose = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else loose.push(join(dir, entry.name));
    }
  };
  walk(join(resourcesOf(app), 'app.asar.unpacked'));
  const expected = ['app.asar', 'app.asar.unpacked', 'claude-engine', 'font-licenses', 'icon.icns', 'speech-model', 'voice-model', 'wake-model'];
  const plist = tool('plutil', ['-p', join(app, 'Contents', 'Info.plist')]).stdout;
  return {
    ok:
      resources.sort().join() === expected.join() &&
      loose.every((path) => path.endsWith('.node')) &&
      !plist.includes('default_app') &&
      /"NSAllowsArbitraryLoads" => (false|0)/.test(plist) &&
      !plist.includes('NSExceptionDomains'),
    detail: `resources: ${resources.join(', ')}; outside the archive: ${loose.map((path) => path.split('/').pop()).join(', ')}`,
  };
});

// --- How it behaves ----------------------------------------------------------

await check('self-test passes, ignoring the switches meant for tests', async () => {
  const decoy = mkdtempSync(join(scratch, 'decoy-'));
  const run = launch(selfTest, {
    env: {
      ASSISTANT_ENGINE: 'fake',
      ASSISTANT_USER_DATA: decoy,
      ASSISTANT_E2E_HOME: decoy,
      ASSISTANT_E2E_PICK_FILE: join(decoy, 'pick'),
      ASSISTANT_E2E_NOTICES_FILE: join(decoy, 'notices'),
      ASSISTANT_E2E_BROWSER_FILE: join(decoy, 'browser'),
      ASSISTANT_E2E_GOOGLE_URL: 'http://127.0.0.1:9',
      ASSISTANT_E2E_PROVIDER_URL: 'http://127.0.0.1:9',
      ASSISTANT_E2E_LISTEN_FILE: join(decoy, 'listen'),
      ASSISTANT_E2E_SPEAK_FILE: join(decoy, 'speak'),
      ASSISTANT_E2E_VOICE_MODEL_DIR: decoy,
    },
  });
  const report = run.report;
  const usedOwnFolder = report !== null && realpathSync(report.userData) === realpathSync(run.dataDir);
  const decoyUntouched = readdirSync(decoy).length === 0;
  return {
    ok: run.status === 0 && report?.selfTest === 'passed' && report.packaged === true && usedOwnFolder && decoyUntouched,
    detail:
      report === null
        ? `no report (exit ${run.status}): ${run.stderr.trim().slice(-300)}`
        : `${report.checks.length} checks, Electron ${report.electron}${failedChecks(report) ? `; failed: ${failedChecks(report)}` : ''}`,
  };
});

for (const flag of [
  '--remote-debugging-port=0',
  '--inspect=0',
  '--js-flags=--expose-gc',
  '--no-sandbox',
  '--load-extension=/tmp',
  '--use-fake-device-for-media-stream',
  '--use-file-for-fake-audio-capture=/tmp/words.wav',
]) {
  await check(`refuses to start with ${flag}`, async () => {
    const run = launch([...selfTest, flag], { timeoutMs: 20_000 });
    return { ok: run.status === 1 && run.stderr.includes('does not start with'), detail: `exit ${run.status ?? run.signal}` };
  });
}

await check('refuses the stand-in keychain outside a self-test', async () => {
  const run = launch(['--use-mock-keychain'], { timeoutMs: 20_000 });
  return { ok: run.status === 1 && run.stderr.includes('does not start with'), detail: `exit ${run.status ?? run.signal}` };
});

await check('cannot be run as a plain Node.js interpreter', async () => {
  // If it could, "--self-test" would be an unknown Node option and no report would appear.
  const run = launch(selfTest, { env: { ELECTRON_RUN_AS_NODE: '1' } });
  return { ok: run.status === 0 && run.report?.selfTest === 'passed', detail: `exit ${run.status ?? run.signal}` };
});

await check('does not load code named in NODE_OPTIONS', async () => {
  const marker = join(scratch, 'injected.txt');
  const inject = join(scratch, 'inject.cjs');
  writeFileSync(inject, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`);
  const run = launch(selfTest, { env: { NODE_OPTIONS: `--require ${inject}` } });
  return { ok: run.report?.selfTest === 'passed' && !existsSync(marker), detail: existsSync(marker) ? 'the injected file ran' : '' };
});

await check('a copy with altered code does not run', async () => {
  // Change one character of the app's code inside a copy of the bundle. The
  // checksum fixed into the app no longer matches, so it must refuse to start.
  // (macOS may show a "quit unexpectedly" notice for this copy; that is the refusal.)
  const copy = join(scratch, `${appName}.app`);
  execFileSync('cp', ['-cR', app, copy]);
  const archive = join(resourcesOf(copy), 'app.asar');
  const bytes = readFileSync(archive);
  const at = bytes.indexOf('does not start with');
  if (at === -1) return { ok: false, detail: 'could not find the text to alter' };
  bytes[at] = 'D'.charCodeAt(0);
  writeFileSync(archive, bytes);
  const run = launch(selfTest, { bundle: copy, timeoutMs: 30_000 });
  rmSync(copy, { recursive: true, force: true });
  return { ok: run.status !== 0 && run.report === null, detail: `ended with ${run.signal ?? `exit ${run.status}`}` };
});

if (live) {
  await check('the model answers through the bundled engine (uses the subscription)', async () => {
    const run = launch(['--self-test=live', '--use-mock-keychain'], { timeoutMs: 180_000 });
    const answer = run.report?.checks.find((item) => item.name.startsWith('the model answers'));
    return {
      ok: run.status === 0 && answer?.ok === true,
      detail: answer?.detail ?? `no report (exit ${run.status}): ${run.stderr.trim().slice(-300)}`,
    };
  });
}

rmSync(scratch, { recursive: true, force: true });
const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed${live ? '' : ' (model round trip not run; add --live)'}.`);
process.exit(failed.length === 0 ? 0 : 1);
