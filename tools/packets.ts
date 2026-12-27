/* One-off, at the start of a project: cut the baseline tree into one research packet per branch
   (research/<branch>/packet.json: that branch's people and the sources they cite).
   usage: npx tsx tools/packets.ts [--workspace <dir>]
   Which people go into which packet is the family config's "packets": { "<branch id>": ["person id", …] }. */
import fs from 'node:fs';
import { insideOf } from './lib/inside.ts';
import { resolve } from './lib/workspace.ts';
import type { BasePerson, BaseSource } from './lib/types.ts';

const WS = resolve();
const root = WS.workspace, packets = WS.config.packets;
/* the first tree, as research/_baseline holds it */
const people = JSON.parse(fs.readFileSync(root + '/research/_baseline/people.json', 'utf8')) as BasePerson[];
const sources = JSON.parse(fs.readFileSync(root + '/research/_baseline/sources.json', 'utf8')) as BaseSource[];
const BY: Record<string, BasePerson> = {}; people.forEach(p => { BY[p.id] = p; });
const assigned = new Set<string>();
for (const [k, ids] of Object.entries(packets)) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(k)) throw new Error(`packets: not a branch id: ${k}`);
  const ppl = ids.map(id => { if (!BY[id]) throw new Error('missing ' + id); assigned.add(id); const p = { ...BY[id] }; delete p.x; delete p.y; delete p.photo; delete p.figure; delete p.small; return p; });
  /* (everyone in the first tree has a list of sources, and every number in it is a source: one that does not stops the run here) */
  const sids = [...new Set(ppl.flatMap(p => p.src as number[]))].sort((a, b) => a - b);
  const src = sids.map(i => { const s = sources[i] as NonNullable<BaseSource>; return { n: i, title: s[0], note: s[1], url: s[2] }; });
  const dir = insideOf(root, 'research', k); fs.mkdirSync(insideOf(dir, 'photos'), { recursive: true });
  const file = insideOf(root, 'research', k, 'packet.json');
  fs.writeFileSync(file, JSON.stringify({ branch: k, people: ppl, sources: src }, null, 1));
  console.log(k, ppl.length, 'people', src.length, 'sources', Math.round(fs.statSync(file).size / 1024) + 'KB');
}
console.log('unassigned:', people.filter(p => !assigned.has(p.id)).map(p => p.id).join(', '));
