/* Bundles the browser app: web/src/main.ts → web/dist/main.js (+ web/dist/chunks/* for what is loaded on demand).

     npx tsx web/build.ts [--sourcemap] [--watch] [--dev]        (npm run build:web; npm run dev adds --dev)

   The page (web/index.html) loads dist/main.js as a module. web/dist is build output: it is emptied first
   and never edited by hand. tools/assemble-site.ts calls buildWeb() before it copies web/ into a site. */
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, context } from 'esbuild';
import type { BuildOptions, Metafile, Plugin } from 'esbuild';

const WEB = import.meta.dirname;
const REPO = path.dirname(WEB);

export interface BuildWebOptions {
  /** Write source maps beside the bundles (default: none). */
  sourcemap?: boolean;
  /** Keep running and rebuild when a source file changes. The promise then resolves after the first build. */
  watch?: boolean;
  /** Where the bundles go (default web/dist). It is emptied first. */
  outdir?: string;
  /** Minify (default true, and false with `dev`: the names in its notes can then be read). */
  minify?: boolean;
  /** Development: the bundle says when a page reads a person it never asked for (web/src/dev-reads.ts). Never deployed. */
  dev?: boolean;
  /** Print the files written and their sizes (default true). */
  log?: boolean;
}

export interface BuiltFile {
  /** Relative to the repository root when inside it, else absolute. */
  path: string;
  bytes: number;
}

function outputs(meta: Metafile | undefined): BuiltFile[] {
  return Object.entries(meta?.outputs ?? {})
    .map(([file, o]) => ({ path: file, bytes: o.bytes }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function report(files: BuiltFile[]): void {
  const kb = (n: number): string => (n / 1024).toFixed(1).padStart(8) + ' kB';
  for (const f of files) console.log(kb(f.bytes) + '  ' + f.path);
  console.log(kb(files.reduce((t, f) => t + f.bytes, 0)) + '  total, ' + files.length + (files.length === 1 ? ' file' : ' files'));
}

/* Only ever a folder of build output: never the app's folder, the repository or anything above them,
   and never a folder that holds something this build did not write. */
function clean(outdir: string): void {
  const rel = path.relative(outdir, WEB);
  if (rel === '' || !rel.startsWith('..')) throw new Error(`buildWeb: will not empty ${outdir}: it contains the app's own folder`);
  if (!existsSync(outdir)) return;
  const foreign = readdirSync(outdir, { recursive: true, encoding: 'utf8' }).filter((f) => !/(^|[\\/])(chunks|\.DS_Store|share-card\.png|share-card-invite\.png|version\.json)$|\.js$|\.js\.map$|\.css$|\.css\.map$/.test(f));
  if (foreign.length) throw new Error(`buildWeb: will not empty ${outdir}: it holds files that are not bundles (${foreign.slice(0, 3).join(', ')})`);
  rmSync(outdir, { recursive: true, force: true });
}

/** Builds the browser bundle. Rejects when the build fails (esbuild has printed why). → the files written. */
export async function buildWeb(opts: BuildWebOptions = {}): Promise<BuiltFile[]> {
  const outdir = path.resolve(opts.outdir ?? path.join(WEB, 'dist'));
  const log = opts.log !== false;
  clean(outdir);
  /* Which build this is, known to the bundle and published beside it (dist/version.json): a page opened before
     a deploy can then tell that its lazily loaded parts were replaced, and load itself again (web/src/fresh.ts). */
  const version = Date.now().toString(36);
  const stamp = (): void => { mkdirSync(outdir, { recursive: true }); writeFileSync(path.join(outdir, 'version.json'), JSON.stringify({ v: version, ...(opts.dev ? { dev: true } : {}) }) + '\n'); };
  const options: BuildOptions = {
    absWorkingDir: REPO,
    entryPoints: [path.join(WEB, 'src', 'main.ts')],
    bundle: true,
    format: 'esm',
    splitting: true,
    outdir,
    target: 'es2020',
    platform: 'browser',
    minify: opts.minify ?? !opts.dev,
    chunkNames: 'chunks/[name]-[hash]',
    sourcemap: opts.sourcemap === true,
    metafile: true,
    logLevel: 'warning',
    define: { __FH_BUILD__: JSON.stringify(version), __FH_DEV__: String(opts.dev === true) },
  };
  if (!opts.watch) {
    const files = outputs((await build(options)).metafile);
    stamp();
    if (log) report(files);
    return files;
  }
  /* watch: say what each rebuild wrote; the first one settles the promise */
  let first: ((files: BuiltFile[]) => void) | null = null;
  const done = new Promise<BuiltFile[]>((resolve) => { first = resolve; });
  const told: Plugin = {
    name: 'report',
    setup(b) {
      b.onEnd((result) => {
        const files = outputs(result.metafile);
        if (result.errors.length) console.error(`web: build failed (${result.errors.length} ${result.errors.length === 1 ? 'error' : 'errors'}); waiting for changes`);
        else if (log) { console.log(`web: built ${new Date().toLocaleTimeString()}`); report(files); }
        if (!result.errors.length) stamp();
        if (first) { first(files); first = null; }
      });
    },
  };
  const ctx = await context({ ...options, plugins: [told] });
  await ctx.watch();
  return done;
}

function isEntry(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  try { return realpathSync(script) === realpathSync(import.meta.filename); } catch { return false; }
}

if (isEntry()) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--sourcemap' && a !== '--watch' && a !== '--dev');
  if (unknown.length) {
    console.error(`Unknown option ${unknown.join(' ')}\nUsage: npx tsx web/build.ts [--sourcemap] [--watch] [--dev]`);
    process.exit(2);
  }
  buildWeb({ sourcemap: args.includes('--sourcemap'), watch: args.includes('--watch'), dev: args.includes('--dev') }).catch((e: unknown) => {
    /* esbuild has already printed its own errors; anything else is ours to say */
    if (!(e instanceof Error && 'errors' in e)) console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
