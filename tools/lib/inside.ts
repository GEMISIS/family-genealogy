/* A path taken from data (a research file, the family config, an earlier build) may name only what is in the
   workspace: these files are written by many hands, research agents among them, and what a tool reads with
   one of their paths can end up published. */
import fs from 'node:fs';
import path from 'node:path';

/** Where a path leads with every link followed; a part that is not there yet is kept as written. Null: a link to nothing. */
function real(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    // some part of it is not there
  }
  if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) return null;   // writing to it would make its target
  const parent = path.dirname(p);
  if (parent === p) return p;
  const base = real(parent);
  return base === null ? null : path.join(base, path.basename(p));
}

/** `parts` resolved against `root`, when what that names is under `root`; null for `../`, an absolute path
    elsewhere or a link that leads out. */
export function within(root: string, ...parts: string[]): string | null {
  const full = path.resolve(root, ...parts);
  const base = real(path.resolve(root)), target = real(full);
  if (base === null || target === null) return null;
  const rest = path.relative(base, target);
  return rest && rest !== '..' && !rest.startsWith('..' + path.sep) && !path.isAbsolute(rest) ? full : null;
}

/** `within`, stopping the tool when the answer is no. */
export function insideOf(root: string, ...parts: string[]): string {
  const p = within(root, ...parts);
  if (p === null) throw new Error(`not in the workspace: ${parts.join('/')}`);
  return p;
}
