import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

/**
 * The path guard. Every file path the agent supplies is resolved to where it
 * really points on disk and then checked against the folders the user has
 * shared. Nothing in this module trusts the shape of the string it is given.
 */

export interface FolderRoot {
  id: string;
  kind: 'workspace' | 'grant';
  /** Fully resolved path of the folder. */
  path: string;
  mode: 'read' | 'read-write';
}

export type PathAccess = 'read' | 'write';

export interface PathEnvironment {
  home: string;
  /** Places that may never be reached or shared, such as the app's own data. */
  protectedDirs: string[];
}

export type PathCheck =
  | { ok: true; realPath: string; root: FolderRoot; exists: boolean }
  | { ok: false; reason: string };

const MAX_PATH_LENGTH = 4096;

/** File names that commonly hold credentials, refused even inside a shared folder. */
const SENSITIVE_NAMES: RegExp[] = [
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|keychain|keychain-db)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^credentials(\.[a-z0-9]+)?$/i,
  /service[-_]?account.*\.json$/i,
  /^secrets?(\.[a-z0-9]+)?$/i,
];

export function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** Checks one path against the shared folders for the kind of access requested. */
export function checkPath(
  requested: unknown,
  access: PathAccess,
  roots: FolderRoot[],
  environment: PathEnvironment,
): PathCheck {
  if (typeof requested !== 'string' || requested.length === 0) {
    return { ok: false, reason: 'No path was given.' };
  }
  if (requested.length > MAX_PATH_LENGTH || requested.includes('\0')) {
    return { ok: false, reason: 'That is not a valid path.' };
  }

  let lexical: string;
  if (requested === '~' || requested.startsWith('~/')) {
    lexical = resolve(environment.home, requested.slice(2));
  } else if (isAbsolute(requested)) {
    lexical = resolve(requested);
  } else {
    const workspace = roots.find((root) => root.kind === 'workspace');
    if (!workspace) return { ok: false, reason: 'No workspace folder has been chosen yet.' };
    lexical = resolve(workspace.path, requested);
  }

  const resolved = resolveReal(lexical);
  if (!resolved.ok) return resolved;
  const { realPath, exists } = resolved;

  // The longest matching folder wins, so a grant inside the workspace keeps its own mode.
  const root = roots
    .filter((candidate) => stillWhereItWas(candidate) && isInside(realPath, candidate.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!root) {
    return { ok: false, reason: 'That location is outside the folders you have shared with the assistant.' };
  }
  if (environment.protectedDirs.some((dir) => isInside(realPath, dir))) {
    return { ok: false, reason: 'That location is protected and can never be shared.' };
  }

  const inner = realPath === root.path ? [] : realPath.slice(root.path.length + 1).split(sep);
  if (inner.some((part) => part.startsWith('.'))) {
    return { ok: false, reason: 'Hidden files and folders are off limits.' };
  }
  const name = inner[inner.length - 1];
  if (name !== undefined && SENSITIVE_NAMES.some((pattern) => pattern.test(name))) {
    return { ok: false, reason: 'Files that usually hold keys or passwords are off limits.' };
  }
  if (access === 'write' && root.mode !== 'read-write') {
    return { ok: false, reason: 'That folder is shared for reading only.' };
  }
  return { ok: true, realPath, root, exists };
}

/**
 * Checks that a folder is acceptable to share at all. Used when the user picks
 * a workspace or grants a folder; returns the resolved path to store.
 */
export function checkShareable(
  picked: string,
  environment: PathEnvironment,
): { ok: true; realPath: string } | { ok: false; reason: string } {
  let realPath: string;
  try {
    realPath = realpathSync.native(picked);
    if (!statSync(realPath).isDirectory()) return { ok: false, reason: 'That is not a folder.' };
  } catch {
    return { ok: false, reason: 'That folder could not be opened.' };
  }

  const home = environment.home;
  const underHome = realPath !== home && isInside(realPath, home);
  const onExternalVolume = /^\/Volumes\/[^/]+\/.+/.test(realPath);
  if (!underHome && !onExternalVolume) {
    return {
      ok: false,
      reason: 'Choose a folder inside your home folder or on an external drive, not the whole of it.',
    };
  }
  const relative = underHome ? realPath.slice(home.length + 1).split(sep) : realPath.split(sep);
  if (relative.some((part) => part.startsWith('.'))) {
    return { ok: false, reason: 'Hidden folders cannot be shared.' };
  }
  for (const dir of environment.protectedDirs) {
    if (isInside(realPath, dir)) return { ok: false, reason: 'That folder is protected and cannot be shared.' };
    if (isInside(dir, realPath)) {
      return { ok: false, reason: 'That folder contains protected data. Choose a more specific folder.' };
    }
  }
  return { ok: true, realPath };
}

/** A shared folder that has since been moved or replaced by a link no longer counts. */
function stillWhereItWas(root: FolderRoot): boolean {
  try {
    return realpathSync.native(root.path) === root.path && statSync(root.path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolves every symbolic link in a path. For a path that does not exist yet,
 * resolves the deepest part that does and appends the rest, refusing if any of
 * the missing part turns out to be a dangling link (which a write would follow).
 */
function resolveReal(path: string): { ok: true; realPath: string; exists: boolean } | { ok: false; reason: string } {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return {
        ok: true,
        realPath: missing.length === 0 ? real : join(real, ...missing.reverse()),
        exists: missing.length === 0,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return { ok: false, reason: 'That path could not be resolved.' };
      }
      if (existsAsLink(current)) return { ok: false, reason: 'That path goes through a broken link.' };
      const parent = dirname(current);
      if (parent === current) return { ok: false, reason: 'That path could not be resolved.' };
      missing.push(basename(current));
      current = parent;
    }
  }
}

function existsAsLink(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
