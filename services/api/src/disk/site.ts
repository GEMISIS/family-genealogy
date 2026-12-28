/**
 * Puts a self-hosted site together: the same app as on AWS (router.ts) over the implementations in this folder, its web
 * server, and the work on timers. Nothing here, or on the way here, needs AWS.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXPORT_RETENTION_DAYS } from '../core/limits';
import { createWebFetcher } from '../core/web-fetch';
import { exportAll } from '../db/export';
import { migrate } from '../db/migrate';
import { PgliteDb } from '../db/pglite';
import { PostgresDb } from '../db/postgres';
import { readConflictSeed, readHistorySeed, seedConflicts, seedHistory } from '../db/seed';
import type { Db } from '../db/types';
import type { BaseDeps } from '../deps';
import { Hider, KeyRing } from '../identity/keys';
import { PasswordHasher } from '../identity/passwords';
import { LocalAuthProvider } from '../identity/provider';
import type { WebFetcher } from '../ports';
import type { App } from '../router';
import { createApp } from '../router';
import { SqliteAuthStore } from './auth-store';
import { SEALED, makeBackup, sealExport } from './backup';
import type { SiteConfig } from './config';
import { isLoopback } from './config';
import { FolderBlobStore, NoRoomError, freeBytes } from './files';
import type { FolderPaths } from './folder';
import { lockFolder, prepareFolder, readKeys, writeWhole } from './folder';
import type { Log } from './jobs';
import { Job, answerRequest, takeRequest } from './jobs';
import { SqliteKV } from './kv';
import { Limiter, visitorOf } from './limits';
import { FileLinks } from './links';
import { siteMail } from './mail';
import { pictureQueue } from './pictures';
import { readPassphrase } from './passphrase';
import { watchDisk } from './reserve';
import type { SealKey } from './seal';
import { newSealKey } from './seal';
import { createSiteServer } from './server';
import { loadShell } from './shell';
import { State } from './state';

const HOUR = 3600_000, MINUTE = 60_000, MB = 1024 * 1024;

/** Names and numbers, one JSON object to a line, as on AWS. */
export const lineLog: Log = (event, fields) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...(fields ?? {}) }));

/** The accounts of a data folder, for the site and for the scripts beside it (scripts/local-admin.ts). */
export function accountsOf(paths: FolderPaths, state: State, opts: Partial<ConstructorParameters<typeof LocalAuthProvider>[0]> = {}): LocalAuthProvider {
  const now = opts.now ?? Date.now;
  const keys = new KeyRing(readKeys(paths, state, now()), now, (k) => writeWhole(paths.keys, `${JSON.stringify(k, null, 2)}\n`));
  return new LocalAuthProvider({ store: new SqliteAuthStore(state, keys.hider), hasher: new PasswordHasher(), keys, ...opts });
}

export interface SiteOptions {
  /** The folder of the web app (web/ of the repository). */
  web: string;
  log?: Log;
  now?: () => number;
  /** In place of the open web (tests). */
  fetcher?: WebFetcher;
  /** Leaves the timers off (tests). */
  quiet?: boolean;
  /** In place of the settings' own mail server's certificate check (tests). */
  smtpCa?: string;
}

export interface Site {
  app: App;
  server: Server;
  state: State;
  db: Db;
  auth: LocalAuthProvider;
  paths: FolderPaths;
  /** What was put right on the way, for the terminal. */
  notes: string[];
  migrated: string[];
  /** Nobody has an account yet. */
  nobody: boolean;
  exportNow(): Promise<void>;
  /** Finishes what is being served, stops the timers and closes the databases, in that order. */
  close(): Promise<void>;
}

