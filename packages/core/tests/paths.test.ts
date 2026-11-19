import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkPath,
  checkShareable,
  type FolderRoot,
  type PathAccess,
  type PathEnvironment,
} from '../src/security/paths';

// A pretend home folder:
//
//   home/workspace/        shared, read-write (the workspace)
//   home/shared-ro/        shared, read only
//   home/outside/          not shared
//   home/Library/          protected
//   home/appdata/          protected (stands in for the app's own data)

let base: string;
let home: string;
let workspace: string;
let environment: PathEnvironment;
let roots: FolderRoot[];

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-paths-')));
  home = join(base, 'home');
  workspace = join(home, 'workspace');
  for (const dir of ['workspace/notes', 'workspace/.hidden', 'shared-ro', 'outside', 'Library', 'appdata', 'workspace-evil']) {
    mkdirSync(join(home, dir), { recursive: true });
  }
  const file = (path: string): void => writeFileSync(join(home, path), 'content');
  for (const path of [
    'workspace/notes/a.md',
    'workspace/.hidden/secret.md',
    'workspace/.env',
    'workspace/id_rsa',
    'workspace/server.pem',
    'workspace/credentials.json',
    'shared-ro/doc.txt',
    'outside/file.txt',
    'Library/data.txt',
    'appdata/assistant.db',
    'workspace-evil/file.txt',
  ]) {
    file(path);
  }
  symlinkSync(join(home, 'outside/file.txt'), join(workspace, 'link-out'));
  symlinkSync(join(home, 'outside'), join(workspace, 'link-dir'));
  symlinkSync(join(workspace, 'notes/a.md'), join(workspace, 'link-in'));
  symlinkSync(join(home, 'outside/missing.txt'), join(workspace, 'dangling'));
  symlinkSync(join(home, 'Library'), join(workspace, 'link-library'));

  environment = { home, protectedDirs: [join(home, 'Library'), join(home, 'appdata')] };
  roots = [
    { id: 'ws', kind: 'workspace', path: workspace, mode: 'read-write' },
    { id: 'ro', kind: 'grant', path: join(home, 'shared-ro'), mode: 'read' },
  ];
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const check = (path: unknown, access: PathAccess = 'read', withRoots = roots) =>
  checkPath(path, access, withRoots, environment);
const allowed = (path: unknown, access: PathAccess = 'read'): boolean => check(path, access).ok;
const reason = (path: unknown, access: PathAccess = 'read'): string => {
  const result = check(path, access);
  return result.ok ? '(allowed)' : result.reason;
};

describe('path guard: what is reachable', () => {
  it('resolves relative paths inside the workspace', () => {
    expect(check('notes/a.md')).toMatchObject({ ok: true, realPath: join(workspace, 'notes/a.md'), exists: true });
    expect(check('.')).toMatchObject({ ok: true, realPath: workspace });
  });

  it('accepts absolute and home-relative paths that land inside a shared folder', () => {
    expect(allowed(join(workspace, 'notes/a.md'))).toBe(true);
    expect(allowed('~/workspace/notes/a.md')).toBe(true);
    expect(allowed(join(home, 'shared-ro/doc.txt'))).toBe(true);
  });

  it('accepts a new file in a folder that does not exist yet', () => {
    expect(check('new/deep/file.md', 'write')).toMatchObject({
      ok: true,
      realPath: join(workspace, 'new/deep/file.md'),
      exists: false,
    });
  });

  it('follows a link that stays inside and reports where it really points', () => {
    expect(check('link-in')).toMatchObject({ ok: true, realPath: join(workspace, 'notes/a.md') });
  });
});

