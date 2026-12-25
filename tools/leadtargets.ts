/* Write research/<branch>/lead-targets.json: every unproven lead and every end-of-line on that branch. */
import fs from 'node:fs';
import path from 'node:path';
import { workspaceDir } from './lib/workspace.ts';
import type { Meta, PersonRecord } from './lib/types.ts';

const ROOT = workspaceDir();
/* the build's own output (tools/build.ts), read back as the shapes it was written in */
const L = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/data/people.json'), 'utf8')) as PersonRecord[]; const P: Record<string, PersonRecord> = Object.fromEntries(L.map(p => [p.id, p]));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/data/meta.json'), 'utf8')) as Meta;
const brief = (p: PersonRecord) => ({ id: p.id, name: p.name, years: p.years, born: p.born, died: p.died, status: p.status, rel: p.rel, evidence: p.evidence || '' });
const tally: Record<string, string> = {};
for (const b of meta.branches) {
  const mine = L.filter(p => p.group === b.id && !p.living);
  const leads = mine.filter(p => p.status === 'lead').map(p => ({ ...brief(p), claimedAs: L.filter(c => (c.leadParents || []).includes(p.id)).map(c => `possible parent of ${c.name} (${c.id})`).concat(p.spouses.map(s => `spouse of ${P[s.id].name}`)) }));
  const viaLead = mine.filter(p => p.possible && p.status !== 'lead').map(brief);
  const probable = mine.filter(p => p.gen != null && p.gen > 0 && p.status === 'probable').map(brief);
  const ends = mine.filter(p => (p.gen != null && p.gen > 0) && p.parents.length < 2).map(p => ({ ...brief(p), knownParents: p.parents.map(x => P[x].name), possibleParents: (p.leadParents || []).map(x => P[x].name), missing: p.parents.length === 0 ? 'both parents' : (P[p.parents[0]].sex === 'F' ? 'father' : 'mother') }));
  fs.writeFileSync(path.join(ROOT, 'research', b.id, 'lead-targets.json'), JSON.stringify({ branch: b.id, leads, ancestors_reached_only_through_a_lead: viaLead, probable_direct_ancestors: probable, ends_of_line: ends, open_questions: b.open }, null, 1));
  tally[b.id] = `${leads.length} leads · ${probable.length} probable · ${ends.length} ends`;
}
console.log(tally);
