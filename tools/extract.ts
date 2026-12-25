/* One-off importer for a tree kept as a single self-contained HTML page whose script defines PEOPLE, SOURCES, BRANCH and LOC:
   writes <out>/data/{people,sources,branch}.json and the embedded photographs to <out>/photos_orig/.
   usage: npx tsx tools/extract.ts <tree.html> <out dir>   (a tree in another form needs its own importer: the target shape is
   research/_baseline/{people,sources}.json, described in the README and shown by sample/) */
import fs from 'node:fs';
import vm from 'node:vm';

/* what the page's own script defines: each person is an object of whatever fields that tree had */
interface TreePage { PEOPLE: Record<string, unknown>[]; SOURCES: unknown[]; BRANCH: unknown }

const html = fs.readFileSync(process.argv[2], 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/)!;   /* a page without a script stops here */
let js = m[1];
const marker = 'PEOPLE.forEach(function(p){if(LOC[p.id])p.loc=LOC[p.id]});';
const i = js.indexOf(marker);
if (i < 0) throw new Error('marker missing');
js = js.slice(0, i + marker.length);
// stop before any function defs that touch DOM: only keep var/Object.assign data statements
const ctx = {} as TreePage; vm.createContext(ctx);   /* filled in by running the page's data statements */
vm.runInContext(js, ctx, { timeout: 5000 });
const out = process.argv[3];
let n = 0;
for (const p of ctx.PEOPLE) {
  for (const k of Object.keys(p)) {
    const v = p[k];
    if (typeof v === 'string' && v.startsWith('data:image')) {
      const mm = v.match(/^data:image\/([a-z+]+);base64,(.*)$/)!;   /* an image in another encoding stops the run */
      const ext = mm[1] === 'jpeg' ? 'jpg' : mm[1];
      const f = `${p.id}__${k}.${ext}`;
      fs.writeFileSync(`${out}/photos_orig/${f}`, Buffer.from(mm[2], 'base64'));
      p[k] = 'FILE:' + f; n++;
    }
  }
}
fs.writeFileSync(`${out}/data/people.json`, JSON.stringify(ctx.PEOPLE, null, 1));
fs.writeFileSync(`${out}/data/sources.json`, JSON.stringify(ctx.SOURCES, null, 1));
fs.writeFileSync(`${out}/data/branch.json`, JSON.stringify(ctx.BRANCH, null, 1));
console.log('people', ctx.PEOPLE.length, 'sources', ctx.SOURCES.length, 'photos', n);
const keys: Record<string, number> = {}; ctx.PEOPLE.forEach(p => Object.keys(p).forEach(k => { keys[k] = (keys[k] || 0) + 1; })); console.log(keys);
const conf: Record<string, number> = {}; ctx.PEOPLE.forEach(p => { const c = String(p.conf); conf[c] = (conf[c] || 0) + 1; }); console.log(conf);
