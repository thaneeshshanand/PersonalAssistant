import { utilityProcess } from 'electron';
import type { Notice, SecretStore } from '@assistant/core';
import {
  createDispatcher,
  events,
  hostPorts,
  RpcPeer,
  SystemStatus,
  type Transport,
} from '@assistant/protocol';
import { startupClock, type StartupClock } from './startup-clock';

export interface CoreProcessOptions {
  /** Bundled entry script of the core host. */
  entry: string;
  dataDir: string;
  appVersion: string;
  engine: 'claude' | 'fake';
  /** Locations the agent may never be given, such as this app's own files. */
  protectedDirs: string[];
  /** Alternate home folder for tests; null in normal use. */
  home: string | null;
  /** Scheduler interval for tests; null in normal use. */
  schedulerIntervalMs: number | null;
  /** The Claude engine program shipped inside an installed app; null to let the SDK find its own. */
  claudeExecutable: string | null;
  /** A stand-in for Google's servers, for tests; null in normal use. */
  googleBaseUrl: string | null;
  /** A stand-in for the model providers reached with a key, for tests; null in normal use. */
  providerBaseUrl: string | null;
  /** Opens Google's sign-in page in the user's browser, after checking the address. */
  openSignInPage(url: string): Promise<void>;
  secrets: SecretStore;
  /** Shows the system folder chooser; resolves to null when cancelled. */
  pickFolder(request: { title: string; startIn: string | null }): Promise<string | null>;
  /** Moves a file to the Trash. */
  trashFile(path: string): Promise<void>;
  /** Shows a notification. */
  notify(notice: Notice): void;
  onEvent: (topic: string, payload: unknown) => void;
  /** Called when the process ends without stop() having been called. */
  onExit?: (code: number) => void;
}

export interface CoreProcess {
  readonly peer: RpcPeer;
  /** Resolves once the database is open and the API is being served. */
  readonly ready: Promise<SystemStatus>;
  stop(): void;
}

/**
 * Runs the core in its own process. It gets no window, no network port and a
 * minimal environment; it reaches platform services only through the ports
 * served here.
 */
export function startCore(options: CoreProcessOptions): CoreProcess {
  const child = utilityProcess.fork(options.entry, [], {
    serviceName: 'Assistant Core',
    stdio: 'pipe',
    env: minimalEnvironment(),
  });
  child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[core] ${chunk.toString()}`));
  child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[core] ${chunk.toString()}`));

  const transport: Transport = {
    send: (message) => child.postMessage(message),
    onMessage: (listener) => child.on('message', listener),
  };

  // Reading a secret can wait on macOS asking for your login password; the
  // start-up clock does not count that time (startup-clock.ts).
  let clock: StartupClock = { waitStarted: () => {}, waitEnded: () => {}, stop: () => {} };
  const keychain = <T>(request: () => Promise<T>): Promise<T> => {
    clock.waitStarted();
    return request().finally(() => clock.waitEnded());
  };

  const peer = new RpcPeer(
    transport,
    createDispatcher(hostPorts, {
      'host.config': () => ({
        dataDir: options.dataDir,
        appVersion: options.appVersion,
        engine: options.engine,
        protectedDirs: options.protectedDirs,
        home: options.home,
        schedulerIntervalMs: options.schedulerIntervalMs,
        claudeExecutable: options.claudeExecutable,
        googleBaseUrl: options.googleBaseUrl,
        providerBaseUrl: options.providerBaseUrl,
      }),
      'browser.open': async ({ url }) => {
        await options.openSignInPage(url);
        return null;
      },
      'folders.pick': (request) => options.pickFolder(request),
      'files.trash': async ({ path }) => {
        await options.trashFile(path);
        return null;
      },
      'notifications.show': (notice) => {
        options.notify(notice);
        return null;
      },
      'secrets.get': ({ name }) => keychain(() => options.secrets.get(name)),
      'secrets.set': async ({ name, value }) => {
        await keychain(() => options.secrets.set(name, value));
        return null;
      },
      'secrets.delete': async ({ name }) => {
        await keychain(() => options.secrets.delete(name));
        return null;
      },
    }),
    { onInternalError: (error, context) => console.error(`[core-host] ${context}`, error) },
  );

  const ready = new Promise<SystemStatus>((resolve, reject) => {
    clock = startupClock(() => reject(new Error('The core did not start in time.')));
    const settle = (finish: () => void): void => {
      clock.stop();
      finish();
    };
    peer.onEvent((topic, payload) => {
      if (topic === 'core.ready') {
        const status = SystemStatus.safeParse(payload);
        settle(() =>
          status.success ? resolve(status.data) : reject(new Error('Core sent an invalid status.')),
        );
      } else if (topic === 'core.failed') {
        const failure = events['core.failed'].safeParse(payload);
        settle(() => reject(new Error(failure.success ? failure.data.message : 'Core failed.')));
      }
    });
    child.once('exit', (code) => settle(() => reject(new Error(`Core exited with code ${code}.`))));
  });
  // Callers await `ready` when they need it; an early failure must not crash the app.
  ready.catch(() => {});

  peer.onEvent(options.onEvent);

  let stopping = false;
  child.once('exit', (code) => {
    // Anything still waiting for an answer gets told now rather than timing out.
    peer.close();
    if (!stopping) options.onExit?.(code);
  });

  return {
    peer,
    ready,
    stop() {
      stopping = true;
      peer.close();
      child.kill();
    },
  };
}

/** The core never inherits the shell environment, which may hold unrelated credentials. */
function minimalEnvironment(): Record<string, string> {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'USER'];
  const env: Record<string, string> = {};
  for (const name of keep) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
