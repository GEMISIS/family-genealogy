/**
 * Adding oneself to the tree through a relative (core/setup.ts, rule (c)): the search for the relative, the question about
 * the parent in between, and the one transaction that makes the person and links the account.
 *
 * The search is no way to read the tree. It wants a first name and a surname, shows at most three people (name, years of
 * birth and death, parents' names), never a child or anybody hidden, and is allowed a few times a day. What it hands out
 * are its own handles (`IDKIN#<account>`): good for a quarter of an hour, for one choice, and for nothing else. "This is
 * me" reads another key (`IDFIND#`), so no handle of one is ever taken by the other. Choosing a relative shows, of their
 * family, the names that the question about the parent in between needs, and is kept for an hour (`IDKINSET#`).
 *
 * Naming a relative gives no rights over their page: nothing here writes to it, and what a self-confirmed account may do
 * is decided by its link alone (core/profile-changes.ts `authority`, core/profile-approvals.ts).
 */
import { randomBytes } from 'node:crypto';
import { splitName, yearIn } from '../db/records';
import type { Db } from '../db/types';
import { isDuplicate, sqlState } from '../db/types';
import { PARTNERSHIP_SPEC, planPeople } from '../db/people-writer';
import { partnershipIdOf } from '../db/records';
import { Plan } from '../db/sync';
import type { KV, KVItem } from '../ports';
import { writeAudit } from './audit';
import type { Join, JoinRelation } from './join';
import { JOIN_RELATIONS } from './join';
import { hasJoined, mark } from './joined';
import type { Profile } from './profile';
import { allowToday } from './rate';
import type { Candidate, PersonCard, SetupStatus } from './setup';
import { SetupError, firstNear, fullName, maybeNamed, nameScore, parentFits, saidNo, words } from './setup';
import type { Snapshot, TreeService } from './snapshot';
import { otherNames } from './snapshot';
import { newPersonId, planGivenParts } from './tag-people';
import type { Person, SessionUser } from './types';
import { asText, isPlainObject } from './validate';
import { answerRequests, keepClaim, settleOn } from './waiting';

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new SetupError(status, code, message, extra);
};

/** Searches for a relative one account may make in a day. */
export const RELATIVE_SEARCHES_PER_DAY = 6;
/** How often a day the last form may be sent: each time it may show who has the same name. */
export const JOIN_TRIES_PER_DAY = 10;
export const MAX_RELATIVES = 3;
const SEARCH_TTL_SECONDS = 900;
const CHOICE_TTL_SECONDS = 3600;
/** No list of children, or of brothers and sisters, is longer than this. */
const MAX_BETWEEN = 40;
/** How long ago, at most, a relative of somebody living was born. Whoever is further back is not offered. */
const OLDEST: Record<JoinRelation, number> = { spouse: 125, parent: 190, 'uncle-aunt': 190, grandparent: 260 };
const OLDEST_MEMBER = 120;
/** The youngest a parent is taken to be. */
const YOUNGEST_PARENT = 12;

/** What is shown of a relative: the card of "Is this you?", with the year they died. */
export interface RelativeCard extends PersonCard {
  deathYear: number | null;
  /** They have died, whether or not the year is on record. */
  died: boolean;
}
export interface RelativeFound extends RelativeCard {
  /** An opaque handle for `chooseRelative`, for this account only. Never a person id, and never taken by `claim`. */
  ref: string;
}
export interface RelativeChosen {
  /** Sent back with the last form: what was chosen is kept on the server. */
  choice: string;
  relation: JoinRelation;
  relative: RelativeCard;
  /** With a grandparent, an uncle or an aunt: who may be the parent in between. `of`: whose brother or sister, or child, they are. */
  parents: { ref: string; name: string; birthYear: number | null; deathYear: number | null; of: string }[];
  /** With an uncle or an aunt: the two or more people whose brother or sister a parent who is not listed may be. */
  sides: { ref: string; name: string }[];
}

interface Found extends KVItem {
  relation: JoinRelation;
  refs: Record<string, string>;
}
interface Chosen extends KVItem {
  choice: string;
  relation: JoinRelation;
  relativeId: string;
  parents: Record<string, string>;
  sides: Record<string, string>;
}

