import { z } from 'zod';
import type { FileService } from '../files/file-service';
import { MAX_WRITE_BYTES } from '../files/file-service';
import { defineTool, ToolError, type AnyTool, type ToolAssessment } from '../gateway/tool';
import type { FolderPicker } from '../ports';
import { FolderRefused, type FolderStore } from '../stores/folders';
import { compact, field } from './shared';

const PathInput = z.string().min(1).max(1024);
const PATH_HELP =
  'A path relative to the workspace folder (for example "notes/ideas.md"), or an absolute path inside a folder the user has shared.';

/** How long a folder shared at the assistant's request stays shared. */
const REQUESTED_GRANT_DAYS = 7;

export interface FileToolDeps {
  files: FileService;
  folders: FolderStore;
  picker: FolderPicker;
  home: string;
  onFoldersChanged(): void;
}

export function createFileTools(deps: FileToolDeps): AnyTool[] {
  const { files, folders } = deps;
  const show = (path: string): string => (path.startsWith(deps.home + '/') ? `~${path.slice(deps.home.length)}` : path);

  /** Refuses up front, with the guard's reason, when a path is not reachable. */
  const guard = (path: string, access: 'read' | 'write'): ToolAssessment => {
    const checked = files.check(path, access);
    return checked.ok ? {} : { forbidden: checked.reason };
  };
  const label = (path: string, access: 'read' | 'write'): string => {
    const checked = files.check(path, access);
    return show(checked.ok ? checked.realPath : path);
  };

  return [
    defineTool({
      name: 'file_list',
      description:
        'List the files and folders in the workspace or in another folder the user has shared. Hidden files are never listed.',
      input: z.strictObject({
        path: PathInput.optional().describe(`${PATH_HELP} Defaults to the workspace folder.`),
        depth: z.number().int().min(1).max(3).optional().describe('How many levels deep to list. Defaults to 1.'),
      }),
      capability: 'files.read',
      effect: 'read',
      baseRisk: 0,
      returnsUntrusted: false,
      assess: (input) => (input.path === undefined ? {} : guard(input.path, 'read')),
      describe: (input) => ({
        title: `List files in ${input.path === undefined ? 'the workspace' : label(input.path, 'read')}`,
        fields: [],
      }),
      execute: (input) => files.list(input.path, input.depth ?? 1),
    }),

    defineTool({
      name: 'file_read',
      description:
        'Read a text file from the workspace or a shared folder. Long files are cut off; binary files cannot be read.',
      input: z.strictObject({ path: PathInput.describe(PATH_HELP) }),
      capability: 'files.read',
      effect: 'read',
      baseRisk: 0,
      // File contents may have been written by anyone, so they are treated as outside content.
      returnsUntrusted: true,
      assess: (input) => guard(input.path, 'read'),
      describe: (input) => ({ title: `Read file ${label(input.path, 'read')}`, fields: [] }),
      execute: (input) => files.read(input.path),
    }),

    defineTool({
      name: 'file_write',
      description:
        'Create a text document, or replace an existing one when overwrite is true. Only document types such as .md, .txt, .csv and .json can be written.',
      input: z.strictObject({
        path: PathInput.describe(PATH_HELP),
        content: z.string().max(MAX_WRITE_BYTES),
        overwrite: z.boolean().optional().describe('Replace the file if it already exists. Defaults to false.'),
      }),
      capability: 'files.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      assess: (input) => {
        const checked = files.check(input.path, 'write');
        if (!checked.ok) return { forbidden: checked.reason };
        const folder = show(checked.root.path);
        if (checked.exists && input.overwrite === true) {
          return {
            risk: 2,
            reasons: ['Replaces an existing file.'],
            alwaysAllow: {
              scopeKey: `overwrite:${checked.root.id}`,
              label: `Replace existing files in ${folder}`,
            },
          };
        }
        if (checked.root.kind === 'grant') {
          return {
            risk: 2,
            reasons: ['Writes outside the workspace folder.'],
            alwaysAllow: { scopeKey: `create:${checked.root.id}`, label: `Create new files in ${folder}` },
          };
        }
        return {};
      },
      describe: (input) => {
        const checked = files.check(input.path, 'write');
        const replacing = checked.ok && checked.exists && input.overwrite === true;
        return {
          title: `${replacing ? 'Replace' : 'Create'} file ${label(input.path, 'write')}`,
          fields: compact([
            field('Size', `${Buffer.byteLength(input.content, 'utf8')} bytes`),
            field('Starts with', preview(input.content)),
          ]),
        };
      },
      execute: (input) => files.write(input.path, input.content, input.overwrite ?? false),
    }),

    defineTool({
      name: 'file_move',
      description: 'Move or rename a file within the folders the user has shared. Never replaces an existing file.',
      input: z.strictObject({ from: PathInput.describe(PATH_HELP), to: PathInput.describe(PATH_HELP) }),
      capability: 'files.write',
      effect: 'write',
      baseRisk: 2,
      returnsUntrusted: false,
      assess: (input) => {
        const source = files.check(input.from, 'write');
        if (!source.ok) return { forbidden: source.reason };
        const target = files.check(input.to, 'write');
        if (!target.ok) return { forbidden: target.reason };
        if (source.root.id !== target.root.id) return { reasons: ['Moves a file from one shared folder to another.'] };
        return {
          reasons: ['Moves or renames an existing file.'],
          alwaysAllow: {
            scopeKey: `move:${source.root.id}`,
            label: `Move and rename files within ${show(source.root.path)}`,
          },
        };
      },
      describe: (input) => ({
        title: `Move file ${label(input.from, 'write')}`,
        fields: [{ label: 'To', value: label(input.to, 'write') }],
      }),
      execute: (input) => files.move(input.from, input.to),
    }),

    defineTool({
      name: 'file_delete',
      description: 'Move a file to the Trash, where the user can restore it.',
      input: z.strictObject({ path: PathInput.describe(PATH_HELP) }),
      capability: 'files.delete',
      effect: 'destructive',
      baseRisk: 3,
      returnsUntrusted: false,
      assess: (input) => guard(input.path, 'write'),
      describe: (input) => ({ title: `Move to Trash: ${label(input.path, 'write')}`, fields: [] }),
      execute: (input) => files.remove(input.path),
    }),

    defineTool({
      name: 'request_folder_access',
      description:
        'Ask the user to share a folder outside the workspace. The user decides whether to share and picks the folder themselves; you cannot choose it for them. Use this only when the user asked for something that needs files elsewhere.',
      input: z.strictObject({
        reason: z.string().trim().min(1).max(300).describe('Why the folder is needed, in one sentence.'),
        suggestedPath: z.string().max(1024).optional().describe('The folder you think is needed, if you know it.'),
        mode: z.enum(['read', 'read-write']).describe('Ask for read unless files must be changed.'),
      }),
      capability: 'files.read',
      effect: 'write',
      baseRisk: 2,
      returnsUntrusted: false,
      describe: (input) => ({
        title: 'Share another folder with the assistant',
        fields: compact([
          field('Access', input.mode === 'read' ? 'Read only' : 'Read and change'),
          field('For', `${REQUESTED_GRANT_DAYS} days`),
          field("The assistant's stated reason", input.reason),
          field('Folder it suggests', input.suggestedPath),
        ]),
      }),
      execute: async (input) => {
        // Approving the card only opens the system folder picker. The folder
        // that ends up shared is whichever one the user selects there.
        const picked = await deps.picker.pick({
          title: 'Choose the folder to share with the assistant',
          startIn: input.suggestedPath?.startsWith('/') ? input.suggestedPath : null,
        });
        if (picked === null) throw new ToolError('The user did not choose a folder.');
        try {
          const grant = folders.grant(picked, input.mode, REQUESTED_GRANT_DAYS);
          deps.onFoldersChanged();
          return { shared: grant.path, mode: grant.mode, expiresAt: grant.expiresAt };
        } catch (error) {
          if (error instanceof FolderRefused) throw new ToolError(error.message);
          throw error;
        }
      },
    }),
  ];
}

function preview(content: string): string {
  const firstLines = content.split('\n').slice(0, 6).join('\n');
  return firstLines.length <= 300 ? firstLines : `${firstLines.slice(0, 300)}…`;
}
