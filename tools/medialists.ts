/* Write stories/_media-<branch>.list: the images each chapter writer may use. Run after build.ts + photos.ts.

   usage: npx tsx tools/medialists.ts [--workspace <dir>] */
import path from 'node:path';
import { byCodePoint, readJson, writeJson } from './lib/json-out.ts';
import { insideOf } from './lib/inside.ts';
import type { ManifestEntry } from './lib/photo-types.ts';
import { resolve } from './lib/workspace.ts';

/** What a chapter writer is told about an image. */
type Listed = Pick<ManifestEntry, 'id' | 'kind' | 'caption' | 'people' | 'year' | 'credit'>;
const LISTED = ['id', 'kind', 'caption', 'people', 'year', 'credit'] as const;

const ws = resolve();
const manifest = readJson<ManifestEntry[]>(path.join(ws.workspace, 'photos/manifest.json'));
// a media id begins with the first word of its branch id (tools/photos.ts): "rowan--…" belongs to the branch "rowan-thorne"
const prefix = new Map(ws.config.branches.map((b) => [b.id.split('-')[0]!, b.id]));
const people = new Map(readJson<{ id: string; group?: string | null }[]>(path.join(ws.site, 'data/people.json')).map((p) => [p.id, p]));
const by = new Map<string, Listed[]>();
for (const x of manifest) {
  if (x.hidden) continue;
  // its own branch, and the branch of everyone in it
  const branches = new Set<string | null | undefined>([prefix.get(x.id.split('--')[0]!)]);
  for (const id of x.people) if (people.has(id)) branches.add(people.get(id)!.group);
  const item = Object.fromEntries(LISTED.filter((k) => k in x).map((k) => [k, x[k]])) as Listed;
  for (const b of branches) {
    if (b === null || b === undefined) continue;
    if (!by.has(b)) by.set(b, []);
    by.get(b)!.push(item);
  }
}
// (a person's group can be set by a research file, and here it becomes part of a file's name)
for (const b of by.keys()) if (!/^[a-z0-9_][a-z0-9_-]*$/i.test(b)) { console.log('not a branch id, no list for', JSON.stringify(b)); by.delete(b); }
for (const [b, list] of by) writeJson(insideOf(ws.workspace, 'stories', `_media-${b}.list`), list, { indent: 1 });
const quote = (s: string): string => (s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
console.log('{' + [...by.keys()].sort(byCodePoint).map((b) => `${quote(b)}: ${by.get(b)!.length}`).join(', ') + '}');