/** The nightly export: into a folder of the day, whole or not at all; the oldest go. */
async function nightly(db: Db, folder: string, now: number, keepFree: number, passphrase?: string): Promise<{ tables: number; bytes: number } | null> {
  const date = new Date(now).toISOString().slice(0, 10);
  const days = (await readdir(folder).catch(() => [])).filter((d) => /^\d{4}-\d{2}-\d{2}(?:\.fhbackup)?$/.test(d)).sort();
  for (const d of days) if (now - Date.parse(`${d.slice(0, 10)}T00:00:00Z`) > EXPORT_RETENTION_DAYS * 24 * HOUR) await rm(join(folder, d), { recursive: true, force: true });
  if (days.some((d) => d.startsWith(date))) return null;
  if ((await freeBytes(folder)) < keepFree) throw new NoRoomError();
  // with a passphrase it is a file that opens with it (scripts/local-backup.ts --open)
  if (passphrase) return sealExport(db, join(folder, date + SEALED), await newSealKey(passphrase), new Date(now));
  const part = join(folder, `.${date}.part`);
  await rm(part, { recursive: true, force: true });
  await mkdir(part, { recursive: true });
  const done = await exportAll(db, async (key, body) => writeFile(join(part, key.split('/').pop() as string), body, { mode: 0o600 }), { prefix: '', date, startedAt: new Date(now).toISOString() });
  await rename(part, join(folder, date));
  return { tables: Object.keys(done.tables).length, bytes: done.bytes };
}

