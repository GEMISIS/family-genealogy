// Make the link-preview images ("share cards"), 1200x630: web/dist/share-card.png for the sign-in page, and
// web/dist/share-card-invite.png for invite links (/invite#<code>): "You're invited" with the family's name beneath.
//
//   npx tsx scripts/share-card.ts [--out <file>] [--invite-out <file>] [--title <text>] [--short <text>]
//
// --invite-out defaults to share-card-invite.png beside --out.
//
// The card carries the family's name, which the repository does not, so it is made at deploy time from
// infra/config.json (siteShortName, else siteTitle): the oak photograph darkened, the name large in a serif
// face, and a small line beneath it. The photograph, the colours and the type are those of a share link's card
// (services/api/src/core/card-art.ts), and none of the machine's own fonts is used: the same card everywhere. scripts/deploy.ts runs this after the web
// build (web/build.ts empties web/dist) and before `cdk diff`; infra/lib/site.ts adds the og:image tags
// only when the file exists. --title/--short override the config (for trying it out without it).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { renderCard } from '../services/api/src/core/site-card.ts';
import { die, parseArgs, readConfigFile, REPO_ROOT } from './lib/common.ts';

export const DEFAULT_OUT = join(REPO_ROOT, 'web', 'dist', 'share-card.png');
export const INVITE_FILE = 'share-card-invite.png';
export * from '../services/api/src/core/site-card.ts';

/** What the card says: --short, else --title, else the config's siteShortName, else its siteTitle. */
export function cardName(flags: Record<string, string | true>, config: unknown): string {
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const raw = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  const flag = (k: string): string => str(flags[k]);
  return flag('short') || flag('title') || str(raw.siteShortName) || str(raw.siteTitle) || 'Family history';
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const out = typeof flags.out === 'string' ? resolve(flags.out) : DEFAULT_OUT;
  const overridden = typeof flags.short === 'string' || typeof flags.title === 'string';
  const config = overridden ? {} : readConfigFile();
  const name = cardName(flags, config);
  // --tagline, else the config's siteTagline, else the built-in line
  const fromConfig = config && typeof config === 'object' ? (config as Record<string, unknown>).siteTagline : undefined;
  const tagline = typeof flags.tagline === 'string' ? flags.tagline : typeof fromConfig === 'string' && fromConfig.trim() ? fromConfig.trim() : undefined;
  const inviteOut = typeof flags['invite-out'] === 'string' ? resolve(flags['invite-out']) : join(dirname(out), INVITE_FILE);
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(dirname(inviteOut), { recursive: true });
  writeFileSync(out, await renderCard(name, { tagline }));
  writeFileSync(inviteOut, await renderCard(name, { invite: true, tagline }));
  console.log(`share card: ${out}`);
  console.log(`invite card: ${inviteOut}`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));
}
