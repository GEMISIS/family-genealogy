/**
 * `npm run dev`: the whole site on http://localhost:8787 without AWS.
 *
 *  - `/api/*`, `/mcp`, `/oauth/*`, `/.well-known/*` → the same router the Lambda runs, on the
 *    in-process implementations (accounts, invites, suggestions and tokens vanish on restart);
 *  - the database is PostgreSQL in this process (PGlite), migrated with db/schema and seeded by
 *    importing the workspace's built data (`<workspace>/site/data/*.json` plus
 *    `<workspace>/api-data/copies.json`): the same schema, import and queries as on Aurora DSQL;
 *  - images come from `<workspace>/site/p/` (the media redirect points at `/local-media/<name>`);
 *  - saved copies of sources are served from `<workspace>/archive/sources/` (the copy redirect
 *    points at `/local-archive/sources/<file>`), with the same type and disposition the presigned
 *    S3 link carries in production, so a stored web page downloads here too and never renders;
 *  - attachments are "uploaded" to a folder under the system temp directory: the presigned PUT of
 *    production becomes `PUT /local-upload/uploads/quarantine/<id>.<ext>`, which checks the type and
 *    the exact size the way the signed S3 link does, and downloads come back as attachments;
 *  - a picture or a scan an assistant names by its web address is not fetched: `https://files.example.org/<file>`
 *    answers with that file of the workspace's pictures, any other address with "not found". FH_DEV_WEB=1
 *    fetches from the real internet, as in production (aws/web-fetch.ts, which needs nothing of AWS);
 *  - everything else is served from `web/` if it exists, otherwise a one-line placeholder. As the CloudFront
 *    function does, a path with no file extension outside the reserved folders (the app's clean addresses,
 *    /people/abel-rowan-1915) gets the app shell, with its own files by absolute address as the deployment
 *    writes them (infra/lib/site.ts absoluteAssets), so a page at any depth loads.
 *
 * `--empty` (`npm run dev:empty`) starts it as a new deployment is after its first migration: the schema and the
 * general history, no people, no pictures, no sources. No workspace is looked for. The one account is what "Create
 * user" in the Cognito console makes: in the user pool only, in the `admins` group, with a temporary password, no
 * second step and no row in the database, so signing in walks the whole of the first administrator's way in.
 *
 * Sign-in has its second factor here too: codes that would be emailed are printed on the console,
 * and authenticator codes are checked for real (memory/auth.ts).
 *
 * It listens on 127.0.0.1 only: this serves private family data. Cookies are set without
 * `Secure` here (and only here) so they work over plain http.
 */
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COPY_PATH_RE, copyDelivery } from './core/copies';
import { createInvite } from './core/invites';
import { insertAccount } from './core/profile';
import { importWorkspace, readWorkspace } from './db/importer';
import { migrate } from './db/migrate';
import { PgliteDb } from './db/pglite';
import { readConflictSeed, readHistorySeed, seedConflicts, seedHistory } from './db/seed';
import { localImageProcessor } from './core/images';
import { SHARE_CARD_PATH } from './core/share-tags';
import { MAX_UPLOAD_BYTES, UPLOAD_TYPES } from './core/uploads';
import { MEDIA_NAME_RE } from './core/snapshot';
import { HttpError, error, fromNodeRequest, sendNodeResponse } from './http';
import { MemoryAuthProvider } from './memory/auth';
import { FileArchiveStore, FileBlobStore } from './memory/blobs';
import { MemoryKV } from './memory/kv';
import { ConsoleMailer } from './memory/mail';
import { MemoryWebFetcher } from './memory/web';
import { createWebFetcher } from './aws/web-fetch';
import { createApp } from './router';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
// The workspace whose built data is served (tools/lib/workspace.ts has the same rule): FH_WORKSPACE, else a
// private family-history/ folder when there is one, else the invented family in sample/, which is built on
// first use. FH_DATA_DIR: another folder of built data (a private copy, while the real one is being rebuilt).
const privateWorkspace = join(repoRoot, 'family-history');
const empty = process.argv.includes('--empty');
// a relative path is meant from where `npm run dev` was typed (npm runs this script inside services/api)
const fromShell = (p: string): string => resolve(process.env.INIT_CWD ?? repoRoot, p);
const workspace = empty ? join(tmpdir(), 'fh-local-empty') : process.env.FH_WORKSPACE ? fromShell(process.env.FH_WORKSPACE) : existsSync(join(privateWorkspace, 'research')) ? privateWorkspace : join(repoRoot, 'sample');
const dataDir = process.env.FH_DATA_DIR && !empty ? fromShell(process.env.FH_DATA_DIR) : join(workspace, 'site/data');
const mediaDir = join(workspace, 'site/p');
const copiesFile = join(workspace, 'api-data/copies.json');
const archiveDir = join(workspace, 'archive');
const researchDir = join(workspace, 'research');
const webDir = join(repoRoot, 'web');
// what the workspace's own build calls the site (its meta.json), so the header reads the same before and after sign-in
const builtMeta = ((): { title?: unknown; shortName?: unknown } => {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'meta.json'), 'utf8')) as { title?: unknown; shortName?: unknown };
  } catch {
    return {};
  }
})();
const siteTitle = typeof builtMeta.title === 'string' && builtMeta.title ? builtMeta.title : 'Family history';
const shortName = typeof builtMeta.shortName === 'string' && builtMeta.shortName ? builtMeta.shortName : undefined;
const port = Number(process.env.PORT) || 8787;
const host = '127.0.0.1';
const ADMIN_EMAIL = 'admin@example.test';
const LOCAL_MEDIA = '/local-media/';
const LOCAL_ARCHIVE = '/local-archive/';
const LOCAL_UPLOAD = '/local-upload/';
const uploadDir = process.env.FH_UPLOAD_DIR || join(tmpdir(), `fh-local-uploads-${port}`);
// scans an administrator attaches to a source while trying things out: beside the uploads, never in the workspace
const scanDir = join(uploadDir, 'archive');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

