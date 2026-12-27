// Links in what an upload script sends. The workspace is written by many hands, research agents among them, and a link
// there can name any file of the operator's computer: what an upload reads has to be a file of the workspace itself.
// Reads the folders only. Tested in scripts/lib/links.test.ts.
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { within } from '../../tools/lib/inside.ts';

/** Whether there is a plain file or folder there: not a link to one. */
export const isPlain = (path: string, what: 'file' | 'folder'): boolean => {
  const at = lstatSync(path, { throwIfNoEntry: false });
  return !!at && (what === 'file' ? at.isFile() : at.isDirectory());
};

/** A folder of the workspace by its real path (so that a workspace reached through a link still works), when it is in the workspace and there; null for one that leads out of it, and for none. */
export function folderIn(workspace: string, ...parts: string[]): string | null {
  const dir = within(workspace, ...parts);
  if (dir === null) return null;
  const real = realpathSync.native(workspace);
  const at = join(real, ...parts);
  return parts.every((_p, i) => isPlain(join(real, ...parts.slice(0, i + 1)), 'folder')) ? at : null;
}

/** Every link under a folder, by its path in it, sorted. None is followed. */
export function linksUnder(dir: string, under = ''): string[] {
  return readdirSync(join(dir, under), { withFileTypes: true }).flatMap((e) => {
    const path = under ? `${under}/${e.name}` : e.name;
    return e.isSymbolicLink() ? [path] : e.isDirectory() ? linksUnder(dir, path) : [];
  }).sort();
}

/** A key as a pattern of `aws s3 sync --exclude` that means that key alone. */
export const literally = (key: string): string => key.replace(/[[*?]/g, '[$&]');

/** What keeps the links of a folder out of an `aws s3 sync` of it, both ways: what the bucket has under such a name is not deleted either. They go last. */
export const withoutLinks = (links: readonly string[]): string[] => ['--no-follow-symlinks', ...links.flatMap((path) => ['--exclude', literally(path), '--exclude', `${literally(path)}/*`])];

/** For the operator: how many, and which. */
export const linkLines = (links: readonly string[]): string[] => (links.length ? [`${links.length === 1 ? '1 link is' : `${links.length} links are`} not followed or uploaded (a link can lead out of the workspace): put the file itself there`, ...links.map((l) => `  ! ${l}`)] : []);
