/**
 * One person's page as a signed-in relative sees it: what `GET /api/people/:id` answers, and what the
 * MCP tools read, so the two cannot show different things. Nothing an administrator has hidden is in it:
 * the record in memory is loaded without it, and the queries here leave it out.
 */
import { citationShown, hiddenFieldsOf } from '../db/hidden';
import type { AppDeps } from '../deps';
import { alternatesOf, associationsOf, namesOf } from './facts';
import { briefById, lifeStoryView } from './snapshot';
import { searchTally } from './searches';
import type { SessionUser } from './types';
import { wallBrief } from './walls';

export type PersonPage = NonNullable<Awaited<ReturnType<typeof personPage>>>;

/** Null when the person is not in the record. */
export async function personPage(deps: AppDeps, user: SessionUser, id: string) {
  const snap = await deps.tree.get();
  // the light record is in memory; the long texts and the timeline are read for this one person
  const detail = await deps.tree.person(id);
  if (!detail) return null;
  const [research, actions] = await Promise.all([deps.research.scope(id), deps.actions.forPerson(user, id)]);
  // actions: the open "Help wanted" steps that would settle something about this person (brief; the full step is at /api/actions/{id})
  const brief = actions.map((a) => ({ id: a.id, title: a.title, kind: a.kind, value: a.value, question: a.question ?? '', cost: a.cost ?? '', time: a.time ?? '', who: a.who ?? '', status: a.state.status }));
  // wall: when this person is an end of line, the short form of their file (the whole of it is at /api/walls/{id})
  const w = snap.wallById.get(id);
  // searches: where they were looked for in vain, on the site and in that file together (core/searches.ts)
  const searches = (await deps.searches.of(user, id)) ?? { ready: false, searches: [] };
  const wall = w ? { ...wallBrief(w), ...searchTally(searches.searches), verdict_why: w.verdict_why ?? '', not_yet: (w.not_yet ?? []).slice(0, 5) } : null;
  // each picture with where this person is in it, when somebody has marked that; and the chapters they appear in
  const media = detail.media.map((m) => {
    const tag = snap.tags.get(m.id)?.find((t) => t.personId === id);
    return tag && (tag.region || tag.label) ? { ...m, tag: { region: tag.region, label: tag.label } } : m;
  });
  // the names the person goes by, the rival values on record for their facts, and other ties to people
  const [names, rivals, associations] = await Promise.all([namesOf(deps.db, snap, id), alternatesOf(deps.db, snap, id), associationsOf(deps.db, snap, id)]);
  // the value the record keeps, where the rival was recorded without it and the field is one the record has
  const kept: Record<string, string | undefined> = { birth_date: detail.person.born?.d, birth_place: detail.person.born?.p, death_date: detail.person.died?.d, death_place: detail.person.died?.p, burial_place: detail.person.buried?.p, name: detail.person.name };
  const alternates = rivals.map((a) => (a.preferred === '' && kept[a.field] ? { ...a, preferred: kept[a.field] as string } : a));
  const stories = (snap.storiesOf.get(id) ?? []).map((slug) => snap.storyBySlug.get(slug)).filter((s) => s !== undefined).map((s) => ({ slug: s.slug, title: s.title, kicker: s.kicker ?? '' }));
  // About, in the person's or the family's own words (who wrote it), and the sources cited for one field (born, name…)
  const own = (await deps.db.query<{ about: string | null; about_by: string | null }>('SELECT about, about_by FROM fh.person WHERE id = $1', [id]))[0];
  const hidden = await hiddenFieldsOf(deps.db, id);
  const writer = own?.about && own.about_by ? ((await deps.db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [own.about_by]))[0]?.person_id ?? null) : null;
  const about = own?.about && !hidden.has('about') ? { text: own.about, by: writer ? briefById(snap, writer) : null, own: writer === id } : null;
  const fieldSources: Record<string, number[]> = {};
  for (const c of await deps.db.query<{ field: string; source_id: string }>('SELECT c.field, c.source_id FROM fh.citation c JOIN fh.source s ON s.id = c.source_id WHERE c.person_id = $1 AND c.field IS NOT NULL AND s.hidden_at IS NULL ORDER BY c.position', [id])) {
    const n = Number(c.source_id.slice(1));
    if (snap.sourceByN.has(n) && citationShown(hidden, c.field)) (fieldSources[c.field] ??= []).push(n);
  }
  // the sources the field citations and the lines and names added on the site cite, beside those of the record (one fetch for the page);
  // `field`: what each is hidden with (db/hidden.ts lineField)
  const siteCited = (
    await deps.db.query<{ source_id: string; field: string | null }>(
      `SELECT c.source_id, CASE WHEN e.origin = 'milestone' THEN NULL WHEN e.kind = 'residence' THEN 'lived' ELSE 'timeline' END AS field FROM fh.citation c JOIN fh.event e ON e.id = c.event_id
        WHERE e.person_id = $1 AND e.hidden_at IS NULL AND (e.origin IN ('self', 'site') OR (e.origin = 'milestone' AND e.import_hash IS NULL))
       UNION SELECT c.source_id, NULL FROM fh.citation c JOIN fh.occupation o ON o.id = c.occupation_id WHERE o.person_id = $1 AND o.hidden_at IS NULL AND o.origin = 'site'
       UNION SELECT source_id, 'aka' FROM fh.person_name WHERE person_id = $1 AND origin <> 'record' AND source_id IS NOT NULL`,
      [id],
    )
  ).filter((c) => c.field === null || !hidden.has(c.field));
  // what the life story points at, for drawing it; the sources it marks are among the page's too
  const lifeStory = detail.person.narrative ? lifeStoryView(snap, detail.person.narrative) : undefined;
  const have = new Set(detail.sources.map((x) => x.n));
  const sources = [...detail.sources];
  for (const n of [...Object.values(fieldSources).flat(), ...siteCited.map((c) => Number(c.source_id.slice(1))), ...(lifeStory?.sources ?? []).map((x) => x.n)]) {
    const src = snap.sourceByN.get(n);
    if (src && !have.has(src.n)) {
      have.add(src.n);
      sources.push(src);
    }
  }
  return { ...detail, ...(lifeStory ? { lifeStory } : {}), sources, media, stories, names, alternates, associations, about, fieldSources, research: research ?? { open: false, reason: 'closed' as const }, actions: brief, searches, wall };
}
