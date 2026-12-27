// Is this repository safe to make public? Scans every file git would commit for anything that belongs to
// the private family record or to one deployment, and exits non-zero with the hits.
//
//   npx tsx scripts/check-public.ts [--workspace <dir>] [--config <family.config.json>] [--all] [--terms] [--list]
//   (--all: every hit, not the first few of each file; --terms: each distinct term once; --list: only the files git would commit)
//
// What counts as a hit:
//   path      a file under an ignored data path that git would nevertheless add (the private workspace, the
//             family config, deployment settings, a tree exported as HTML at the repo root);
//   language  a file that is JavaScript, Python or a shell script (.js .mjs .cjs .py .sh): the repository is
//             TypeScript only, and what is generated in another language is git-ignored;
//   name      the full name of a person in the private record, or another name they were known by;
//   surname   a surname from the record, written with its capital letter, as a whole word (in any case when it has
//             six letters or more: short ones are too often ordinary words);
//   place     a town, parish, county or burial ground from the record (states, countries and other regions
//             are geography, not family data, and are left alone);
//   id        a person id or a branch id from the record;
//   config    the site title's family names, a branch label, a root person's name;
//   domain    the deployment's domain or hosted zone (infra/config.json);
//   account   an AWS account id (the configured one, or any 12-digit number that is not an obvious dummy);
//   email     an email address that is not on a documentation domain (example.org, *.test, …);
//   secret    a string shaped like a credential or like the id of one deployment: an AWS access key id or
//             secret access key, a private key block, a JWT, a bearer token, an Authorization header with
//             a value, a token with a service's prefix (GitHub, Slack, Stripe, npm, this site's own), a
//             NAME_SECRET=… / …_TOKEN=… / …PASSWORD=… assignment with a real value, a Cognito user pool
//             or app client id, an ARN that carries an account id (scripts/lib/public-checks.ts, which
//             also holds the short list of exact values that are exempt, each with its reason).
//
// The private record is read from the workspace (tools/lib/workspace.ts: --workspace, FH_WORKSPACE,
// ./family-history) and the family config; when neither is there (a fresh clone, CI) only the checks that
// need no private data run: paths, file types, account ids, email addresses and secrets. Nothing private is
// ever printed except the term that was found, of an account id or a secret only its first six characters,
// and nothing is written.
//
// Some surnames and towns are ordinary words (a colour, a trade, a capital city). List the ones that may
// appear in public text under "publicCheck": {"allow": [...]} in the private family config: the allow-list is
// private too, so it cannot leak what it allows.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadConfig } from '../tools/lib/workspace.ts';
import type { FamilyConfig } from '../tools/lib/workspace.ts';
import { COUNTRY_NAME, REGION_NAME } from '../tools/places.ts';
import { findSecrets, forbiddenLanguage, mask } from './lib/public-checks.ts';

type Kind = 'path' | 'language' | 'name' | 'surname' | 'place' | 'id' | 'config' | 'domain' | 'account' | 'email' | 'secret';

/** What this script reads of a person in people.json. */
interface Person {
  id?: unknown;
  name?: unknown;
  aka?: unknown;
  born?: { p?: unknown } | null;
  died?: { p?: unknown } | null;
  buried?: { p?: unknown } | null;
  lived?: unknown;
  loc?: unknown[] | null;
}

const REPO = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n: string): boolean => argv.includes('--' + n);
const opt = (n: string): string | null => {
  const i = argv.indexOf('--' + n);
  return i >= 0 ? (argv[i + 1] ?? null) : null;
};
const PER_FILE = flag('all') ? Infinity : 8;

// ---- the files git would commit ---------------------------------------------------------------------
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
if (flag('list')) {
  console.log(files.join('\n'));
  process.exit(0);
}