export async function openSite(config: SiteConfig, opts: SiteOptions): Promise<Site> {
  const log = opts.log ?? lineLog, now = opts.now ?? Date.now;
  // (first of all: without the app there is nothing to serve, and nothing has been touched yet)
  const shell = loadShell(opts.web, config);
  // (and a passphrase that cannot be read is found out now, and not in the night)
  if (config.passphraseFile) readPassphrase(config.passphraseFile);
  const { paths, notes } = prepareFolder(config.dataFolder, config.file);
  const unlock = lockFolder(paths);
  const undo: (() => Promise<void> | void)[] = [unlock];
  try {
    const state = new State(paths.state);
    undo.push(() => state.close());
    const db: Db = config.databaseUrl ? new PostgresDb(config.databaseUrl, 10) : new PgliteDb({ dataDir: paths.database, durable: true });
    undo.push(() => db.close().catch(() => undefined));
    const had = join(paths.database, 'PG_VERSION');
    if (!config.databaseUrl && existsSync(had)) {
      const made = readFileSync(had, 'utf8').trim();
      await db.query('SELECT 1').catch(() => {
        throw new Error(`The database in ${paths.database} (made by PostgreSQL ${made}) cannot be opened. After an update of the program: restore your last backup into a new folder (docs/self-hosting.md, "Updating"). Otherwise it may be damaged: the same, with your newest backup that is whole.`);
      });
    }
    const { applied } = await migrate(db, { roles: false });
    // the general history every site starts with (wars, events); what is there already stays as it is
    const history = readHistorySeed(), wars = readConflictSeed();
    if (applied.length) {
      if (history) await seedHistory(db, history.rows, { nowMs: now() });
      if (wars) await seedConflicts(db, wars, { nowMs: now() });
    }

    const keys = readKeys(paths, state, now());
    const kv = new SqliteKV(state, now, new Hider(keys.second));
    const callers = new AsyncLocalStorage<string>();
    const mail = config.smtp ? siteMail({ ...config.smtp, ...(opts.smtpCa ? { ca: opts.smtpCa } : {}) }, config, kv, now) : undefined;
    const auth = accountsOf(paths, state, {
      now,
      log,
      emailCodes: mail !== undefined,
      ...(mail ? { send: (kind, email, code) => mail.sendCode(kind, email, code) } : { handOver: true }),
      caller: () => callers.getStore() ?? null,
    });
    const links = new FileLinks(config.origin, keys.links, now);
    const blobs = new FolderBlobStore(paths.data, 'data', links, config.keepFreeMb * MB), archive = new FolderBlobStore(paths.archive, 'archive', links, config.keepFreeMb * MB);

    const copies: Job = new Job('source-copies', () => app.deps.copies.run(), log);
    const base: BaseDeps = {
      config: {
        siteOrigin: config.origin,
        // on this machine it is the same site by either name
        extraOrigins: !config.https && isLoopback(new URL(config.origin).hostname) ? ['localhost', '127.0.0.1'].map((h) => Object.assign(new URL(config.origin), { hostname: h }).origin) : [],
        siteTitle: config.title,
        ...(config.shortName ? { siteShortName: config.shortName } : {}),
        ...(config.tagline ? { siteTagline: config.tagline } : {}),
        ...(config.credit ? { siteCredit: config.credit } : {}),
        shareCard: true,
        emailCodes: mail !== undefined,
        ...(mail ? {} : { mailless: true }),
        secureCookies: config.https,
        uploadsPerDay: config.uploadsPerDay,
        ...(mail ? { codesPerInvite: true } : {}),
        selfContributions: config.selfContributions,
      },
      auth,
      verifier: auth.verifier(),
      kv,
      db,
      blobs,
      archive,
      images: pictureQueue(blobs),
      ...(mail ? { mailer: mail } : {}),
      // (a home server stands among other machines: the fetcher asks for nothing that is not on the public internet)
      web: opts.fetcher ?? createWebFetcher(),
      ...(config.copyPages ? { startCopies: async () => void setImmediate(() => void copies.ask()) } : {}),
      now,
      log: (event, fields) => {
        if (event !== 'request' || config.logRequests) log(event, fields);
      },
      // a request that waits for a notice waits for a mail server somewhere, not for one next door
      noticeTimeoutMs: 5000,
    };
    const app: App = createApp(base);
    await app.deps.tree.get(); // now, and not at the first request, if the record cannot be read

    const server = createSiteServer({ app, https: config.https, behindProxy: config.proxy !== undefined, shell, links, stores: { data: blobs, archive }, limiter: new Limiter(config.requestsPerSecond, now), visitor: visitorOf(config.proxy), callers, log,
      uploader: async (key) => (await db.query<{ uploaded_by: string }>("SELECT uploaded_by FROM fh.attachment WHERE s3_key = $1 AND status = 'new'", [key]))[0]?.uploaded_by ?? null,
      // (for as long as the link lasts, and a minute: after that it is refused for its age)
      use: (key, seconds) => kv.put({ pk: `UPLOADED#${key}`, sk: 'META', type: 'upload-link-used', ttl: Math.floor(now() / 1000) + Math.max(0, seconds) + 60 }, { ifNotExists: true }),
      unuse: (key) => kv.delete(`UPLOADED#${key}`, 'META'),
    });

    const sweep = new Job('sweep', async () => {
      const records = kv.sweep();
      auth.sweep();
      const files = (await blobs.sweep(now())) + (await archive.sweep(now()));
      if (files) log('swept', { records, files });
    }, log);
    const nights = new Job('export', async () => {
      const done = await nightly(db, paths.exports, now(), config.keepFreeMb * MB, config.passphraseFile && readPassphrase(config.passphraseFile));
      if (done) log('export_done', done);
    }, log);
    const requests = new Job('requests', async () => {
      for (let r = takeRequest(state, Date.now()); r; r = takeRequest(state, Date.now())) {
        try {
          const { to, keep, seal } = JSON.parse(r.arg) as { to: string; keep?: number; seal: SealKey | null };
          answerRequest(state, r.id, true, await makeBackup({ db, state, paths, configFile: config.file }, to, seal, keep));
          log('backup_done');
        } catch (e) {
          // (the reason goes to whoever asked, at the terminal; the log has the name)
          answerRequest(state, r.id, false, e instanceof Error ? e.message : 'unknown');
          log('backup_failed', { name: e instanceof Error ? e.name : 'unknown' });
        }
      }
    }, log);
    const disk = new Job('disk', () => watchDisk(join(dirname(paths.state), 'reserve'), log), log);
    const jobs = [copies, sweep, nights, requests, disk];
    if (!opts.quiet) {
      if (config.copyPages) copies.start(5 * MINUTE, 6 * HOUR);
      sweep.start(MINUTE, HOUR);
      disk.start(1000, 15_000);
      // asked every hour, done once a day: a machine that is off at night has its export as well
      nights.start(10 * MINUTE, HOUR);
    }
    requests.start(500, 1000);

    const nobody = (await auth.listUsers({ limit: 1 })).length === 0;
    let closing: Promise<void> | undefined;
    return {
      app, server, state, db, auth, paths, notes, migrated: applied, nobody,
      exportNow: () => nights.ask(),
      close: () => (closing ??= (async () => {
        if (server.listening) {
          const closed = new Promise<void>((go) => server.close(() => go()));
          server.closeIdleConnections();
          // whoever is still being served after this long is cut off
          const cut = setTimeout(() => server.closeAllConnections(), 8000);
          await closed;
          clearTimeout(cut);
        }
        await Promise.all(jobs.map((j) => j.stop()));
        await db.close();
        state.close();
        unlock();
      })()),
    };
  } catch (e) {
    for (const f of undo.reverse()) await f();
    throw e;
  }
}
