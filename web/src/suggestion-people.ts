/* Everyone some suggestions (or pieces of a review) name by id, each once, as their cards draw them: whom each is about,
   and whom it names inside. One function for the member's own list (account.ts), the reports on an end of line and on a
   help-wanted action (walls.ts, actions.ts), the setup, and the administrators' queue and reviews (admin-names.ts):
   each asks for them before it draws a card. A story as it was drafted is not read here: the story pages' code says
   what it needs (stories.ts `needDrafts`). Pure: suggestion-people.test.ts. */
import { parseStory, storyRefs } from './story-md.ts';

const record = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const listOf = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export function peopleNamed(list: readonly object[]): string[] {
  const out = new Set<string>(), add = (id: unknown): void => { if (typeof id === 'string' && id) out.add(id); };
  const links = (side: unknown): void => { const t = record(side).narrative; if (typeof t === 'string') storyRefs(parseStory(t)).people.forEach(add); };
  const look = (x: Record<string, unknown>): void => {
    add(x.personId);
    add(x.wallId);
    /* a change to a life story: the links of both sides, and whoever a new picture is said to show */
    const story = record(x.lifeStory);
    links(x.before); links(x.after);
    listOf(story.blocks).forEach((b) => { links({ narrative: record(b).before }); links({ narrative: record(b).after }); });
    Object.keys(record(record(story.refs).people)).forEach(add);
    listOf(story.newPictures).forEach((p) => { listOf(record(p).people).forEach(add); });
    /* a journey's travellers and whom a fact is about, as proposed and as the record has it now (a piece of a review
       carries what is proposed as `after`) */
    const proposed = record(x.proposed ?? x.after);
    for (const d of [proposed.journey, proposed.fact, x.replaces].map(record)) {
      listOf(d.people).forEach((p) => { add(record(p).id); });
      add(d.person);
      add(d.subject);
    }
    /* who an idea for a story is about */
    listOf(record(proposed.pitch).people).forEach(add);
    if (x.profile) look(record(x.profile));
  };
  list.forEach((x) => { look(record(x)); });
  return [...out];
}
