/* Assemble the static site of a workspace: copy the built browser app from web/ into <workspace>/site in static mode.
   usage: npx tsx tools/assemble-site.ts [--workspace <dir>]
   The app's source is web/src; what a browser loads is the bundle web/build.ts makes of it in web/dist. That
   bundle is built here first when web/dist/main.js is missing, older than a file in web/src, or a development build.
   site/index.html, site/css, site/img, site/dist, site/js/config.js (and site/geo when web/geo exists) are build
   output; site/data and site/p are left alone. Run after tools/build.ts (tools/rebuild.ts does this). */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import { STATIC_CSP } from './lib/static-csp.ts';
import { REPO, workspaceDir } from './lib/workspace.ts';
import type { Meta } from './lib/types.ts';

const ROOT = workspaceDir();
const WEB = path.join(REPO, 'web');
const SITE = path.join(ROOT, 'site');

function fail(msg: string): never { console.error('assemble-site: ' + msg); process.exit(1); }
function esc(s: unknown): string { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
/* every file under a folder, as paths relative to it */
function files(dir: string, under = ''): string[] {
  return fs.readdirSync(path.join(dir, under), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(dir, path.join(under, e.name)) : [path.join(under, e.name)]));
}

if (!fs.existsSync(path.join(WEB, 'index.html'))) fail('web/index.html not found');
const metaFile = path.join(SITE, 'data', 'meta.json');
if (!fs.existsSync(metaFile)) fail('site/data/meta.json not found; run tools/build.ts first');
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Partial<Meta>;   /* the build's own output */
const title = meta.title || 'Family history';

/* the bundle: built when it is not there, or when a source file is newer than it (nothing of the site is touched if that fails) */
const bundle = path.join(WEB, 'dist', 'main.js'), source = path.join(WEB, 'src');
const built = fs.existsSync(bundle) ? fs.statSync(bundle).mtimeMs : null;
const newest = fs.existsSync(source) ? Math.max(0, ...files(source).map(f => fs.statSync(path.join(source, f)).mtimeMs)) : 0;
/* a development build (npm run dev) says so beside itself: it is not what a site is made of */
const version = path.join(WEB, 'dist', 'version.json'), dev = fs.existsSync(version) && /"dev"/.test(fs.readFileSync(version, 'utf8'));
if (built === null || newest > built || dev) {
  const script = path.join(WEB, 'build.ts');
  if (!fs.existsSync(script)) fail(`web/dist/main.js is ${built === null ? 'not there' : 'older than web/src'}, and web/build.ts, which builds it, was not found`);
  /* its errors are shown as they come; the list of files it wrote is not */
  const r = spawnSync(...toolCommand(script), { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.error) fail('web/build.ts could not be started: ' + r.error.message);
  if (r.status !== 0) fail('web/build.ts failed: the browser app was not built, and site/ was left as it was');
  if (!fs.existsSync(bundle)) fail('web/build.ts ran but did not write web/dist/main.js');
}

/* js is not copied from web/: the app is the bundle in dist, and site/js holds only the config.js written below.
   Source maps, when the bundle was built with them, stay behind. */
const dirs = ['css', 'js', 'img', 'geo', 'dist'];
for (const d of dirs) {
  fs.rmSync(path.join(SITE, d), { recursive: true, force: true });
  if (d !== 'js' && fs.existsSync(path.join(WEB, d))) fs.cpSync(path.join(WEB, d), path.join(SITE, d), { recursive: true, filter: f => !f.endsWith('.map') });
}
/* geo: whether the map geometry was copied, so the Places view only asks for files that exist */
const hasGeo = fs.existsSync(path.join(SITE, 'geo', 'countries-110m.json'));
fs.mkdirSync(path.join(SITE, 'js'), { recursive: true });
fs.writeFileSync(path.join(SITE, 'js', 'config.js'), 'window.FH = {mode:"static",geo:' + hasGeo + '};\n');

let html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
if (!/<title>[^<]*<\/title>\s*<meta name="claude:search"/.test(html)) fail('web/index.html must have <meta name="claude:search"> right after <title>');
html = html.replace(/<title>[^<]*<\/title>/, '<title>' + esc(title) + '</title>');
/* "A family history site." → "A family history site for the X and Y families." when the title has that shape */
const m = /^(.+?)\s+family history$/i.exec(title);
if (m) html = html.replace('content="A family history site.', 'content="A family history site for the ' + esc(m[1]) + ' families.');
/* first in the head, before anything it is to govern: no script of the page's own text runs, whatever the data holds */
if (!html.includes('<meta charset="utf-8">\n')) fail('web/index.html must begin its head with <meta charset="utf-8">');
html = html.replace('<meta charset="utf-8">\n', () => '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + esc(STATIC_CSP) + '">\n');
fs.writeFileSync(path.join(SITE, 'index.html'), html);

/* artifact rules that must keep holding in static mode */
const problems: string[] = [];
for (const d of ['js', 'dist']) {
  if (!fs.existsSync(path.join(SITE, d))) continue;
  for (const f of files(path.join(SITE, d)).filter(x => x.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(SITE, d, f), 'utf8'), name = path.join(d, f);
    if (/(^|[^.\w])(alert|confirm|prompt)\s*\(/.test(src)) problems.push(name + ': uses alert/confirm/prompt');
    if (/\bdownload\s*=/.test(src)) problems.push(name + ': uses a download attribute');
    if (/location\.hash\s*=\s*['"]#?[^'"]*[\/?=]/.test(src)) problems.push(name + ': sets a hash that is not a plain #name');
  }
}
if (/<script[^>]+src="https?:/.test(html)) problems.push('index.html: loads a script from another site');
if (problems.length) fail('artifact rules broken:\n  ' + problems.join('\n  '));

console.log('assemble-site: copied web/ into site/ (static mode), title "' + title + '"');
