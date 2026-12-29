/**
 * Whether a change says that someone has died whom the record does not have as dead (owner's rule 7: such a report,
 * and all that is sent with it, is for administrators only; the person it is about, and whoever answers for them, is
 * never asked, shown or emailed it). One reading for every kind of change: a death can be told by a field, by how a
 * marriage ended, by a line of a life, by a service record or by a battle.
 *
 * Text written for a reader (a life story, the evidence, a caption, a journey's note, the note of a change) is not
 * judged. A line, a fate or an outcome is, by its words: taken for a report by mistake, it is an administrator who
 * answers instead of the person.
 */
import { partnershipIdOf } from '../db/records';
import type { Queryable, Row } from '../db/types';
import type { ProfileOp } from './profile-changes';
import { isPlainObject } from './validate';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (isPlainObject(v) ? v : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
// ("unknown" counts: a date of death that is not known is still a death)
const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

const DIED = /\b(?:died|dies|dying|deaths?|dead|deceased|passed (?:away|on)|killed|buried|burial|cremat(?:ed|ion)|interred|interment|funeral|obituary|memorial service|post-?mortem|inquest|widow(?:ed|er)?)\b/i;
/** The same said of someone in a longer text: a sentence that begins with it. */
const SENTENCE = /(?:^|[.;:!?\n]\s*)(?:(?:he|she|they|[\p{Lu}][\p{L}'’-]+)\s+)?(?:has\s+|was\s+|were\s+)?(?:died|passed away|killed|buried|cremated|interred|(?:death|burial|funeral|obituary)\b)/iu;
/** Kinds of event that are one, under whatever name a line is given. */
const DEATH_KINDS: ReadonlySet<string> = new Set(['death', 'burial', 'funeral', 'obituary', 'cremation', 'probate']);
/** How a service or a battle ends for someone who did not come back. */
const FATAL: ReadonlySet<string> = new Set(['died', 'killed', 'died-of-disease']);

const lineSays = (item: Obj): boolean => DEATH_KINDS.has(text(item.kind)) || (item.type !== 'home' && item.type !== 'work' && (DIED.test(text(item.title)) || DIED.test(text(item.outcome)))) || SENTENCE.test(text(item.text ?? item.note));
const serviceSays = (s: Obj): boolean => FATAL.has(text(s.endedAs ?? s.ended_as)) || DIED.test(text(s.ended ?? s.ended_text)) || DIED.test(text(s.fate));
const battleSays = (b: Obj): boolean => FATAL.has(text(b.outcome)) || SENTENCE.test(text(b.note));
const fieldsSay = (f: Obj): boolean => ('living' in f && f.living !== true) || [f.died, f.buried].some((x) => ['d', 'p', 'u'].some((k) => present(obj(x)[k])));

/** Whom each kind of change can say it of: the page's person, one of the two of a marriage, or nobody. (A new kind has to be given its answer here.) */
const SAYS: Record<ProfileOp['op'], ((op: Obj) => 'page' | 'pair' | null) | null> = {
  fields: (op) => (fieldsSay(obj(op.fields)) ? 'page' : null),
  'life-add': (op) => (lineSays(obj(op.item)) ? 'page' : null),
  'life-edit': (op) => (lineSays(obj(op.item)) ? 'page' : null),
  'service-edit': (op) => (serviceSays(obj(op.service)) ? 'page' : null),
  'battle-edit': (op) => (battleSays(obj(op.battle)) ? 'page' : null),
  // (a new partner said to have died is who it is about, and is on no page yet)
  'connection-add': (op) => (op.relation === 'partner' && obj(op.end).reason === 'death' && !present(obj(obj(op.other).newPerson).died) ? 'pair' : null),
  'connection-edit': (op) => (op.relation === 'partner' && present(op.end) ? 'pair' : null),
  // what goes says nothing of anyone's death, nor does someone new, a name, a picture, or a text
  'person-add': null, 'name-add': null, 'name-remove': null, 'life-remove': null, 'connection-remove': null, portrait: null,
  'paragraph-add': null, 'paragraph-edit': null, 'paragraph-remove': null,
  'journey-edit': null, 'journey-leave': null, 'journey-remove': null, 'picture-add': null, 'picture-edit': null, 'picture-untag': null, 'picture-remove': null, 'service-remove': null, 'battle-remove': null,
};

/** Every kind of change to a page there is (the table above has an entry for each, or it does not compile). */
export const PROFILE_OPS = Object.keys(SAYS) as ProfileOp['op'][];

/** Whether a structured record (core/facts.ts) says that the person it is about has died. */
export function recordSaysDied(fact: unknown): boolean {
  const f = obj(fact);
  switch (f.type) {
    case 'milestone':
    case 'occupation':
      return lineSays({ ...f, type: f.type === 'occupation' ? 'work' : 'event', text: f.text ?? f.note });
    case 'service':
      return serviceSays(f);
    case 'service-battle':
      return battleSays(f);
    case 'alternate':
      return /^(?:death|died|burial|buried)/.test(text(f.field));
    default:
      return false;
  }
}

/** "Funeral of her brother": a line about somebody else's death, not about the person whose life it is in. */
const OF_ANOTHER = /\b(?:deaths?|burials?|funerals?|obituary|inquest|cremation|memorial service)\s+(?:of|for)\s/i;

/**
 * Whom a member's own hand would make out to be dead although they have an account here: that is an administrator's to
 * record, and is refused (the rest of what a member says of a death applies like any change). Null: nobody.
 * Of a marriage that ended by a death, either of the two may be meant: it is refused when both have an account.
 */
export async function holderSaidDead(q: Queryable, personId: string, op: unknown, self: string | null): Promise<string | null> {
  const change = obj(op);
  const ids = await deathsReported(q, personId, op);
  if (!ids.length) return null;
  if (change.op !== 'fields' && ids.length === 1) {
    const item = obj(change.item);
    // what a member writes down of their own life says nothing of the kind about them
    if (ids[0] === self || OF_ANOTHER.test(`${text(item.title)} ${text(item.text)}`)) return null;
  }
  // (one's own grave is a plan)
  const f = obj(change.fields);
  if (ids[0] === self && change.op === 'fields' && !present(obj(f.died).d) && !present(obj(f.died).p) && f.living !== false) return null;
  for (const id of ids) if (!(await q.query('SELECT 1 FROM fh.account WHERE person_id = $1', [id])).length) return null;
  return ids.find((id) => id !== self) ?? ids[0];
}

interface Life {
  /** A date, a year or a place of death is on record. */
  died: boolean;
  /** Said to be living, or somebody who could be asked: with an account, or a child. */
  living: boolean;
}
async function lifeOf(q: Queryable, id: string): Promise<Life> {
  const r = (await q.query<Row>('SELECT is_living, is_minor, death_date, death_year, death_place, EXISTS (SELECT 1 FROM fh.account a WHERE a.person_id = p.id) AS account FROM fh.person p WHERE id = $1', [id]))[0];
  const died = !!r && [r.death_date, r.death_year, r.death_place].some(present);
  return { died, living: r?.is_living === true || (!!r && !died && (r.is_minor === true || r.account === true)) };
}
/** Whether a death of this person would be news: they are living as far as the record knows. */
export const isLiving = async (q: Queryable, id: string): Promise<boolean> => (await lifeOf(q, id)).living;

/** Whose death a change to `personId`'s page reports: people the record does not have as dead (of a marriage ended by a death, either of the two). Empty: it reports none. */
export async function deathsReported(q: Queryable, personId: string, op: unknown): Promise<string[]> {
  const change = obj(op);
  const says = SAYS[change.op as ProfileOp['op']]?.(change) ?? null;
  if (says === null) return [];
  if (says === 'page') return (await isLiving(q, personId)) ? [personId] : [];
  const other = change.op === 'connection-edit' ? change.otherId : obj(change.other).personId;
  const end = obj(change.end);
  if (typeof other === 'string' && end.reason !== 'death') {
    // a date given to an end that is a death already
    if ('reason' in end || !(present(end.d) || present(end.p))) return [];
    if ((await q.query<Row>('SELECT end_reason FROM fh.partnership WHERE id = $1', [partnershipIdOf(personId, other)]))[0]?.end_reason !== 'death') return [];
  }
  const pair = await Promise.all([personId, ...(typeof other === 'string' ? [other] : [])].map(async (id) => ({ id, ...(await lifeOf(q, id)) })));
  // one of them is on record as dead: that is the death it speaks of
  return pair.some((p) => p.died && !p.living) || !pair.some((p) => p.living) ? [] : pair.filter((p) => !p.died || p.living).map((p) => p.id);
}
