/**
 * Ports are the only way the core touches anything platform-specific. The
 * desktop app backs them with macOS services; a cloud host backs them with
 * its own. The core itself never imports a platform module.
 */

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

export interface Clock {
  now(): Date;
}

/** Shows the platform's folder chooser. Resolves to null when the user cancels. */
export interface FolderPicker {
  pick(request: { title: string; startIn: string | null }): Promise<string | null>;
}

/** Something to tell the user about now, wherever the host can reach them. */
export interface Notice {
  title: string;
  body: string;
  /** What it concerns, so the host can offer fitting buttons. */
  about: { kind: 'reminder'; id: string } | { kind: 'birthday' } | { kind: 'task' } | { kind: 'inbox' };
}

export interface Notifier {
  show(notice: Notice): Promise<void>;
}

/** Shows a web page to the user in their own browser. Used for Google's sign-in page only. */
export interface BrowserOpener {
  open(url: string): Promise<void>;
}

/** Moves a file somewhere the user can restore it from. */
export interface FileTrash {
  trash(path: string): Promise<void>;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

/** Keeps secrets in process memory. For tests and smoke checks only. */
export class MemorySecretStore implements SecretStore {
  readonly #values = new Map<string, string>();

  async get(name: string): Promise<string | null> {
    return this.#values.get(name) ?? null;
  }

  async set(name: string, value: string): Promise<void> {
    this.#values.set(name, value);
  }

  async delete(name: string): Promise<void> {
    this.#values.delete(name);
  }
}
