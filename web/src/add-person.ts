/* "Add a person" on the People page (api mode): someone who may not belong on any page yet.

   The shared person dialog's short form (personfield.ts), with "They are the <relation> of <person>" as an optional
   first link and how it is known, sent to `POST /api/people`. An administrator's person is made at once and their
   page opens; a member's waits for an administrator and is listed in My suggestions. A first link is the link of a
   person's page, with its rules: someone of the same name is asked about, unusual dates and a second marriage are
   confirmed in plain words. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { approveFirst } from './hand.ts';
import { nav } from './nav.ts';
import { api, enc, store } from './store.ts';
import { personDialog } from './personfield.ts';
import type { PersonChoice, SendResult } from './personfield.ts';
import { candidateAlso, candidateIds } from './person-match.ts';
import { sourceField, sourceWire } from './sourcefield.ts';
import type { SourceControl } from './sourcefield.ts';
import { marriedAlreadyWords, unusualWords } from './profile-core.ts';
import type { SourceRef } from './profile-core.ts';
import type { StoreError } from './types.ts';

declare module './core.ts' {
  interface State {
    /** said once at the top of My suggestions (account.ts): what was just sent from another page */
    mineSaid?: string | null;
  }
}

/* "They are …": [value, words, the link's relation, its kind] */
const LINKS: readonly (readonly [string, string, 'parent' | 'child' | 'partner' | 'sibling', string])[] = [
  ['parent', 'a parent (by birth) of', 'parent', 'birth'], ['step', 'a step-parent of', 'parent', 'step'], ['adoptive', 'an adoptive parent of', 'parent', 'adoptive'], ['foster', 'a foster parent of', 'parent', 'foster'],
  ['child', 'a child of', 'child', 'birth'], ['marriage', 'the husband or wife of', 'partner', 'marriage'], ['partnership', 'the partner (not married) of', 'partner', 'partnership'], ['sibling', 'a brother or sister of', 'sibling', 'full'],
];
/** What the server answers: made (with the person), or waiting. */
interface Added { applied: boolean; personId?: string }

const nameOf = (id: string): string => (st.P[id] ? st.P[id].name : 'someone');

export function addPerson(opener: HTMLElement): void {
  const admin = !!(st.user && st.user.isAdmin), now = !approveFirst();
  let ctl: SourceControl | null = null, kept: SourceRef[] = [], done: Added | null = null, made = '';
  const sources = (): SourceRef[] | string => {
    /* the step that asks about someone of the same name has no box of its own: what was said before stands */
    if (!ctl || !u.$('pa-src-box')) return kept;
    const errs: { id: string; msg: string }[] = [], list = ctl.check(errs);
    if (errs.length) return errs[0].msg;
    kept = list;
    return list;
  };
  const send = (c: PersonChoice): Promise<SendResult> => {
    const src = sources();
    if (typeof src === 'string') return Promise.resolve({ error: src });
    const p = 'newPerson' in c ? c.newPerson : null;
    const link = p && p.relative ? LINKS.find((x) => x[0] === p.relative!.relation) : undefined;
    /* "Use this person" at the namesake step: they are in the tree; the link, when one was chosen, is made with them */
    const existing = 'personId' in c ? c.personId : '';
    const post = (more: { allowUnusual?: true }): Promise<SendResult> => {
      let going: Promise<Added>;
      if (p) {
        const { relative, note, ...person } = p;
        going = api<Added>('POST', '/api/people', { ...person, ...(src.length ? { sources: src } : {}), ...(link && relative ? { link: { relation: link[2], personId: relative.relativeId, kind: link[3] } } : {}), ...('allowDuplicate' in c && c.allowDuplicate ? { allowDuplicate: true } : {}), ...more });
      } else if (asked) {
        going = api<Added>('POST', '/api/people/' + enc(asked.to) + '/profile/changes', { op: { op: 'connection-add', relation: asked.link[2], kind: asked.link[3], other: { personId: existing }, ...more }, sources: src });
      } else return Promise.resolve(true);
      return going.then((r) => { done = r; if (existing) made = existing; else made = r.personId || ''; return true as const; }, async (e: StoreError): Promise<SendResult> => {
        const b = (e.body || {}) as { personId?: string; partners?: { name?: string }[]; parentBorn?: unknown; childBorn?: unknown };
        if (e.code === 'namesake_exists' && p) return { namesakes: candidateIds(e.body) || [], also: candidateAlso(e.body) };
        /* whoever is married already is named in the question: asked for like everyone else */
        if (b.personId) await A.need([b.personId]).catch(() => undefined);
        const rel = asked ? nameOf(asked.to) : '', name = p ? p.name : nameOf(existing);
        const confirm = (title: string, words: string, ok: string): SendResult => ({ confirm: title, words, ok, again: () => post({ allowUnusual: true }) });
        if (e.code === 'already_married') return confirm('Add this marriage anyway?', marriedAlreadyWords(nameOf(b.personId || ''), (b.partners || []).map((x) => x.name || '')), 'Add it anyway');
        if (e.code === 'unusual_dates') {
          const parent = asked && asked.link[2] === 'child';
          return confirm('Are the dates right?', unusualWords(parent ? rel : name, parent ? name : rel, b.parentBorn, b.childBorn), 'Yes, that is right');
        }
        if (e.code === 'no_parents') return { error: rel + ' has no parent on record. Add a parent first, then the brother or sister.' };
        return { error: e.message || 'That could not be saved. Try again.' };
      });
    };
    return post({});
  };
  /* the link as it was chosen, kept for the namesake step (where only "who" is answered) */
  let asked: { to: string; link: (typeof LINKS)[number] } | null = null;
  personDialog({
    title: 'Add a person',
    confirm: (n) => (now ? (n ? 'Add ' + n : 'Add the person') : 'Send to an administrator'),
    newOnly: true, noNote: true, opener,
    relations: LINKS.map((x) => [x[0], x[1]] as const),
    extra: sourceField('pa-src', admin ? { empty: true, optional: true, hint: 'Optional for an administrator.' } : { empty: true }),
    wire: () => { ctl = sourceWire('pa-src'); },
    note: admin ? 'They show straight away.' : now ? 'They show straight away. It is kept in the change log.' : 'An administrator checks it before they show.',
    send: (c) => {
      if ('newPerson' in c) { const r = c.newPerson.relative, link = r ? LINKS.find((x) => x[0] === r.relation) : undefined; asked = r && link ? { to: r.relativeId, link } : null; }
      return send(c);
    },
  }).then((c) => {
    if (!c) return;
    const r = done as Added | null;
    store.invalidate();
    /* someone in the tree already, with nothing to link: their page */
    if (!r) { if ('personId' in c) nav.go('p-' + c.personId); return; }
    if (r.applied) { A.reloadIndex().then(() => { if (made) nav.go('p-' + made); }); return; }
    st.mineSaid = 'Sent. An administrator checks it before it shows.';
    nav.go('mine');
  });
}
