/* Second pass of tools/extract.ts: nested embedded images, page-level images and a one-line-per-person outline.
   usage: npx tsx tools/extract2.ts <tree.html> <out dir> */
import fs from 'node:fs';
import vm from 'node:vm';
import type { BasePerson } from './lib/types.ts';

/* what the page's own script defines: the people of the first tree, with whatever else that page kept on them */
type TreePerson = BasePerson & Record<string, unknown>;
interface TreePage { PEOPLE: TreePerson[] }

const html = fs.readFileSync(process.argv[2], 'utf8');
const out = process.argv[3];
const m = html.match(/<script>([\s\S]*?)<\/script>/)!;   /* a page without a script stops here */
let js = m[1];
const marker = 'PEOPLE.forEach(function(p){if(LOC[p.id])p.loc=LOC[p.id]});';
js = js.slice(0, js.indexOf(marker) + marker.length);
const ctx = {} as TreePage; vm.createContext(ctx); vm.runInContext(js, ctx, { timeout: 5000 });   /* filled in by running the page's data statements */
let n = 0;
function walk(o: Record<string, unknown>, pid: string, path: string): void {
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (typeof v === 'string' && v.startsWith('data:image')) {
      const mm = v.match(/^data:image\/([a-z+]+);base64,(.*)$/)!;   /* an image in another encoding stops the run */
      const ext = mm[1] === 'jpeg' ? 'jpg' : mm[1];
      const f = `${pid}__${path}${k}.${ext}`;
      fs.writeFileSync(`${out}/photos_orig/${f}`, Buffer.from(mm[2], 'base64'));
      o[k] = 'FILE:' + f; n++;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, pid, path + k + '_');
  }
}
ctx.PEOPLE.forEach(p => walk(p, p.id, ''));
fs.writeFileSync(`${out}/data/people.json`, JSON.stringify(ctx.PEOPLE, null, 1));
console.log('photos', n);
// page-level images
const re = /<img([^>]*?)src="data:image\/([a-z+]+);base64,([A-Za-z0-9+\/=]+)"([^>]*)>/g; let mm: RegExpExecArray | null, i = 0;
while ((mm = re.exec(html))) { const alt = (mm[1] + mm[4]).match(/alt="([^"]*)"/); const ext = mm[2] === 'jpeg' ? 'jpg' : mm[2];
  const f = `page_${i++}.${ext}`; fs.writeFileSync(`${out}/photos_orig/${f}`, Buffer.from(mm[3], 'base64')); console.log(f, alt && alt[1]); }
// outline
/* (everyone in the first tree has a list of sources: a person without one stops the run here) */
const lines = ctx.PEOPLE.map(p => [p.id, p.name, p.years, p.branch, p.conf, 'gen' + (p.gen ?? '-'), 'par:' + (p.parents || []).join(','), p.spouse ? 'sp:' + p.spouse : '', p.wall ? 'WALL' : '', p.ev || '', p.photo ? 'PHOTO' : '', p.figure ? 'FIG' : '', 'src:' + (p.src as number[]).join(',')].join(' | '));
fs.writeFileSync(`${out}/data/outline.txt`, lines.join('\n'));
