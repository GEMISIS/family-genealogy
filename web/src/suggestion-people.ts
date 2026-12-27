/* Everyone a suggestion names by id, as its card draws one (account.ts `A.suggestionBody` and `A.personLink`, and
   the dialog that changes it and sends it again): a page asks for them (`A.need`) before it draws the card. A story as
   it was drafted is not read here: the story pages' code draws it. Pure: suggestion-people.test.ts. */

const record = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const listOf = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export function suggestionPeople(s: object): string[] {
  const out = new Set<string>(), add = (id: unknown): void => { if (typeof id === 'string' && id) out.add(id); };
  const x = record(s), proposed = record(x.proposed);
  add(x.personId);
  add(x.wallId);
  /* a journey's travellers and whom a fact is about, as proposed and as the record has it now */
  for (const d of [proposed.journey, proposed.fact, x.replaces].map(record)) {
    listOf(d.people).forEach((p) => { add(record(p).id); });
    add(d.person);
    add(d.subject);
  }
  /* who an idea for a story is about */
  listOf(record(proposed.pitch).people).forEach(add);
  /* who a change to a life story names, in either wording */
  Object.keys(record(record(record(record(x.profile).lifeStory).refs).people)).forEach(add);
  return [...out];
}
