/**
 * The app itself (web/): the page, the bundle, the styles, the maps. Read into memory when the site starts, so that a new
 * build beside a running site never mixes with the old one, and no request names a file on the disk: a path is looked up in
 * a list, and what is not in the list is not there.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { SHARE_CARD_PATH } from '../core/share-tags';
import { renderCard } from '../core/site-card';
import { INVITE_CARD_PATH, WEB_EXCLUDES, renderIndexHtml, renderInviteHtml, runtimeConfig } from '../core/site-shell';
import type { SiteConfig } from './config';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const SMALL = 1400;

export interface ShellFile {
  type: string;
  etag: string;
  bytes: Buffer;
  gzip?: Buffer;
}

const fileOf = (type: string, bytes: Buffer): ShellFile => {
  const gzip = /^(text\/|application\/json|image\/svg)/.test(type) && bytes.length > SMALL ? gzipSync(bytes) : undefined;
  return { type, bytes, etag: `"${createHash('sha256').update(bytes).digest('base64url').slice(0, 27)}"`, ...(gzip ? { gzip } : {}) };
};

export interface Shell {
  index: ShellFile;
  invite: ShellFile;
  file(path: string): Promise<ShellFile | undefined>;
}

export function loadShell(web: string, config: Pick<SiteConfig, 'title' | 'shortName' | 'tagline' | 'origin' | 'smtp'>): Shell {
  if (!existsSync(join(web, 'dist', 'main.js'))) throw new Error('The web app has not been built. Run `npm run build:web` in the folder of the repository (npm run serve does it by itself).');
  const files = new Map<string, ShellFile>();
  // the same files the deployment leaves out (its patterns are names of files and folders, some with /** behind)
  const left = new Set(WEB_EXCLUDES.map((p) => p.replace(/\/\*\*$/, '')));
  for (const e of readdirSync(web, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name).slice(web.length + 1).replaceAll('\\', '/');
    const type = TYPES[extname(path).toLowerCase()];
    if (!type || path.split('/').some((p) => p.startsWith('.')) || left.has(path) || left.has(path.split('/')[0])) continue;
    if (path === 'index.html' || path === SHARE_CARD_PATH || path === INVITE_CARD_PATH) continue;
    files.set(`/${path}`, fileOf(type, readFileSync(join(web, path))));
  }
  const { title, shortName, tagline, origin } = config;
  const template = readFileSync(join(web, 'index.html'), 'utf8');
  const html = (text: string) => fileOf(TYPES['.html'], Buffer.from(text, 'utf8'));
  files.set('/js/config.js', fileOf(TYPES['.js'], Buffer.from(runtimeConfig({ title, shortName, geo: files.has('/geo/countries-110m.json'), ...(config.smtp ? {} : { noMail: true as const }) }), 'utf8')));
  // the two cards carry the site's name: drawn when they are first asked for, and not again
  const cards = new Map<string, Promise<ShellFile>>();
  const card = (path: string, invite: boolean): Promise<ShellFile> => {
    let c = cards.get(path);
    if (!c) {
      cards.set(path, (c = renderCard(shortName ?? title, { invite, tagline }).then((png) => fileOf('image/png', png))));
      c.catch(() => cards.delete(path));
    }
    return c;
  };
  return {
    index: html(renderIndexHtml(template, { title, origin, withImage: true, tagline })),
    invite: html(renderInviteHtml(template, { title, shortName, origin, withImage: true })),
    async file(path) {
      if (path === `/${SHARE_CARD_PATH}`) return card(path, false);
      if (path === `/${INVITE_CARD_PATH}`) return card(path, true);
      return files.get(path);
    },
  };
}
