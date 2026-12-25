/* Running one tool from another, and knowing whether a file is the script that was started.

   The tools are TypeScript and run two ways: `npx tsx tools/build.ts` (tsx loads them) and `node tools/build.ts`
   (Node strips the types itself). A tool that starts another (tools/rebuild.ts, tools/assemble-site.ts, the
   command-line test of tools/recheck.ts) starts it with the same Node and the same loader it was started with. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The Node arguments that make a child read TypeScript the way this process does: tsx's own two when this
    process runs under tsx, none when Node runs the files itself. (Not process.execArgv as it is: under
    `--test` it also carries the test runner's switches.) */
export function runtimeArgs(): string[] {
  const out: string[] = [], argv = process.execArgv;
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(require|import)(?:=(.*))?$/.exec(argv[i]);
    if (!m) continue;
    const value = m[2] !== undefined ? m[2] : argv[++i];
    if (value && /[\\/]tsx[\\/]dist[\\/](preflight\.cjs|loader\.mjs)$/.test(value) && !out.includes(value)) out.push('--' + m[1], value);
  }
  return out;
}

/** The command line that runs a tool: [node, [...loader, script, ...args]]. */
export function toolCommand(script: string, args: readonly string[] = []): [string, string[]] {
  return [process.execPath, [...runtimeArgs(), script, ...args]];
}

/** Whether the module at `metaUrl` (its import.meta.url) is the script Node was started with, not something another file imported. */
export function isEntryScript(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(metaUrl)); } catch { return false; }
}
