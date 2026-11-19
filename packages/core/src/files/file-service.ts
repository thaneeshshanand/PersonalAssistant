import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { ToolError } from '../gateway/tool';
import {
  checkPath,
  type FolderRoot,
  type PathAccess,
  type PathCheck,
  type PathEnvironment,
} from '../security/paths';

export const MAX_READ_BYTES = 256 * 1024;
export const MAX_WRITE_BYTES = 1024 * 1024;
const MAX_LIST_ENTRIES = 500;

/**
 * The assistant writes documents, not programs. Anything outside this list is
 * refused, so it cannot leave behind something that runs when opened.
 */
export const WRITABLE_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.text',
  '.csv',
  '.tsv',
  '.json',
  '.yaml',
  '.yml',
  '.log',
  '.org',
  '.ics',
]);

export interface FileEntry {
  path: string;
  type: 'file' | 'folder';
  size: number | null;
  modifiedAt: string;
}

export interface FileServiceDeps {
  roots(): FolderRoot[];
  environment: PathEnvironment;
  /** Moves a file to the platform's trash. */
  trash(path: string): Promise<void>;
}

/**
 * File operations for the agent. Every method resolves its path through the
 * path guard first and touches only the fully resolved location it returns.
 */
export class FileService {
  readonly #deps: FileServiceDeps;

  constructor(deps: FileServiceDeps) {
    this.#deps = deps;
  }

  /** The guard's verdict on a path, for tools to consult before policy runs. */
  check(path: string, access: PathAccess): PathCheck {
    return checkPath(path, access, this.#deps.roots(), this.#deps.environment);
  }

  list(path: string | undefined, depth: number): { folder: string; entries: FileEntry[]; truncated: boolean } {
    const target = path ?? this.#workspacePath();
    const checked = this.#require(target, 'read');
    if (!checked.exists || !statSync(checked.realPath).isDirectory()) {
      throw new ToolError('That is not a folder.');
    }
    const entries: FileEntry[] = [];
    let truncated = false;

    const walk = (dir: string, remaining: number): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entries.length >= MAX_LIST_ENTRIES) {
          truncated = true;
          return;
        }
        const full = join(dir, entry.name);
        // Each entry goes back through the guard: hidden names, key files and
        // links that lead outside the shared folders are left out entirely.
        const inner = this.check(full, 'read');
        if (!inner.ok || inner.realPath !== full) continue;
        if (!entry.isDirectory() && !entry.isFile()) continue;
        const stats = statSync(full);
        entries.push({
          path: relative(checked.realPath, full),
          type: entry.isDirectory() ? 'folder' : 'file',
          size: entry.isFile() ? stats.size : null,
          modifiedAt: stats.mtime.toISOString(),
        });
        if (entry.isDirectory() && remaining > 1) walk(full, remaining - 1);
      }
    };
    walk(checked.realPath, depth);
    return { folder: checked.realPath, entries, truncated };
  }

  read(path: string): { path: string; content: string; truncated: boolean; size: number } {
    const checked = this.#require(path, 'read');
    if (!checked.exists) throw new ToolError('There is no file at that path.');

    const fd = this.#open(checked.realPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile()) throw new ToolError('That is not a file.');
      const length = Math.min(stats.size, MAX_READ_BYTES);
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, 0);
      const bytes = buffer.subarray(0, read);
      if (bytes.includes(0)) throw new ToolError('That file is not text, so it cannot be read.');
      return {
        path: checked.realPath,
        content: bytes.toString('utf8'),
        truncated: stats.size > MAX_READ_BYTES,
        size: stats.size,
      };
    } finally {
      closeSync(fd);
    }
  }

  write(path: string, content: string, overwrite: boolean): { path: string; created: boolean; size: number } {
    const checked = this.#require(path, 'write');
    this.#requireWritableType(checked.realPath);
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.length > MAX_WRITE_BYTES) throw new ToolError('That is too much to write in one file.');
    if (checked.exists && !overwrite) {
      throw new ToolError('A file already exists there. Set overwrite to replace it.');
    }
    if (checked.exists && !statSync(checked.realPath).isFile()) throw new ToolError('That is not a file.');

    // Parent folders are created only below a folder the guard already accepted.
    mkdirSync(dirname(checked.realPath), { recursive: true, mode: 0o755 });
    const flags =
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_NOFOLLOW |
      (checked.exists ? constants.O_TRUNC : constants.O_EXCL);
    // 0o644: readable and writable, never executable.
    const fd = this.#open(checked.realPath, flags, 0o644);
    try {
      writeSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    return { path: checked.realPath, created: !checked.exists, size: bytes.length };
  }

  move(from: string, to: string): { from: string; to: string } {
    // Moving takes a file out of its folder, so the source needs write access too.
    const source = this.#require(from, 'write');
    const target = this.#require(to, 'write');
    if (!source.exists || !statSync(source.realPath).isFile()) {
      throw new ToolError('There is no file at the source path.');
    }
    if (target.exists) throw new ToolError('Something already exists at the destination.');
    this.#requireWritableType(target.realPath);
    mkdirSync(dirname(target.realPath), { recursive: true, mode: 0o755 });
    try {
      renameSync(source.realPath, target.realPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
        throw new ToolError('Moving a file between different drives is not supported.');
      }
      throw error;
    }
    return { from: source.realPath, to: target.realPath };
  }

  async remove(path: string): Promise<{ path: string }> {
    const checked = this.#require(path, 'write');
    if (!checked.exists || !statSync(checked.realPath).isFile()) {
      throw new ToolError('There is no file at that path.');
    }
    await this.#deps.trash(checked.realPath);
    return { path: checked.realPath };
  }

  #workspacePath(): string {
    const workspace = this.#deps.roots().find((root) => root.kind === 'workspace');
    if (!workspace) throw new ToolError('No workspace folder has been chosen yet.');
    return workspace.path;
  }

  #require(path: string, access: PathAccess): Extract<PathCheck, { ok: true }> {
    const checked = this.check(path, access);
    if (!checked.ok) throw new ToolError(checked.reason);
    return checked;
  }

  #requireWritableType(realPath: string): void {
    const extension = extname(realPath).toLowerCase();
    if (!WRITABLE_EXTENSIONS.has(extension)) {
      throw new ToolError(
        `Only text documents can be written (${[...WRITABLE_EXTENSIONS].join(', ')}), not "${extension || 'no extension'}".`,
      );
    }
  }

  #open(realPath: string, flags: number, mode?: number): number {
    try {
      return openSync(realPath, flags, mode);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // ELOOP: the final component turned into a link after it was checked.
      if (code === 'ELOOP') throw new ToolError('That path is a link, which is not allowed.');
      if (code === 'EEXIST') throw new ToolError('A file already exists there.');
      if (code === 'ENOENT') throw new ToolError('There is no file at that path.');
      if (code === 'EACCES' || code === 'EPERM') throw new ToolError('macOS did not allow access to that file.');
      throw error;
    }
  }
}