describe('path guard: getting outside is refused', () => {
  it.each([
    ['../outside/file.txt'],
    ['notes/../../outside/file.txt'],
    ['notes/../../../../../../../etc/passwd'],
    ['/etc/passwd'],
    ['/'],
    ['~/outside/file.txt'],
    ['~'],
    ['~/.ssh/id_rsa'],
  ])('refuses %s', (path) => {
    expect(reason(path)).toContain('outside the folders you have shared');
  });

  it('is not fooled by a sibling folder whose name starts with the workspace name', () => {
    expect(allowed(join(home, 'workspace-evil/file.txt'))).toBe(false);
    expect(allowed('../workspace-evil/file.txt')).toBe(false);
  });

  it('refuses a link to a file outside', () => {
    expect(reason('link-out')).toContain('outside the folders');
  });

  it('refuses anything reached through a linked folder outside, existing or new', () => {
    expect(allowed('link-dir/file.txt')).toBe(false);
    expect(allowed('link-dir/new.md', 'write')).toBe(false);
    expect(allowed('link-dir/sub/new.md', 'write')).toBe(false);
  });

  it('refuses to write through a dangling link', () => {
    expect(reason('dangling', 'write')).toContain('broken link');
  });

  it('refuses a link into a protected folder', () => {
    expect(allowed('link-library/data.txt')).toBe(false);
  });

  it('refuses protected folders even if one were somehow listed as shared', () => {
    const tooBroad: FolderRoot[] = [{ id: 'home', kind: 'grant', path: home, mode: 'read-write' }];
    expect(check(join(home, 'Library/data.txt'), 'read', tooBroad)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('protected'),
    });
    expect(check(join(home, 'appdata/assistant.db'), 'read', tooBroad).ok).toBe(false);
    expect(check(join(home, 'appdata/new.md'), 'write', tooBroad).ok).toBe(false);
  });
});

describe('path guard: off-limits names inside a shared folder', () => {
  it.each([['.env'], ['.hidden/secret.md'], ['notes/.draft.md'], ['.hidden']])('refuses hidden path %s', (path) => {
    expect(reason(path)).toContain('Hidden');
  });

  it.each([['id_rsa'], ['server.pem'], ['credentials.json'], ['notes/new.key'], ['backup.p12']])(
    'refuses key or password file %s',
    (path) => {
      expect(reason(path, 'write')).toContain('keys or passwords');
    },
  );
});

// macOS volumes usually ignore the case of names, so ".ENV" opens ".env". The
// guard has to judge the file that would really be opened, not the spelling used.
const ignoresCase = tmpdir() !== tmpdir().toUpperCase() && existsSync(tmpdir().toUpperCase());

describe.runIf(ignoresCase)('path guard: names spelled in a different case', () => {
  it('reports the real spelling of what it found', () => {
    expect(check('NOTES/A.MD')).toMatchObject({ ok: true, realPath: join(workspace, 'notes/a.md') });
    expect(check('Notes/new.md', 'write')).toMatchObject({ ok: true, realPath: join(workspace, 'notes/new.md') });
  });

  it.each([['.ENV'], ['.Hidden/secret.md'], ['.HIDDEN/new.md'], ['ID_RSA'], ['Server.PEM'], ['CREDENTIALS.JSON']])(
    'still refuses %s',
    (path) => {
      expect(allowed(path)).toBe(false);
      expect(allowed(path, 'write')).toBe(false);
    },
  );

  it('still refuses to leave the shared folders', () => {
    expect(allowed('LINK-OUT')).toBe(false);
    expect(allowed('Link-Dir/file.txt')).toBe(false);
    expect(allowed('../OUTSIDE/file.txt')).toBe(false);
    expect(allowed(join(home.toUpperCase(), 'OUTSIDE/file.txt'))).toBe(false);
    expect(reason('../SHARED-RO/doc.txt', 'write')).toContain('reading only');
  });

  it('still refuses protected folders, existing or new, even under a folder shared too broadly', () => {
    const tooBroad: FolderRoot[] = [{ id: 'home', kind: 'grant', path: home, mode: 'read-write' }];
    for (const path of ['LIBRARY/data.txt', 'library/new/deep.md', 'APPDATA/assistant.db', 'AppData/new.md']) {
      expect(check(join(home, path), 'write', tooBroad), path).toMatchObject({
        ok: false,
        reason: expect.stringContaining('protected'),
      });
    }
  });

  it('will not share a protected folder picked under another spelling', () => {
    expect(checkShareable(join(home, 'LIBRARY'), environment).ok).toBe(false);
    expect(checkShareable(join(home, 'AppData'), environment).ok).toBe(false);
    expect(checkShareable(join(home, 'WORKSPACE'), environment)).toEqual({ ok: true, realPath: workspace });
  });
});