// ---- paths that must never be committed, whatever .gitignore says ---------------------------------------
const FORBIDDEN: readonly (readonly [RegExp, string])[] = [
  [/^family-history\//, 'the private data workspace'],
  [/^family\.config\.json$/, 'the private family config'],
  [/^infra\/config\.json$/, 'deployment settings (account id, domain, admin emails)'],
  [/(^|\/)cdk\.context\.json$/, 'CDK context (holds the account id)'],
  [/^infra\/cdk-outputs\.json$/, 'stack outputs of one deployment'],
  [/^docs\/architecture\.html$/, 'the owner\'s private overview'],
  [/^[^/]+\.html$/, 'an HTML file at the repo root (a tree exported from elsewhere?)'],
  [/(^|\/)\.env[^/]*$/, 'an environment file'],
  [/^sample\/(site|api-data)\//, 'built output of the sample workspace'],
  [/(^|\/)(cdk\.out|dist|node_modules)\//, 'build output or dependencies'],
];

// ---- the private record -------------------------------------------------------------------------------
const fold = (s: unknown): string => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const words = (s: unknown): string[] => fold(s).match(/[a-z][a-z'’]*[a-z]|[a-z]/g) ?? [];

const workspaceOpt = opt('workspace'), configOpt = opt('config');
const workspace = workspaceOpt ? resolve(workspaceOpt) : process.env.FH_WORKSPACE ? resolve(process.env.FH_WORKSPACE) : join(REPO, 'family-history');
const configFile = configOpt ? resolve(configOpt) : ([join(REPO, 'family.config.json'), join(workspace, 'family.config.json')].find((f) => existsSync(f)) ?? null);
let config: FamilyConfig | null = null;
try {
  if (configFile) config = loadConfig(configFile);
} catch (e) {
  console.error(`check-public: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

const peopleFile = [join(workspace, 'site/data/people.json'), join(workspace, 'research/_baseline/people.json')].find((f) => existsSync(f)) ?? null;
const people: Person[] = peopleFile ? (JSON.parse(readFileSync(peopleFile, 'utf8')) as Person[]) : [];

interface Phrase {
  words: string[];
  kind: Kind;
  term: string;
}
/** phrase terms: first word → [{words:[…], kind, term}] ; single capitalised words: exact text → kind */
const phrases = new Map<string, Phrase[]>();
const capitals = new Map<string, Kind>();
const anyCase = new Map<string, Kind>();
const LOWER_MIN = 6;
const ids = new Map<string, Kind>();
const allow = new Set((config?.publicCheck.allow ?? []).map(fold));
const allowed = (term: string): boolean => allow.has(fold(term));
function addPhrase(text: string, kind: Kind): void {
  const w = words(text);
  const first = w[0];
  if (first === undefined || w.length < 2 || w.join('').length < 7 || w.some((x) => x.length < 2) || allowed(w.join(' '))) return;
  let list = phrases.get(first);
  if (!list) phrases.set(first, (list = []));
  if (!list.some((p) => p.words.join(' ') === w.join(' '))) list.push({ words: w, kind, term: w.join(' ') });
}
function addCapital(word: unknown, kind: Kind): void {
  const w = String(word).trim();
  if (w.length < 4 || !/^\p{Lu}/u.test(w) || /\s/.test(w) || allowed(w)) return;
  const f = fold(w).replace(/[^a-z'’]/g, '');
  if (f.length < 4) return;
  if (!capitals.has(f)) capitals.set(f, kind);
  // a longer one is distinctive enough to look for in any case ("…?q=smithville" in a test, a lower-case id part)
  if (f.length >= LOWER_MIN && !anyCase.has(f)) anyCase.set(f, kind);
}
const TITLES = /^(dr|rev|capt|captain|judge|gov|governor|mrs|mr|miss|sgt|cpl|col|maj|lt|deacon|sir|dame)\.?$/i;
const SUFFIX = /^(jr|sr|ii|iii|iv|esq)\.?$/i;
function nameParts(raw: unknown): string[] {
  return String(raw).replace(/[“"‘'(\[][^”"’')\]]*[”"’')\]]/g, ' ').replace(/[^\p{L}\s'’-]/gu, ' ').split(/\s+/).filter((t) => t && !TITLES.test(t) && !SUFFIX.test(t));
}
// geography that is nobody's secret: countries, states and regions the gazetteer knows, and a few plain words
const GENERIC = new Set(['unknown', 'not recorded', 'england', 'germany', 'ireland', 'scotland', 'wales', 'america', 'united states', 'usa', 'europe', 'at sea', 'london']);
for (const n of Object.values(COUNTRY_NAME)) GENERIC.add(fold(n));
for (const regions of Object.values(REGION_NAME)) for (const n of Object.values(regions)) GENERIC.add(fold(n));
function addPlace(raw: unknown): void {
  if (/\b(unknown|rejected|never|not|none|unrecorded|uncertain|cremated|lost|claim)\b/i.test(String(raw ?? ''))) return;   // a remark, not a place
  const parts = String(raw ?? '').replace(/\([^)]*\)/g, ' ').split(/[,;/→]|\s+or\s+|\s+and\s+|\s+then\s+/).map((x) => x.replace(/^\s*(probably|possibly|perhaps|near|at|of|about|prob\.)\s+/i, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  parts.forEach((part, i) => {
    const f = fold(part).replace(/\b(co|county|twp|township|parish|city|borough)\b\.?/g, '').trim();
    if (f.length < 5 || GENERIC.has(f) || GENERIC.has(fold(part)) || /\d/.test(part)) return;
    // the town or burial ground (first part), and a county wherever it stands
    const county = /\b(co\.?|county)$/i.test(part);
    if (i > 0 && !county) return;
    const w = words(part.replace(/\b(Co\.?|County)$/i, ''));
    const only = w[0];
    if (only === undefined) return;
    if (w.length === 1) {
      if (!allowed(only)) addCapital(part.replace(/\s*\b(Co\.?|County)$/i, '').trim(), 'place');
    } else addPhrase(w.join(' '), 'place');
  });
}
for (const p of people) {
  for (const n of [p.name, ...(Array.isArray(p.aka) ? (p.aka as unknown[]) : [])]) {
    const t = nameParts(n ?? '');
    if (t.length >= 2) {
      addPhrase(t.join(' '), 'name');
      addPhrase(`${t[0]} ${t[t.length - 1]}`, 'name');
    }
    if (t.length >= 2) addCapital(t[t.length - 1], 'surname');
  }
  for (const pl of [p.born?.p, p.died?.p, p.buried?.p, p.lived, (p.loc ?? [])[0], (p.loc ?? [])[2]]) addPlace(pl);
  if (typeof p.id === 'string' && p.id.includes('-') && p.id.length >= 9 && !allowed(p.id)) ids.set(p.id, 'id');
}
if (config && configFile === join(REPO, 'family.config.json')) {
  for (const b of config.branches) {
    if (!allowed(b.id)) ids.set(b.id, 'id');
    for (const w of b.label.split(/[\s,&]+/)) addCapital(w, 'config');
  }
  for (const w of config.title.replace(/family history/i, '').split(/\s+(?:and|&)\s+|\s+/)) addCapital(w, 'config');
  for (const n of config.rootNames) addCapital(n, 'config');
}
// ---- one deployment ---------------------------------------------------------------------------------------
const deploy: Record<string, unknown> = existsSync(join(REPO, 'infra/config.json')) ? (JSON.parse(readFileSync(join(REPO, 'infra/config.json'), 'utf8')) as Record<string, unknown>) : {};
const literal = new Map<string, Kind>();
for (const d of [deploy.domainName, deploy.hostedZoneName]) if (typeof d === 'string' && d && !/(^|\.)example\.(org|com|net)$|\.test$/.test(d)) literal.set(d.toLowerCase(), 'domain');
const deployAccount = typeof deploy.account === 'string' || typeof deploy.account === 'number' ? String(deploy.account) : '';
if (/^\d{12}$/.test(deployAccount) && !/^(\d)\1{11}$|^123456789012$/.test(deployAccount)) literal.set(deployAccount, 'account');
for (const e of Array.isArray(deploy.adminEmails) ? (deploy.adminEmails as unknown[]) : []) if (typeof e === 'string' && e) literal.set(e.toLowerCase(), 'email');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const EMAIL_OK = /@(?:[a-z0-9-]+\.)*(?:example\.(?:org|com|net|test)|[a-z0-9-]+\.(?:test|example|invalid)|test|invalid|localhost|users\.noreply\.github\.com|noreply\.github\.com)$|^noreply@anthropic\.com$|^git@github\.com$/i;
const ACCOUNT = /(?<![\w.-])\d{12}(?![\w-])/g;
const FONT_LICENCE = /^services\/api\/assets\/card\/fonts\/[A-Za-z0-9]+-OFL\.txt$/;
const ACCOUNT_OK = /^(\d)\1{11}$|^123456789012$|^(?:19|20)\d{10}$/;
const ID = /[a-z0-9]+(?:-[a-z0-9]+)+/g;
const BINARY = /\.(jpe?g|png|gif|webp|avif|ico|pdf|woff2?|ttf|otf|zip|gz)$/i;
// data that is geography or dependency metadata, not prose: only the literal checks apply
const DATA_ONLY = /^(web\/geo\/.*\.json|package-lock\.json|.*\/package-lock\.json)$/;

// ---- scan ------------------------------------------------------------------------------------------------
interface Hit {
  file: string;
  line: number;
  kind: Kind;
  term: string;
}
const hits: Hit[] = [];
const counts: Partial<Record<Kind, number>> = {};
// Reference files (general public history and the like, listed under "publicCheck": {"reference": [...]} in the
// private config) are full of ordinary surnames and town names by nature: single words are not reported there.
// Full names, record ids, emails, account ids and secrets still are.
const reference = new Set(config?.publicCheck.reference ?? []);
const SINGLE_WORD: ReadonlySet<string> = new Set(['surname', 'place', 'config']);
function hit(file: string, line: number, kind: Kind, term: string): void {
  if (reference.has(file) && SINGLE_WORD.has(kind) && !/\s/.test(term.trim())) return;
  counts[kind] = (counts[kind] ?? 0) + 1;
  hits.push({ file, line, kind, term });
}
for (const file of files) {
  for (const [re, why] of FORBIDDEN) if (re.test(file)) hit(file, 0, 'path', why);
  const language = forbiddenLanguage(file);
  if (language) hit(file, 0, 'language', language);
  const abs = join(REPO, file);
  if (BINARY.test(file) || !existsSync(abs) || statSync(abs).size > 4 * 1024 * 1024) continue;
  const text = readFileSync(abs, 'utf8');
  if (text.includes('\u0000')) continue;
  const lines = text.split('\n');
  const dataOnly = DATA_ONLY.test(file);
  // this script and the example config describe the checks themselves
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i]!;
    const lower = L.toLowerCase();
    // of an account id, as of a secret, only the first six characters are printed
    for (const [term, kind] of literal) if (lower.includes(term)) hit(file, i + 1, kind, kind === 'account' ? mask(term) : term);
    // (a font's licence has to be kept as it is, its author's address included)
    if (!FONT_LICENCE.test(file)) for (const m of L.matchAll(EMAIL)) if (!EMAIL_OK.test(m[0]) && !literal.has(m[0].toLowerCase())) hit(file, i + 1, 'email', m[0]);
    const secrets = findSecrets(file, L);
    for (const s of secrets) hit(file, i + 1, 'secret', `${s.what} ${s.shown}`);
    // (the account id of an ARN was reported with it)
    if (!dataOnly) for (const m of L.matchAll(ACCOUNT)) if (!ACCOUNT_OK.test(m[0]) && !literal.has(m[0]) && !secrets.some((s) => s.account === m[0])) hit(file, i + 1, 'account', mask(m[0]));
    if (dataOnly || !people.length) continue;
    for (const m of L.matchAll(ID)) if (ids.has(m[0])) hit(file, i + 1, 'id', m[0]);
    // single capitalised words (surnames, one-word places, names from the config)
    const seen = new Set<string>();
    for (const m of L.matchAll(/\p{Lu}[\p{L}'’]{3,}/gu)) {
      const f = fold(m[0]);
      const kind = capitals.get(f);
      if (kind) {
        seen.add(f);
        hit(file, i + 1, kind, m[0]);
      }
    }
    // phrases (full names, places of several words), across the words of one line
    const w = words(L);
    for (let k = 0; k < w.length; k++) {
      const word = w[k]!;
      const kind = anyCase.get(word);
      if (kind && !seen.has(word)) {   // (the capitalised form was reported above)
        seen.add(word);
        hit(file, i + 1, kind, word);
      }
      const cands = phrases.get(word);
      if (!cands) continue;
      for (const c of cands) if (c.words.every((x, j) => w[k + j] === x)) hit(file, i + 1, c.kind, c.term);
    }
  }
}

// ---- report ------------------------------------------------------------------------------------------------
const private_ = people.length && peopleFile
  ? `${people.length} people from ${peopleFile.replace(REPO + '/', '')}`
  : 'no private record found (only paths, file types, account ids, email addresses and secrets were checked)';
if (!hits.length) {
  console.log(`check-public: ${files.length} files that git would commit, checked against ${private_}: nothing private found.`);
  process.exit(0);
}
if (flag('terms')) {
  // every distinct term once, with how often and where: the list to go through when tuning the private allow-list
  const t = new Map<string, { n: number; files: Set<string> }>();
  for (const h of hits) {
    const k = `${h.kind}\t${h.term}`;
    let e = t.get(k);
    if (!e) t.set(k, (e = { n: 0, files: new Set() }));
    e.n++;
    e.files.add(h.file);
  }
  for (const [k, e] of [...t].sort((a, b) => a[0].localeCompare(b[0]))) console.log(`${k}\t${e.n}\t${[...e.files].slice(0, 3).join(' ')}${e.files.size > 3 ? ' …' : ''}`);
  process.exit(1);
}
const byFile = new Map<string, Hit[]>();
for (const h of hits) {
  let list = byFile.get(h.file);
  if (!list) byFile.set(h.file, (list = []));
  list.push(h);
}
for (const [file, list] of byFile) {
  console.log(`${file}  (${list.length})`);
  const seen = new Set<string>();
  let shown = 0;
  for (const h of list) {
    const key = `${h.kind}:${h.term}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (shown++ >= PER_FILE) {
      console.log('    …');
      break;
    }
    console.log(`    ${h.line ? 'line ' + h.line + ': ' : ''}${h.kind}  ${h.term}`);
  }
}
console.log(`\ncheck-public: ${hits.length} hit(s) in ${byFile.size} of ${files.length} files (${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}); checked against ${private_}.`);
console.log('Remove or reword each one, or, for an ordinary word that happens to be a family surname or town, add it to "publicCheck": {"allow": []} in the private family config. Use --all to see every hit.');
process.exit(1);
