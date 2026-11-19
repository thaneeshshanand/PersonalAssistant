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
    this.#requireEncryption();
    return safeStorage.decryptString(Buffer.from(blob, 'base64'));
  }

  async set(name: string, value: string): Promise<void> {
    this.#requireEncryption();
    const all = this.#read();
    all[name] = safeStorage.encryptString(value).toString('base64');
    this.#write(all);
  }

  async delete(name: string): Promise<void> {
    const all = this.#read();
    if (!(name in all)) return;
    delete all[name];
    this.#write(all);
  }

  #requireEncryption(): void {
    // Never fall back to storing a secret in the clear.
    if (!safeStorage.isEncryptionAvailable()) {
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
