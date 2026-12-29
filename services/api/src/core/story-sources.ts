/**
 * The sources that come with a story: what its writer rests it on that the record may not have yet.
 *
 * What is sent wherever a story is (`POST /api/stories`, `PUT /api/stories/:slug`, `POST
 * /api/suggestions`, the assistants' tools): `sources: [{ref?, title, url?, citation?, quote?}]`. A
 * source with a `ref` is marked in the text by `[^ref]`, where one of the record is `[^12]`.
 *
 * `[^ref]` is only how a draft says it. Publishing makes every listed source a source of the record, in
 * the transaction that writes the story (`planStorySources`, from db/story-writer.ts): the record's own
 * when it has it already, else a new one. Each mark is rewritten to the number, and a source without a
 * mark becomes one the story draws on as a whole (fh.story.general_sources). So a published story never
 * holds a `[^ref]`, and publishing the same sources again adds nothing.
 *
 * A member's or an assistant's draft waits with its marks and its sources as they were sent
 * (`fh.suggestion.sources`); turned down or withdrawn, nothing of them joins the record.
 */
import { JOURNEY_SOURCE_BASE as SITE_SOURCE_BASE, SOURCE_SPEC } from '../db/importer';
import { sourceIdOf, sourceRow } from '../db/records';
import type { Plan } from '../db/sync';
import { selectIn } from '../db/sync';
import type { Queryable } from '../db/types';
import { planCopyNote } from './audit';
import type { SourceHow } from './cited';
import { READ_AS_STORED, shownHow } from './cited';
import { numberKeys, storyMdRefs } from './story-md';
import type { SuggestionSource } from './suggestions';
import type { Source } from './types';

/** A source of a waiting draft, as whoever reads the draft is shown it. */
export type NewSource = Pick<SuggestionSource, 'ref' | 'title' | 'url' | 'citation'> & SourceHow;

export const newSourcesOf = (sources: readonly SuggestionSource[]): NewSource[] =>
  sources.map(({ ref, title, url, citation, ...how }) => ({ ...(ref ? { ref } : {}), title, ...(url ? { url } : {}), ...(citation ? { citation } : {}), ...shownHow(how) }));

/** An address as two are compared: spelt as a browser spells it, without its fragment and the slashes at its end. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url.trim());
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return url.trim().replace(/#.*$/s, '').replace(/\/+$/, '');
  }
}

const fold = (s: string | null | undefined): string => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

interface Known {
  number: number;
  title: string;
  url: string;
  says?: string;
}
export interface KnownSources {
  find(s: SuggestionSource): Promise<number | null>;
  add(s: Known): void;
}

/**
 * Finds the record's source that a listed one is: the same address (of several, the one spelt the same,
 * then the one of the same title, then the first), else the same title and citation. Two that have no
 * citation are the same by title alone only when neither has an address.
 */
export async function knownSources(q: Queryable): Promise<KnownSources> {
  const byUrl = new Map<string, Known[]>();
  const byTitle = new Map<string, Known[]>();
  const push = (map: Map<string, Known[]>, key: string, s: Known) => map.set(key, [...(map.get(key) ?? []), s]);
  const add = (s: Known) => {
    if (s.url) push(byUrl, urlKey(s.url), s);
    push(byTitle, fold(s.title), s);
  };
  for (const r of await q.query<{ number: number; title: string; url: string | null }>('SELECT number, title, url FROM fh.source WHERE hidden_at IS NULL ORDER BY number')) add({ number: Number(r.number), title: r.title, url: r.url ?? '' });
  return {
    add,
    async find(s) {
      const there = s.url ? (byUrl.get(urlKey(s.url)) ?? []) : [];
      if (there.length) {
        const titled = (x: Known) => fold(x.title) === fold(s.title);
        return (there.find((x) => x.url === s.url && titled(x)) ?? there.find((x) => x.url === s.url) ?? there.find(titled) ?? (there[0] as Known)).number;
      }
      const same = byTitle.get(fold(s.title)) ?? [];
      const unread = same.filter((x) => x.says === undefined);
      if (unread.length) {
        const says = new Map((await selectIn<{ number: number; says: string | null }>(q, 'SELECT number, says FROM fh.source', 'number', unread.map((x) => x.number))).map((r) => [Number(r.number), r.says ?? '']));
        for (const x of unread) x.says = says.get(x.number) ?? '';
      }
      return same.find((x) => fold(x.says) === fold(s.citation) && (s.citation || (!s.url && !x.url)))?.number ?? null;
    },
  };
}

/** Whether publishing would tie a source to the story that it does not mark or draw on already. */
export async function bringsSources(q: Queryable, sent: readonly SuggestionSource[], story: { markdown: string; generalSources?: number[] }): Promise<boolean> {
  if (!sent.length) return false;
  const has = new Set([...storyMdRefs(story.markdown).sources, ...(story.generalSources ?? [])]);
  const { find } = await knownSources(q);
  for (const s of sent) {
    const n = s.n ?? (await find(s));
    if (n === null || !has.has(n)) return true;
  }
  return false;
}

/**
 * Plans the sources of a story that is being published, inside its transaction: `markdown` with every
 * mark a number, and the numbers of all the listed sources, in order. New ones are numbered above every
 * other, from the site's range, and logged with the story and its author.
 */
export async function planStorySources(q: Queryable, plan: Plan, markdown: string, sent: readonly SuggestionSource[], about: { slug: string; authorId: string; suggestionId: string | null; at: string }): Promise<{ markdown: string; numbers: number[] }> {
  if (!sent.length) return { markdown, numbers: [] };
  const known = await knownSources(q);
  const byRef = new Map<string, number>();
  const numbers: number[] = [];
  let last: number | null = null;
  for (const s of sent) {
    let n = s.n ?? (await known.find(s));
    if (n === null) {
      last ??= Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0));
      n = ++last;
      const source: Source = { n, title: s.title, url: s.url ?? '', kind: s.told ? 'family-statement' : 'other', checked: s.told ? 'statement' : 'suggested', from: 'site', ...((s.citation ?? s.says) ? { says: s.citation ?? s.says } : {}), ...(s.quote ? { quote: s.quote } : {}) };
      plan.insert(SOURCE_SPEC, sourceRow(source, () => false), { position: n, ...(s.read ? { read_as: READ_AS_STORED[s.read] } : {}), ...(s.told ? { access: 'private' } : {}) });
      plan.log({ table: 'source', rowId: sourceIdOf(n), action: 'create', before: null, after: source, suggestionId: about.suggestionId, detail: { story: about.slug, author: about.authorId } });
      // (a story is published by an administrator, whoever wrote it)
      await planCopyNote(q, plan, source, { accountId: about.authorId, at: about.at, byAdmin: true, suggestionId: about.suggestionId });
      // listed twice, it is still one source
      known.add({ number: n, title: s.title, url: s.url ?? '', says: s.citation ?? '' });
    }
    if (s.ref) byRef.set(s.ref, n);
    if (!numbers.includes(n)) numbers.push(n);
  }
  return { markdown: numberKeys(markdown, byRef), numbers };
}