const own = (o: Record<string, string> | undefined, k: unknown): string | undefined => (o && typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const handle = (): string => randomBytes(9).toString('base64url');
/** "Aunt Val Linden" is looked for as Val Linden. */
const TITLES = /^(?:(?:my|great|grand)[\s-]+)*(?:aunt(?:y|ie)?|uncle|grand(?:ma|pa|mother|father|dad)|granny|gran|nana?|mum|mom|dad|mother|father|mr|mrs|ms|miss|dr)\.?\s+(?=\S+\s+\S)/i;
const optional = (v: unknown, max: number, min = 0): string | null => (v === undefined || v === null || v === '' ? '' : asText(v, { min, max, noAngles: true }));

function relativeCard(snap: Snapshot, i: number): RelativeCard {
  const p = snap.index.people[i];
  return { name: p.name, birthYear: yearIn(p.born?.d), deathYear: yearIn(p.died?.d), died: !!p.died, parents: snap.index.parents[i].map((j) => snap.index.people[j].name) };
}

/** Every name somebody may be looked for by: their own, those beside it, and their first name with the surname of a husband or wife. */
function namesToFind(snap: Snapshot, i: number): string[] {
  const idx = snap.index, p = idx.people[i], first = words(p.name)[0];
  const married = first ? idx.spouses[i].flatMap((j) => { const w = words(idx.people[j].name); return w.length > 1 ? [`${first} ${w[w.length - 1]}`] : []; }) : [];
  return [...otherNames(snap, p), ...married];
}

/** The people a typed name may mean, closest first. Whoever is hidden is not in the record this reads, and a child is nobody's parent, partner, uncle or aunt. */
export function relativesNamed(snap: Snapshot, typed: { relation: JoinRelation; name: string; born: string; parentName: string }, nowYear: number): number[] {
  const idx = snap.index, year = yearIn(typed.born), parentWords = words(typed.parentName), whole = fullName(typed.name);
  const found: { i: number; same: boolean; near: number; parent: boolean; score: number; born: number }[] = [];
  for (const i of maybeNamed(idx, typed.name)) {
    const p = idx.people[i], born = yearIn(p.born?.d), last = born ?? yearIn(p.died?.d);
    if (p.minor === 1 || p.status === 'rejected' || (last !== null && last < nowYear - OLDEST[typed.relation])) continue;
    const aka = namesToFind(snap, i), score = nameScore({ name: typed.name }, { name: p.name, aka });
    if (!score) continue;
    const off = year === null || born === null ? null : Math.abs(year - born);
    found.push({ i, same: [p.name, ...aka].some((n) => fullName(n) === whole), near: off === null ? 1 : off <= 2 ? 3 : off <= 10 ? 2 : 0, parent: parentFits(idx, i, parentWords), score, born: born ?? 0 });
  }
  found.sort((a, b) => b.near - a.near || Number(b.parent) - Number(a.parent) || Number(b.same) - Number(a.same) || b.score - a.score || b.born - a.born || a.i - b.i);
  return found.map((x) => x.i);
}

const siblingsOf = (idx: Snapshot['index'], i: number): number[] => [...new Set(idx.parents[i].flatMap((p) => idx.children[p]))].filter((c) => c !== i);
/** Whether somebody may have had children: not a child, and not one who died as a child. */
function mayBeParent(p: Person): boolean {
  const born = yearIn(p.born?.d), died = yearIn(p.died?.d);
  return p.minor !== 1 && p.status !== 'rejected' && !(born !== null && died !== null && died - born < YOUNGEST_PARENT);
}
/** Who may be the parent in between: a grandparent's children; an uncle's or aunt's brothers and sisters, and those of their husband or wife. With whom each comes through. */
export function betweenOf(idx: Snapshot['index'], relation: JoinRelation, i: number): { i: number; of: number }[] {
  const from = relation === 'grandparent' ? [{ of: i, list: idx.children[i] }] : relation === 'uncle-aunt' ? [i, ...idx.spouses[i]].map((of) => ({ of, list: siblingsOf(idx, of) })) : [];
  const seen = new Set<number>([i, ...(relation === 'uncle-aunt' ? idx.spouses[i] : [])]), out: { i: number; of: number }[] = [];
  for (const { of, list } of from) {
    for (const c of list) {
      if (seen.has(c) || !mayBeParent(idx.people[c])) continue;
      seen.add(c);
      out.push({ i: c, of });
    }
  }
  return out.slice(0, MAX_BETWEEN);
}

/** Refuses a year of birth that the parent's own years rule out. `gap`: generations between. */
function checkYears(p: Person, born: number | null, gap: 1 | 2): void {
  const theirs = yearIn(p.born?.d), died = yearIn(p.died?.d);
  if (born === null) return;
  const who = gap === 1 ? 'mother or father' : 'grandmother or grandfather';
  if (theirs !== null && born - theirs < YOUNGEST_PARENT * gap) refuse(400, 'impossible_years', `${p.name} was born in ${theirs}, so they cannot be the ${who} of somebody born in ${born}. Check the year you were born, or go back and choose somebody else.`);
  if (gap === 1 && died !== null && born > died + 1) refuse(400, 'impossible_years', `${p.name} died in ${died}, so they cannot be the ${who} of somebody born in ${born}. Check the year you were born, or go back and choose somebody else.`);
}

/** Who they may be already: those of the very name, and a would-be brother, sister, or husband or wife of the relative with the same first name. Living, and no children: only they can say "this is me". */
export function maybeAlready(snap: Snapshot, me: { name: string; birthSurname: string }, near: readonly number[], not: ReadonlySet<number>, nowYear: number): number[] {
  const idx = snap.index, first = words(me.name)[0];
  const names = new Set([fullName(me.name), ...(me.birthSurname ? [fullName(`${splitName(me.name).given ?? ''} ${me.birthSurname}`), fullName(`${first} ${me.birthSurname}`)] : [])]);
  const could = (i: number): boolean => { const p = idx.people[i], born = yearIn(p.born?.d); return !not.has(i) && !p.died && p.minor !== 1 && (born === null ? p.living === 1 : born >= nowYear - OLDEST_MEMBER); };
  const same = idx.people.flatMap((p, i) => (could(i) && [p.name, ...otherNames(snap, p)].some((n) => names.has(fullName(n))) ? [i] : []));
  const close = near.filter((i) => could(i) && firstNear(words(idx.people[i].name)[0] ?? '', first));
  return [...new Set([...same, ...close])];
}

export interface Joining {
  findRelative(user: SessionUser, body: unknown): Promise<{ candidates: RelativeFound[]; more: boolean; attemptsLeft: number }>;
  chooseRelative(user: SessionUser, body: unknown): Promise<RelativeChosen>;
  join(user: SessionUser, body: unknown): Promise<SetupStatus>;
}

export function createJoining(deps: {
  db: Db; kv: KV; tree: TreeService; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void;
  /** Members' changes show at once: so does what they added while they waited (core/waiting.ts `settleOn`). */
  atOnce: boolean;
  profileOf(sub: string): Promise<Profile>;
  /** Whether an administrator has said no to them. */
  refused(sub: string, profile: Profile): Promise<boolean>;
  /** Keeps these people as the ones "This is me" may be said of, and gives a handle for each. */
  offer(sub: string, personIds: readonly string[], typed: Record<string, string>): Promise<Candidate[]>;
  /** After the account was linked: who is told, and where they stand now. */
  joined(user: SessionUser, personId: string): Promise<SetupStatus>;
}): Joining {
  const { db, kv, tree, now } = deps;
  const nowYear = () => new Date(now()).getUTCFullYear();
  const ASK = 'An administrator has to say who you are in the family tree. Tell them who you are, and they add you.';

  async function mayJoin(user: SessionUser): Promise<void> {
    const profile = await deps.profileOf(user.sub);
    if (typeof profile.personId === 'string' && profile.personId) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
    if ((await deps.refused(user.sub, profile)) || (await hasJoined(db, user.sub))) return refuse(403, 'ask_administrator', ASK);
  }
  const RUN_OUT = 'That choice has run out. Look for your relative again.';

  return {
    async findRelative(user, body) {
      await mayJoin(user);
      if (!isPlainObject(body) || !(JOIN_RELATIONS as readonly unknown[]).includes(body.relation)) return refuse(400, 'invalid_input', `Say what they are to you: ${JOIN_RELATIONS.join(', ')}.`);
      const relation = body.relation as JoinRelation;
      const said = asText(body.name, { min: 3, max: 120, noAngles: true }), born = optional(body.born, 40, 4), parentName = optional(body.parentName, 120);
      const name = said?.replace(TITLES, '') ?? null;
      // (a first name alone, or a surname alone, would be a way to browse the family)
      if (name === null || parentName === null || words(name).length < 2) return refuse(400, 'invalid_input', 'Give their full name: a first name and a surname.');
      if (born === null || (born !== '' && yearIn(born) === null)) return refuse(400, 'invalid_input', 'Give the year they were born, or leave it empty.');
      if (!(await allowToday(kv, user.sub, 'find-relative', RELATIVE_SEARCHES_PER_DAY, now()))) return refuse(429, 'too_many_attempts', 'That is enough searches for today. Tell the administrators how you are related, or try again tomorrow.');

      const snap = await tree.get(), found = relativesNamed(snap, { relation, name, born, parentName }, nowYear());
      const refs: Record<string, string> = {};
      const candidates = found.slice(0, MAX_RELATIVES).map((i): RelativeFound => {
        const ref = handle();
        refs[ref] = snap.index.people[i].id;
        return { ref, ...relativeCard(snap, i) };
      });
      await kv.put({ pk: `IDKIN#${user.sub}`, sk: 'META', type: 'relative-candidates', relation, refs, ttl: Math.floor(now() / 1000) + SEARCH_TTL_SECONDS });
      // counts and what they are to them: never a name or an id
      deps.log?.('relative_search', { relation, candidates: candidates.length, matched: found.length });
      const used = await kv.get<KVItem & { n?: number }>(`RATE#${user.sub}`, `find-relative#${new Date(now()).toISOString().slice(0, 10)}`);
      return { candidates, more: found.length > MAX_RELATIVES, attemptsLeft: Math.max(0, RELATIVE_SEARCHES_PER_DAY - Number(used?.n ?? 0)) };
    },

    async chooseRelative(user, body) {
      await mayJoin(user);
      // single use: the handles are gone once one is presented, right or wrong
      const found = await kv.take<Found>(`IDKIN#${user.sub}`, 'META');
      const relativeId = own(found?.refs, isPlainObject(body) ? body.ref : undefined);
      const snap = await tree.get(), i = relativeId === undefined ? undefined : snap.index.pos.get(relativeId);
      if (!found || relativeId === undefined || i === undefined) return refuse(400, 'invalid_choice', RUN_OUT);
      const idx = snap.index, choice = handle(), parents: Record<string, string> = {}, sides: Record<string, string> = {};
      const listed = betweenOf(idx, found.relation, i).map(({ i: j, of }) => {
        const ref = handle(), c = relativeCard(snap, j);
        parents[ref] = idx.people[j].id;
        return { ref, name: c.name, birthYear: c.birthYear, deathYear: c.deathYear, of: idx.people[of].name };
      });
      const both = found.relation === 'uncle-aunt' ? [i, ...idx.spouses[i]].map((j) => {
        const ref = handle();
        sides[ref] = idx.people[j].id;
        return { ref, name: idx.people[j].name };
      }) : [];
      await kv.put({ pk: `IDKINSET#${user.sub}`, sk: 'META', type: 'relative-chosen', choice, relation: found.relation, relativeId, parents, sides, ttl: Math.floor(now() / 1000) + CHOICE_TTL_SECONDS });
      deps.log?.('relative_chosen', { relation: found.relation, listed: listed.length });
      return { choice, relation: found.relation, relative: relativeCard(snap, i), parents: listed, sides: both };
    },

    async join(user, body) {
      await mayJoin(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Give your full name.');
      const chosen = await kv.get<Chosen>(`IDKINSET#${user.sub}`, 'META');
      if (!chosen || typeof body.choice !== 'string' || body.choice !== chosen.choice || Number(chosen.ttl) <= now() / 1000) return refuse(400, 'invalid_choice', RUN_OUT);
      const name = asText(body.name, { min: 3, max: 120, noAngles: true }), birthSurname = optional(body.birthSurname, 80), born = optional(body.born, 40, 4);
      if (name === null || birthSurname === null || words(name).length < 2) return refuse(400, 'invalid_input', 'Give your full name: a first name and a surname.');
      const year = born ? yearIn(born) : null;
      if (born === null || (born !== '' && (year === null || year > nowYear() || year < nowYear() - OLDEST_MEMBER))) return refuse(400, 'invalid_input', 'Give the date or the year you were born, or leave it empty.');
      const sexOf = (v: unknown): 'F' | 'M' | undefined => (v === 'F' || v === 'M' ? v : undefined);

      const snap = await tree.get(), idx = snap.index, { relation, relativeId } = chosen;
      const at = (id: string | undefined): number => (id === undefined ? undefined : idx.pos.get(id)) ?? refuse(400, 'invalid_choice', RUN_OUT);
      const r = at(relativeId), relative = idx.people[r];

      // the parent in between: chosen, or named; one who is named and is on the list all the same is that one
      let between: Person | undefined, named: { name: string; sex?: 'F' | 'M'; living: boolean; parents: string[] } | undefined, side: Person | undefined, unplaced = false;
      if (relation === 'grandparent' || relation === 'uncle-aunt') {
        const p = isPlainObject(body.parent) ? body.parent : refuse(400, 'parent_needed', 'Say which of them is your mother or father.');
        if (p.ref !== undefined) between = idx.people[at(own(chosen.parents, p.ref))];
        else {
          const parentName = asText(p.name, { min: 3, max: 120, noAngles: true });
          if (parentName === null || words(parentName).length < 2) return refuse(400, 'parent_needed', 'Give the full name of your mother or father: a first name and a surname.');
          const same = Object.values(chosen.parents).flatMap((id) => idx.pos.get(id) ?? []).filter((i) => fullName(idx.people[i].name) === fullName(parentName));
          if (same.length === 1) between = idx.people[same[0]];
          else {
            const s = relation === 'grandparent' ? r : at(Object.keys(chosen.sides).length > 1 ? own(chosen.sides, p.side) : relativeId);
            if (s !== r) side = idx.people[s];
            const parents = relation === 'grandparent' ? [relativeId] : idx.parents[s].map((i) => idx.people[i].id);
            named = { name: parentName, sex: sexOf(p.sex), living: p.living === true, parents };
            unplaced = parents.length === 0;
          }
        }
      }
      if (relation === 'parent') checkYears(relative, year, 1);
      if (between) checkYears(between, year, 1);
      if (relation === 'grandparent' && !between) checkYears(relative, year, 2);

      if (!(await allowToday(kv, user.sub, 'join-tree', JOIN_TRIES_PER_DAY, now()))) return refuse(429, 'too_many_attempts', 'That is enough tries for today. Tell the administrators how you are related, or try again tomorrow.');
      if (body.allowDuplicate !== true) {
        const b = between ? idx.pos.get(between.id) : undefined;
        const near = relation === 'parent' ? idx.children[r] : relation === 'spouse' ? idx.spouses[r] : b !== undefined ? idx.children[b] : [];
        const already = maybeAlready(snap, { name, birthSurname }, near, new Set([r, ...(b === undefined ? [] : [b])]), nowYear()).slice(0, MAX_RELATIVES);
        if (already.length) {
          deps.log?.('join_namesake', { candidates: already.length });
          return refuse(409, 'namesake_exists', 'Somebody of that name is in the family tree already. Is one of these you?', { candidates: await deps.offer(user.sub, already.map((i) => idx.people[i].id), { name, birthSurname, born, parents: '' }) });
        }
      }

      const sex = sexOf(body.sex), EVIDENCE = 'Added by themselves when they joined.';
      let personId = '';
      try {
        personId = await db.tx(async (q) => {
          const when = new Date(now()).toISOString();
          // (what was read before the transaction may have been decided meanwhile)
          if ((await saidNo(q, user.sub)) || (await hasJoined(q, user.sub))) return refuse(403, 'ask_administrator', ASK);
          const needed = [relativeId, ...(between ? [between.id] : []), ...(named?.parents ?? [])];
          for (const id of new Set(needed)) if (!(await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [id])).length) return refuse(400, 'invalid_choice', RUN_OUT);

          const parentId = named && !unplaced ? await newPersonId(q, snap, named.name) : between?.id;
          const id = await newPersonId(q, snap, name, parentId);
          const parents = relation === 'parent' ? [relativeId] : parentId !== undefined ? [parentId] : [];
          const made: Person[] = named && !unplaced && parentId !== undefined ? [{ id: parentId, name: named.name, ...(named.sex ? { sex: named.sex } : {}), ...(named.living ? { living: 1 as const } : {}), status: 'probable', evidence: 'Named by their son or daughter, who added themselves when they joined.', parents: named.parents, spouses: [], src: [] }] : [];
          made.push({ id, name, ...(sex ? { sex } : {}), ...(born ? { born: { d: born } } : {}), living: 1, status: 'probable', evidence: EVIDENCE, parents, spouses: relation === 'spouse' ? [{ id: relativeId }] : [], src: [] });
          const partnership = relation === 'spouse' ? partnershipIdOf(id, relativeId) : undefined;

          const plan = new Plan();
          await planPeople(q, plan, made, { reason: 'Added themselves when they joined' });
          // (a partnership is written as sure; this one is as sure as they are)
          if (partnership) plan.set(PARTNERSHIP_SPEC.table, { id: partnership }, { grade: 'probable' });
          if (birthSurname) planGivenParts(plan, id, { name, birthSurname }, { by: user.sub, at: when });
          await plan.applyIn(q, { actor: { accountId: user.sub, kind: 'account', label: user.sub }, nowMs: now() });
          for (const p of made) await mark(q, p.id, { how: p.id === id ? 'self' : 'named', parents: p.parents, ...(p.id === id && partnership ? { partnership } : {}) }, when);

          const linked = await q.execute(
            "UPDATE fh.account SET person_id = $2, status = 'active', link_state = 'self-confirmed', link_decided_at = NULL, link_decided_by = NULL, identity_settled_at = $3, setup_state = CASE WHEN setup_state = 'confirm-identity' THEN 'details' ELSE setup_state END, birth_surname = COALESCE(birth_surname, $4), updated_at = $3 WHERE id = $1 AND person_id IS NULL",
            [user.sub, id, when, birthSurname || null],
          );
          if (!linked) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
          await answerRequests(q, user.sub, id, user.sub, when);
          const parent = between ? { id: between.id, name: between.name } : named ? { ...(unplaced ? {} : { id: parentId, made: true as const }), name: named.name } : undefined;
          const said: Join = {
            personId: id, relation, relativeId, relativeName: relative.name, ...(sex ? { sex } : {}), ...(parent ? { parent } : {}), ...(side ? { siblingOf: { id: side.id, name: side.name } } : {}), ...(unplaced ? { unplaced: true as const } : {}),
          };
          await keepClaim(q, user.sub, id, { name, born, typed: { name, birthSurname, born, parents: relation === 'parent' ? relative.name : (parent?.name ?? '') }, join: said }, now());
          await settleOn(q, user.sub, id, now(), deps.atOnce);
          await writeAudit(q, now(), user, { action: 'identity-self-confirmed', kind: 'account', target: user.sub, reason: '', detail: { person: id, added: true } });
          return id;
        });
      } catch (e) {
        // two of these at once, or the relative taken out of the record this very moment: nothing was done
        if (isDuplicate(e) || sqlState(e) === '23503') {
          deps.log?.('identity_link_conflict');
          return refuse(409, 'conflict', 'That could not be done just now, so nothing was changed. Try again in a moment.');
        }
        throw e;
      }
      await kv.delete(`IDKINSET#${user.sub}`, 'META');
      tree.invalidate();
      deps.log?.('identity_added_themselves', { relation, placed: !unplaced, parent: named && !unplaced ? 'made' : between ? 'chosen' : 'none' });
      return deps.joined(user, personId);
    },
  };
}
