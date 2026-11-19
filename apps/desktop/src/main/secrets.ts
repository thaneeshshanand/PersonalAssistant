import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { safeStorage } from 'electron';
import type { SecretStore } from '@assistant/core';

/**
 * Secrets encrypted with a key that macOS keeps in the login Keychain
 * (Electron safeStorage). The file on disk holds only ciphertext.
 */
export class KeychainSecretStore implements SecretStore {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  async get(name: string): Promise<string | null> {
    const blob = this.#read()[name];
    if (blob === undefined) return null;
    await this.#requireEncryption();
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(blob, 'base64'));
    // The operating system has moved to a newer key: store the value again under it.
    if (shouldReEncrypt) await this.set(name, result);
    return result;
  }

  async set(name: string, value: string): Promise<void> {
    await this.#requireEncryption();
    const blob = (await safeStorage.encryptStringAsync(value)).toString('base64');
    // Read, change and write in one go, with no pause in between, so two
    // values being saved at the same moment cannot overwrite each other.
    const all = this.#read();
    all[name] = blob;
    this.#write(all);
  }

  async delete(name: string): Promise<void> {
    const all = this.#read();
    if (!(name in all)) return;
    delete all[name];
    this.#write(all);
  }

  async #requireEncryption(): Promise<void> {
    // Never fall back to storing a secret in the clear.
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('Operating system encryption is unavailable; refusing to handle secrets.');
    }
  }

  #read(): Record<string, string> {
    if (!existsSync(this.#file)) return {};
    const parsed: unknown = JSON.parse(readFileSync(this.#file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Secret store file is corrupt.');
    }
    const result: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') result[key] = value;
    }
    return result;
  }

  #write(all: Record<string, string>): void {
    // Write-then-rename so a crash cannot leave a half-written file.
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, JSON.stringify(all), { mode: 0o600 });
    renameSync(temporary, this.#file);
  }
}