// The same policy CloudFront applies in production (infra/lib/site.ts), so anything the policy would
// block shows up in the browser console here first. Left out on purpose: HSTS and
// upgrade-insecure-requests (this is plain http), and the data bucket's hosts in img-src (images
// come from /local-media/ here, not from presigned S3 URLs). Keep the two lists in step.
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'x-robots-tag': 'noindex, nofollow',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'content-security-policy': [
    "default-src 'self'",
    // our own bundled scripts only (the map libraries are part of the bundle)
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "style-src-attr 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': 'no-cache', ...extra });
  res.end(body);
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function serveMedia(name: string, res: ServerResponse): Promise<void> {
  if (!MEDIA_NAME_RE.test(name)) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  // a picture a member added here is beside the uploads; the research's pictures are in the workspace
  const added = join(uploadDir, 'media', name);
  const file = (await isFile(added)) ? added : join(mediaDir, name);
  if (!(await isFile(file))) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  return send(res, 200, 'image/jpeg', await readFile(file), { 'cache-control': 'private, max-age=3600' });
}

/**
 * The research tools' place resolver (tools/places.ts), as the import script uses it: it gives the
 * places of deaths, burials, homes and journeys a modern country and region. Without the tools the
 * import still works, and those places carry no country.
 */
async function placeResolver(): Promise<((place: string, year?: number | null) => { cc: string; rg: string } | null) | undefined> {
  const file = join(repoRoot, 'tools', 'places.ts');
  if (!existsSync(file)) return undefined;
  try {
    const mod = (await import(pathToFileURL(file).href)) as { resolvePlace?: (place: string, year?: number) => { cc?: string; rg?: string } | null };
    const resolvePlace = mod.resolvePlace;
    if (typeof resolvePlace !== 'function') return undefined;
    return (place, year) => {
      try {
        const r = resolvePlace(place, year ?? undefined);
        return r && typeof r.cc === 'string' && r.cc ? { cc: r.cc, rg: typeof r.rg === 'string' ? r.rg : '' } : null;
      } catch {
        return null;
      }
    };
  } catch {
    return undefined;
  }
}

/**
 * A saved copy of a source. In production this is a presigned link to the archive bucket, on S3's
 * origin; here it is on the app's own origin, so on top of the delivery headers (HTML is an
 * attachment) the response is sandboxed: nothing in a stored page could run even if it were shown.
 */
async function serveArchive(key: string, res: ServerResponse): Promise<void> {
  if (!COPY_PATH_RE.test(key) || key.includes('..')) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  // sources/<file> is in the archive folder; cache/<branch>/<file> is research/<branch>/cache/<file> (as sync-archive uploads it)
  const byHand = /^cache\/([^/]+)\/([^/]+)$/.exec(key);
  // a scan attached through the site and a page it fetched are in this server's own folder; everything else is the workspace's archive
  const attached = !byHand && /^(sources\/scan-|web\/)/.test(key) && (await isFile(resolve(scanDir, key)));
  const root = byHand ? join(researchDir, byHand[1], 'cache') : join(attached ? scanDir : archiveDir, key.startsWith('web/') ? 'web' : 'sources');
  const file = byHand ? resolve(root, byHand[2]) : resolve(attached ? scanDir : archiveDir, key);
  if (!file.startsWith(root + sep) || !(await isFile(file))) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  const { contentType, disposition } = copyDelivery(key);
  return send(res, 200, contentType, await readFile(file), {
    'content-disposition': disposition,
    'cache-control': 'private, no-store',
    'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
  });
}

/**
 * The stand-in for the presigned S3 upload and download of an attachment. `PUT` stores the file if its
 * type and its exact length are the ones the API agreed to (they are in the query string here, signed
 * headers in production); `GET` hands it back as a download, sandboxed, never as a page.
 */
async function serveUpload(req: IncomingMessage, res: ServerResponse, store: FileBlobStore, key: string, query: URLSearchParams): Promise<void> {
  const file = store.uploadFile(key);
  if (!file) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  const ext = extname(file).slice(1);
  const type = Object.keys(UPLOAD_TYPES).find((t) => UPLOAD_TYPES[t] === ext) ?? 'application/octet-stream';
  if (req.method === 'PUT') {
    // the API presigns uploads into quarantine only; a clean copy (attached/) or an approved file is never sent by a browser
    if (!key.startsWith('uploads/quarantine/')) return send(res, 403, 'text/plain; charset=utf-8', 'AccessDenied');
    const declared = Number(query.get('content-length'));
    if (query.get('content-type') !== type || (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== type) return send(res, 403, 'text/plain; charset=utf-8', 'SignatureDoesNotMatch: content type');
    if (!Number.isInteger(declared) || declared < 1 || declared > MAX_UPLOAD_BYTES || Number(req.headers['content-length']) !== declared) return send(res, 403, 'text/plain; charset=utf-8', 'SignatureDoesNotMatch: content length');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > declared) return send(res, 400, 'text/plain; charset=utf-8', 'Too long');
      chunks.push(chunk as Buffer);
    }
    if (size !== declared) return send(res, 400, 'text/plain; charset=utf-8', 'Incomplete');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.concat(chunks));
    return send(res, 200, 'text/plain; charset=utf-8', '');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
  if (!(await isFile(file))) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  return send(res, 200, type, await readFile(file), {
    'content-disposition': `attachment; filename="attachment.${ext}"`,
    'cache-control': 'private, no-store',
    'content-security-policy': "sandbox; default-src 'none'",
  });
}