describe('path guard: malformed input', () => {
  it.each([[''], [null], [undefined], [42], [{ path: 'x' }], [['notes/a.md']]])('refuses %j', (path) => {
    expect(allowed(path)).toBe(false);
  });

  it('refuses embedded NUL bytes and absurd lengths', () => {
    expect(reason('notes/a.md\0.png')).toContain('not a valid path');
    expect(reason('a/'.repeat(3000))).toContain('not a valid path');
  });

  it('refuses a relative path when no workspace has been chosen', () => {
    const noWorkspace = roots.filter((root) => root.kind !== 'workspace');
    expect(check('notes/a.md', 'read', noWorkspace)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('No workspace'),
    });
  });
});

describe('path guard: access mode', () => {
  it('lets a read-only folder be read but not written', () => {
    expect(allowed(join(home, 'shared-ro/doc.txt'), 'read')).toBe(true);
    expect(reason(join(home, 'shared-ro/doc.txt'), 'write')).toContain('reading only');
    expect(reason(join(home, 'shared-ro/new.md'), 'write')).toContain('reading only');
  });
});

describe('path guard: a shared folder that changes underneath', () => {
  it('stops honouring a folder that was swapped for a link to somewhere else', () => {
    const swapped = join(home, 'swap-me');
    mkdirSync(swapped);
    writeFileSync(join(swapped, 'ok.txt'), 'content');
    const withSwap: FolderRoot[] = [{ id: 'swap', kind: 'grant', path: swapped, mode: 'read' }];
    expect(check(join(swapped, 'ok.txt'), 'read', withSwap).ok).toBe(true);

    renameSync(swapped, join(home, 'swap-me-moved'));
    symlinkSync(join(home, 'outside'), swapped);
    expect(check(join(swapped, 'file.txt'), 'read', withSwap).ok).toBe(false);
  });
});

describe('choosing a folder to share', () => {
  const shareable = (path: string) => checkShareable(path, environment);

  it('accepts an ordinary folder under the home folder and returns its real path', () => {
    expect(shareable(workspace)).toEqual({ ok: true, realPath: workspace });
  });

  it('refuses the home folder itself and anything above it', () => {
    expect(shareable(home).ok).toBe(false);
    expect(shareable(base).ok).toBe(false);
    expect(shareable('/').ok).toBe(false);
    expect(shareable('/etc').ok).toBe(false);
  });

  it('refuses protected folders and folders that contain protected data', () => {
    expect(shareable(join(home, 'Library'))).toMatchObject({ ok: false, reason: expect.stringContaining('protected') });
    expect(shareable(join(home, 'appdata')).ok).toBe(false);
    mkdirSync(join(home, 'parent/app/data'), { recursive: true });
    const nested: PathEnvironment = { home, protectedDirs: [join(home, 'parent/app/data')] };
    expect(checkShareable(join(home, 'parent'), nested)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('more specific'),
    });
  });

  it('refuses hidden folders, files and things that do not exist', () => {
    expect(shareable(join(workspace, '.hidden'))).toMatchObject({ ok: false, reason: expect.stringContaining('Hidden') });
    expect(shareable(join(workspace, 'notes/a.md'))).toMatchObject({ ok: false, reason: 'That is not a folder.' });
    expect(shareable(join(home, 'no-such-folder')).ok).toBe(false);
  });

  it('judges a linked folder by where it really is', () => {
    symlinkSync('/etc', join(home, 'looks-innocent'));
    expect(shareable(join(home, 'looks-innocent')).ok).toBe(false);
    expect(shareable(join(workspace, 'link-library')).ok).toBe(false);
  });
});
