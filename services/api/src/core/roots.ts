/**
 * The root of a record that grew on the site (docs/spec.md, "Research scope and consent").
 *
 * The direct lines, always open for research, are the ancestors of the root people: those of generation 0. An imported
 * record says who they are (`rootIds` in the family's configuration). One that began with nobody has none, so nobody's
 * ancestors would be on a direct line, and the owner's own assistant would be refused at their own parents. So the first
 * administrator to say "this is me" in a record without a root becomes its root.
 *
 * It is written down once, in the person's row, and not worked out from who is an administrator today: somebody made an
 * administrator later has not opened their branch by it (that is what research consent is for), and the root stays when
 * the owner hands the site on. A record that has a root, hidden or not, is left as it is.
 */
import { bumpTreeVersion } from '../db/sync';
import type { Queryable } from '../db/types';

/** Inside the caller's transaction, once an administrator's person is settled. True when that person became the root. */
export async function plantRoot(q: Queryable, personId: string, nowIso: string): Promise<boolean> {
  if ((await q.query('SELECT 1 FROM fh.person WHERE generation = 0 LIMIT 1')).length) return false;
  if (!(await q.execute('UPDATE fh.person SET generation = 0, updated_at = $2 WHERE id = $1 AND hidden_at IS NULL', [personId, nowIso]))) return false;
  await bumpTreeVersion(q, nowIso);
  return true;
}