/* first path segments that are never the app's pages (as infra/lib/site.ts RESERVED_PATH_PREFIXES) */
const RESERVED_FOLDERS = ['api', 'oauth', 'mcp', '.well-known', 'dist', 'css', 'img', 'js', 'geo', 'data', 'p', 'invite', 's'];
/* the shell's own files by absolute address (as infra/lib/site.ts absoluteAssets does at deploy) */
function absoluteAssets(html: string): string {
  return html.replace(/(<(?:link|script|img)\b[^>]*?\s(?:href|src)=")(?![a-z][a-z0-9+.-]*:|\/|#)([^"]+")/gi, (_m, a: string, b: string) => `${a}/${b}`);
}
async function serveStatic(urlPath: string, res: ServerResponse): Promise<void> {
  if (!existsSync(join(webDir, 'index.html'))) {
    return send(res, 200, 'text/html; charset=utf-8', '<!doctype html><title>Family history</title><p>The web app (web/) is not here yet; the API is at /api.</p>');
  }
  let path: string;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return send(res, 400, 'text/plain; charset=utf-8', 'Bad request');
  }
  const parts = path.split('/').filter(Boolean);
  // no dotfiles, no traversal, and (as in production) no data or images from the app folder
  // (nor, as in the deployment, the app's sources: only the built bundle in dist/ is served)
  if (path.includes('\0') || parts.some((p) => p.startsWith('.')) || parts[0] === 'data' || parts[0] === 'p' || parts[0] === 'src' || path === '/build.ts' || path === '/tsconfig.json') {
    return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  }
  // like the deployment, the config is generated rather than read from web/js/config.js
  if (path === '/js/config.js') {
    const geo = existsSync(join(webDir, 'geo', 'countries-110m.json'));
    return send(res, 200, TYPES['.js'], `window.FH = ${JSON.stringify({ mode: 'api', title: siteTitle, shortName, geo })};\n`);
  }
  let file = resolve(webDir, '.' + (path.startsWith('/') ? path : '/' + path));
  if (file !== webDir && !file.startsWith(webDir + sep)) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  // the app's clean addresses: the shell (not under an asset folder, no file extension); the shell itself and the
  // invite page (production serves the same shell there, with its own preview card) the same way. A picture's
  // address ends in its id, which may have a dot: under /photos everything is a page
  if (parts[0] === 'photos' || (!extname(file) && !RESERVED_FOLDERS.includes(parts[0] ?? '')) || path === '/index.html' || path === '/invite') {
    return send(res, 200, TYPES['.html'], absoluteAssets(await readFile(join(webDir, 'index.html'), 'utf8')));
  }
  if (!(await isFile(file))) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  return send(res, 200, TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', await readFile(file));
}

async function main(): Promise<void> {
  if (!empty && !existsSync(join(dataDir, 'people.json'))) {
    // nothing built yet: build the workspace once (a few seconds for the sample family)
    console.log(`No built data at ${dataDir}: building ${workspace} with tools/build.ts…`);
    try {
      execFileSync(join(repoRoot, 'node_modules/.bin/tsx'), [join(repoRoot, 'tools/build.ts'), '--workspace', workspace], { cwd: repoRoot, stdio: 'inherit' });
    } catch {
      console.error(`The data build failed. Run it by hand to see why: npx tsx tools/build.ts --workspace ${workspace}`);
      process.exit(1);
    }
  }

  // The database: PostgreSQL in this process, with the real schema, filled by the real import.
  const started = Date.now();
  const db = new PgliteDb({ dataDir: process.env.FH_DEV_DB ? fromShell(process.env.FH_DEV_DB) : undefined });
  await migrate(db);
  // the generic seeds first: the import ties service records to the seed's wars, sides and battles
  const seed = readHistorySeed();
  if (seed) await seedHistory(db, seed.rows, { nowMs: Date.now() });
  const wars = readConflictSeed();
  if (wars) await seedConflicts(db, wars, { nowMs: Date.now() });
  if (empty) console.log('[local] database ready: an empty record');
  else {
    const imported = await importWorkspace(db, readWorkspace(workspace, dataDir), { nowMs: Date.now(), resolve: await placeResolver() });
    console.log(`[local] database ready in ${((Date.now() - started) / 1000).toFixed(1)} s: ${imported.people.total} people, ${imported.sources.total} sources (${imported.people.created} people new, ${imported.people.updated} changed)`);
  }

  const kv = new MemoryKV();
  // As on a site whose mail goes out from its own domain: sign-in codes are emailed, and invitations can be. FH_DEV_EMAIL_CODES=0
  // is a site as it is on its first day: an authenticator app for everyone, and invites as links only.
  const emailCodes = process.env.FH_DEV_EMAIL_CODES !== '0';
  const auth = new MemoryAuthProvider({
    emailCodes,
    // There is no mail server here: the code a real user would be emailed is printed instead.
    onCode: (kind, email, code) => console.log(`[local] ${kind === 'confirm' ? 'registration' : kind === 'reset' ? 'password reset' : 'sign-in'} code for ${email}: ${code}`),
  });
  const adminPassword = `${randomBytes(9).toString('base64url')}aA1`;
  // Two-factor sign-in is required here as in production. The seeded admin starts with emailed
  // codes (printed above, like every email), so signing in needs nothing but this terminal;
  // FH_DEV_MFA=setup seeds the admin without a second factor, as an account that has never signed in, and is asked how it wants to.
  const adminMfa = process.env.FH_DEV_MFA === 'setup' || !emailCodes ? undefined : 'email';
  const adminUser = empty
    ? auth.adminCreateUser({ email: ADMIN_EMAIL, temporaryPassword: adminPassword, admin: true })
    : auth.seedUser({ email: ADMIN_EMAIL, password: adminPassword, givenName: 'Local', familyName: 'Admin', admin: true, mfa: adminMfa });

  const blobs = new FileBlobStore(dataDir, LOCAL_MEDIA, { 'data/copies.json': copiesFile }, uploadDir, LOCAL_UPLOAD);
  const origin = `http://localhost:${port}`;
  const verbose = process.env.FH_LOG === '1';
  const app = createApp({
    config: { siteOrigin: origin, extraOrigins: [`http://127.0.0.1:${port}`], siteTitle, ...(shortName ? { siteShortName: shortName } : {}), shareCard: existsSync(join(webDir, SHARE_CARD_PATH)), emailCodes, secureCookies: false },
    auth,
    verifier: auth.verifier(),
    kv,
    db,
    blobs,
    images: localImageProcessor(blobs),
    archive: new FileArchiveStore(LOCAL_ARCHIVE, scanDir),
    // cited pages are fetched in this process, after the request that added the source (production: the copy function)
    startCopies: async () => {
      setImmediate(() => void app.deps.copies.run().catch((e: unknown) => console.log(`[api] source_copies_failed ${e instanceof Error ? e.name : 'unknown'}`)));
    },
    // what the site itself emails: one line each in this terminal, never sent (and the link, where the email is the only place it is)
    mailer: new ConsoleMailer(),
    web: process.env.FH_DEV_WEB === '1' ? createWebFetcher() : new MemoryWebFetcher(async (address) => {
      const name = /^https:\/\/files\.example\.org\/([A-Za-z0-9_-]+\.[a-z]{3,4})$/.exec(address)?.[1];
      return name && (await isFile(join(mediaDir, name))) ? readFile(join(mediaDir, name)) : undefined;
    }),
    log: (event, fields) => {
      if (event === 'request' && !verbose) return;
      console.log(`[api] ${event}${fields ? ' ' + JSON.stringify(fields) : ''}`);
    },
  });
  const snap = await app.deps.tree.get(); // fail now, not on the first request, if the record cannot be read
  // Every account belongs to a person in the tree, the seeded admin's too, and an invite is for one
  // person. FH_DEV_ADMIN_IS and FH_DEV_INVITE_FOR name them; otherwise the sample family's
  // `owen-rowan` and `mabel-sedge` when this is the sample, otherwise the first living adults found.
  const livingAdult = (id: string | undefined) => {
    const p = id && snap.index.pos.has(id) ? snap.index.people[snap.index.pos.get(id)!] : undefined;
    return p && !p.died && p.minor !== 1 ? p : undefined;
  };
  const adults = snap.index.people.filter((p) => !p.died && p.minor !== 1 && p.living === 1);
  const adminPerson = empty ? undefined : (livingAdult(process.env.FH_DEV_ADMIN_IS) ?? livingAdult('owen-rowan') ?? adults[0]);
  if (!empty && !adminPerson) throw new Error('Nobody in this record can hold the admin account: it has no living adult. (npm run dev:empty starts with nobody at all.)');
  if (adminPerson) await db.tx((q) => insertAccount(q, { id: adminUser.sub, personId: adminPerson.id, email: ADMIN_EMAIL, givenName: 'Local', familyName: 'Admin', role: 'admin', status: 'active', invitedBy: 'local', settled: true }, new Date().toISOString()));
  // (an account that has said how it wants to sign in; FH_DEV_MFA=setup is one that has not)
  if (adminPerson && adminMfa) await db.execute("UPDATE fh.account SET mfa = 'email' WHERE id = $1", [adminUser.sub]);
  const invitee = adminPerson && [livingAdult(process.env.FH_DEV_INVITE_FOR), livingAdult('mabel-sedge'), ...adults].find((p) => p && p.id !== adminPerson.id);
  const invite = invitee ? await createInvite(db, { personId: invitee.id, label: 'Local development', expiresDays: 7 }, adminUser.sub, Date.now()) : null;

  const onRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = req.url ?? '/';
    const path = url.split('?')[0];
    if (path.startsWith('/api/') || path === '/api' || path === '/mcp' || path === '/mcp/' || path === '/robots.txt' || path.startsWith('/oauth/') || path.startsWith('/.well-known/') || path.startsWith('/s/')) {
      try {
        const out = await app.handle(await fromNodeRequest(req));
        for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
        sendNodeResponse(res, out);
      } catch (e) {
        sendNodeResponse(res, e instanceof HttpError ? error(e.status, e.code, e.message) : error(500, 'internal'));
      }
      return;
    }
    if (path.startsWith(LOCAL_UPLOAD)) return serveUpload(req, res, blobs, path.slice(LOCAL_UPLOAD.length), new URLSearchParams(url.split('?')[1] ?? ''));
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
    if (path.startsWith(LOCAL_MEDIA)) return serveMedia(path.slice(LOCAL_MEDIA.length), res);
    if (path.startsWith(LOCAL_ARCHIVE)) return serveArchive(path.slice(LOCAL_ARCHIVE.length), res);
    return serveStatic(path, res);
  };

  const server = createServer((req, res) => {
    onRequest(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Server error');
    });
  });
  server.listen(port, host, () => {
    console.log(
      [
        '',
        `Family history, local mode: ${origin}`,
        `  web app      ${existsSync(join(webDir, 'index.html')) ? webDir : '(web/ has no index.html yet: placeholder page)'}`,
        ...(empty
          ? [
              '  the record   empty: nobody is in it yet, as on a new deployment',
              `  attachments  ${uploadDir}`,
              `  admin login  ${ADMIN_EMAIL} / ${adminPassword}  (a temporary password: the site asks for your own)`,
              `  second step  ${emailCodes ? 'the sign-in code is printed here as "[local] sign-in code for …"; then the site asks: an app, or codes by email' : 'set up an authenticator app at the first sign-in (FH_DEV_EMAIL_CODES=0)'}`,
            ]
          : [
              `  built data   ${dataDir} (imported into an in-process database)`,
              `  saved copies ${existsSync(copiesFile) ? archiveDir : '(no api-data/copies.json yet: run tools/build.ts)'}`,
              `  attachments  ${uploadDir}`,
              `  admin login  ${ADMIN_EMAIL} / ${adminPassword}  (the account of ${adminPerson?.name})`,
              `  second step  ${emailCodes ? 'the sign-in code is printed here as "[local] sign-in code for …"' : 'set up an authenticator app at the first sign-in (FH_DEV_EMAIL_CODES=0)'}`,
              `  invite code  ${invite && invitee ? `${invite.code}  (for ${invitee.name}; works once, for 7 days)` : '(nobody else in this record can be invited: no other living adult)'}`,
            ]),
        '  Accounts and suggestions live in memory and are gone when this stops.',
        '',
      ].join('\n'),
    );
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
