/* Whether a record grew on the site. Nothing here may touch `window` or `document`: the API reads it too
   (services/api/src/core/viewer.ts), and grown.test.ts under node. */

/** An imported record's description says when it was built (`meta.built`); one that began empty has no such date, and
    everybody in it was entered here by the family. Its pages say so when they have nothing to show yet, and Home's tree
    draws whoever was entered on somebody's word ("probable") beside the documented. */
export function grownOnSite(meta: { built?: unknown } | null | undefined): boolean { return !(meta && meta.built); }

/** What a new record's owner does next, on Home: shown while the family is small. */
export const SMALL_TREE = 12;
export interface NextStep { id: 'parents' | 'family' | 'yourself' | 'invite'; done: boolean }
export function nextSteps(t: { parents: number; partners: number; children: number; birthplace: boolean; people: number }): NextStep[] | null {
  if (t.people > SMALL_TREE) return null;
  return [
    { id: 'parents', done: t.parents >= 2 },
    { id: 'family', done: t.partners + t.children > 0 },
    { id: 'yourself', done: t.birthplace },
    { id: 'invite', done: false },
  ];
}
