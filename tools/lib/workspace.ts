/* Where the data is and whose family it is.

   The tools in this folder are the import and build pipeline. They hold no family data: they read a
   WORKSPACE (a folder of research files, stories, photographs and an archive of saved sources, and the
   built site under <workspace>/site) and a FAMILY CONFIG (the title, the people at the root of the tree,
   the list of branches and a few other choices; family.config.example.json describes every field).

   Workspace:  --workspace <dir>  |  FH_WORKSPACE  |  <repo>/family-history when it exists  |  <repo>/sample
   Config:     --config <file>    |  FH_CONFIG     |  <workspace>/family.config.json        |  <repo>/family.config.json */
import fs from 'node:fs';
import path from 'node:path';

export const REPO = path.resolve(import.meta.dirname, '..', '..');

export type Side = 'p' | 'm' | 'r';

export interface Branch {
  id: string;
  label: string;
  side: Side;
}

/** One of the family's own villages for the gazetteer (tools/places.ts, `configure`). */
export interface ConfigTown {
  names: string[];
  cc: string;
  rg?: string;
  sub?: string;
}

/** A picture that came with the first tree (tools/photos.ts). */
export interface BasePhoto {
  id: string;
  src: string;
  people: string[];
  kind: string;
  caption: string;
  year?: string;
  credit?: string;
  page_url?: string;
  rights?: string;
  avatarFor?: string;
  precropped?: boolean;
  hidden?: boolean;
}

/** family.config.json with every optional field filled in. */
export interface FamilyConfig {
  file: string;
  title: string;
  /** The one name the header and the home page show (for example one surname); empty: the app shortens the title itself. */
  shortName: string;
  rootIds: string[];
  rootNames: string[];
  rootParents: { father: string; mother: string };
  minors: string[];
  living: string[];
  branches: Branch[];
  defaultBranch: string;
  branchOf: Record<string, string>;
  owner: Record<string, unknown>;
  firstTree: { side: Record<string, Side>; branch: Record<string, string> };
  names: { male: string[]; female: string[] };
  home: { states: string[] };
  places: { bareTowns: Record<string, string>; specialTowns: Record<string, Record<string, string>>; towns: ConfigTown[] };
  basePhotos: BasePhoto[];
  packets: Record<string, string[]>;
  publicCheck: { allow: string[]; reference: string[] };
}

export interface Workspace {
  repo: string;
  workspace: string;
  web: string;
  site: string;
  configFile: string | null;
  config: FamilyConfig;
}

/** The value after `--name` on the command line, or null. */
export function arg(name: string, argv: readonly string[] = process.argv.slice(2)): string | null {
  const i = argv.indexOf('--' + name);
  const value = i >= 0 ? argv[i + 1] : undefined;
  return value !== undefined ? value : null;
}

export function workspaceDir(argv?: readonly string[]): string {
  const given = arg('workspace', argv) || process.env.FH_WORKSPACE;
  if (given) return path.resolve(given);
  const own = path.join(REPO, 'family-history');
  return fs.existsSync(path.join(own, 'research')) ? own : path.join(REPO, 'sample');
}

export function configFile(workspace: string, argv?: readonly string[]): string | null {
  const given = arg('config', argv) || process.env.FH_CONFIG;
  if (given) return path.resolve(given);
  for (const f of [path.join(workspace, 'family.config.json'), path.join(REPO, 'family.config.json')]) if (fs.existsSync(f)) return f;
  return null;
}

type Json = Record<string, unknown>;
const list = <T = string>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = <T = Json>(v: unknown): T => (v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : ({} as T));
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The config with every optional field filled in. Throws with a plain message when it cannot be used. */
export function loadConfig(file: string | null): FamilyConfig {
  if (!file) throw new Error('No family config found. Copy family.config.example.json to family.config.json (or pass --config).');
  let c: Json;
  try {
    c = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!list(c.rootIds).length) throw new Error(`${file}: "rootIds" must name at least one person at the root of the tree`);
  const branches = list<Partial<Branch> | null>(c.branches);
  if (!branches.length) throw new Error(`${file}: "branches" must list at least one branch ({id, label, side})`);
  for (const b of branches) {
    if (!b || !/^[a-z0-9][a-z0-9-]*$/.test(b.id || '') || !b.label || !/^[pmr]$/.test(b.side || '')) {
      throw new Error(`${file}: every branch needs an id (lower case, digits, hyphens), a label and a side ("p" or "m")`);
    }
  }
  const valid = branches as Branch[];
  const rootParents = obj(c.rootParents), firstTree = obj(c.firstTree), names = obj(c.names), places = obj(c.places);
  return {
    file,
    title: text(c.title) || 'Family history',
    shortName: text(c.shortName).trim(),
    rootIds: list(c.rootIds),
    rootNames: list(c.rootNames),
    rootParents: { father: text(rootParents.father), mother: text(rootParents.mother) },
    minors: list(c.minors),
    living: list(c.living),
    branches: valid.map((b) => ({ id: b.id, label: b.label, side: b.side })),
    defaultBranch: text(c.defaultBranch) || valid[0]!.id,
    branchOf: obj<Record<string, string>>(c.branchOf),
    owner: obj(c.owner),
    firstTree: { side: obj<Record<string, Side>>(firstTree.side), branch: obj<Record<string, string>>(firstTree.branch) },
    names: { male: list(names.male), female: list(names.female) },
    home: { states: list(obj(c.home).states) },
    places: {
      bareTowns: obj<Record<string, string>>(places.bareTowns),
      specialTowns: obj<Record<string, Record<string, string>>>(places.specialTowns),
      towns: list<ConfigTown>(places.towns),
    },
    basePhotos: list<BasePhoto>(c.basePhotos),
    packets: obj<Record<string, string[]>>(c.packets),
    publicCheck: { allow: list(obj(c.publicCheck).allow), reference: list(obj(c.publicCheck).reference) },
  };
}

/** Everything a tool needs to know about where it is working. */
export function resolve(argv?: readonly string[]): Workspace {
  const workspace = workspaceDir(argv), file = configFile(workspace, argv);
  return { repo: REPO, workspace, web: path.join(REPO, 'web'), site: path.join(workspace, 'site'), configFile: file, config: loadConfig(file) };
}
