/* Citations in a chapter (stories/*.json; docs/spec.md "Citing sources in a chapter"): a chapter names the
   research's own sources, and the built chapter carries the record's numbers. Pure functions, called from
   tools/build.ts.

   In the text of a block: `[^<id>]` after what the source supports; for a whole block: `"src": [<id>, …]`.
   An id is the key the source has in a research file, or says which file it means:
     R1                              a key of the chapter's own branch: of findings.json, else of one of its passes
     pass4:R1                        that file of the chapter's branch
     linden-voss:L1                  another branch; linden-voss/pass4:L1 one file of it
     _family:F1, _supplements:V1     family papers, a hand-checked supplement
     old:12, or a number             a source of the first tree, or of the record
   findings.json goes first so that a later round which uses a key again cannot take a citation away from a chapter
   already written. A key that two passes give to different sources, and findings.json does not have, names neither:
   a wrong source is worse than none, so such a mark is dropped like an unknown one, and the report says what to
   write instead. */
import type { Story, StoryBlock } from './lib/types.ts';

/** The research files that list sources, each as "<folder of research/>/<name without .json>", with the number its
    every key was given. A key means something only in its own file. */
export type SourceFiles = ReadonlyMap<string, ReadonlyMap<string, number>>;

export interface CiteContext {
  files: SourceFiles;
  /** whether the record has a source of this number */
  has: (n: number) => boolean;
  log: (line: string) => void;
}

/** The record's number for a source as a chapter names it, or why there is none. `own` is the chapter's branch. */
export function findSource(id: string, own: string | undefined, { files, has }: Pick<CiteContext, 'files' | 'has'>): number | string {
  const number = /^(?:old:)?(\d+)$/.exec(id);
  if (number) return has(Number(number[1])) ? Number(number[1]) : 'no source of that number in the record';
  const inFolder = (dir: string): string[] => [...files.keys()].filter((f) => f.startsWith(dir + '/'));
  /* the one source `key` names in these files; a string when it names several; nothing when it names none */
  const pick = (among: string[], key: string): number | string | undefined => {
    const found = among.flatMap((f) => { const n = files.get(f)?.get(key); return n !== undefined && has(n) ? [{ f, n }] : []; });
    const first = found.find((x) => x.f.endsWith('/findings'));
    if (first) return first.n;
    if (new Set(found.map((x) => x.n)).size < 2) return found[0]?.n;
    return `more than one source has this key: write ${found.map((x) => `[^${own && x.f.startsWith(own + '/') ? x.f.slice(own.length + 1) : x.f}:${key}]`).join(' or ')}`;
  };
  /* (the whole id is tried as a key first: a key may hold a colon of its own) */
  const bare = own ? pick(inFolder(own), id) : undefined;
  if (bare !== undefined) return bare;
  const at = id.indexOf(':');
  if (at > 0) {
    const where = id.slice(0, at).replace(/\.json$/, ''), folder = inFolder(where);
    const named = pick(where.includes('/') ? [where] : folder.length ? folder : [`${own}/${where}`], id.slice(at + 1));
    if (named !== undefined) return named;
  }
  return own || at > 0 ? 'unknown source' : 'unknown source (the chapter names no "branch": write <branch>:<key>)';
}

/* the fields of a block whose words the site shows with their marks: `source` and `cite` say who a quote is from */
const WORDS = ['html', 'text', 'caption', 'cite', 'source'] as const;
/* blocks that show no words of their own, or only a title: a mark for the whole block has nowhere to go */
const NO_SRC = new Set(['h', 'heading', 'people', 'person', 'place', 'journey', 'timeline', 'map']);
/* a mark, or a backslash and what it takes, so that `\[^1]` stays words (as core/story-md.ts reads it) */
const MARK = /\\.|\[\^([^[\]\n]*)\]/g;

/** Writes the record's numbers into a chapter's blocks, in place, drops the citations that name no source (with a line
    in the report) and gives the numbers cited, each once. A chapter without citations is left exactly as it was. */
export function citeStory(story: Story, file: string, ctx: CiteContext): number[] {
  const cited = new Set<number>(), said = new Set<string>();
  const report = (line: string): void => { if (!said.has(line)) ctx.log(`stories/${file}: ${line}`); said.add(line); };
  const find = (id: string, written: string): number | undefined => {
    const n = findSource(id.trim(), story.branch, ctx);
    if (typeof n === 'string') { report(`${written} left out: ${n}`); return undefined; }
    cited.add(n);
    return n;
  };
  const block = (b: StoryBlock): void => {
    for (const field of WORDS) {
      const v = b[field];
      if (typeof v !== 'string' || !v.includes('[^')) continue;
      b[field] = v.replace(MARK, (all: string, id: string | undefined) => {
        if (id === undefined) return all;
        const n = find(id, all);
        return n === undefined ? '' : `[^${n}]`;
      });
    }
    const src = b.src, kind = String(b.t || b.type || 'p');
    if (src !== undefined && NO_SRC.has(kind)) { report(`"src" left out: a "${kind}" block shows no sources; cite in a paragraph, a quote or a picture`); delete b.src; }
    else if (src !== undefined && !Array.isArray(src)) { report('"src" left out: it must be a list, as in "src": ["R1"]'); delete b.src; }
    else if (src !== undefined) {
      /* numbers the record has are left exactly as written */
      if (src.every((x) => typeof x === 'number' && ctx.has(x))) for (const x of src) cited.add(x as number);
      else {
        const found = [...new Set((src as unknown[]).flatMap((x) => find(String(x), `"src" ${JSON.stringify(x)}`) ?? []))];
        if (found.length) b.src = found; else delete b.src;
      }
    }
    /* a quote of the typed form may hold its source's number beside the words */
    if (typeof b.n === 'number' && ctx.has(b.n)) cited.add(b.n);
    /* the dated lines of a small timeline cite line by line */
    if (Array.isArray(b.items)) for (const item of b.items as StoryBlock[]) if (item && typeof item === 'object') block(item);
  };
  for (const b of story.body || []) block(b);
  return [...cited];
}
