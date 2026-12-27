/* "Who is it?": one dialog for choosing a person, whether they are in the tree already or not yet.

   Used by the photo viewer (naming a face, "This is someone else") and made to be used by the profile page's
   "add a parent / partner / child": nothing in it is about pictures. The caller gives the title, the words of
   the confirming button, an optional picture or sentence at the top (`lead`), and, for a relative being added,
   who they are to whom (`relative`).

   - Search: the people already in the tree, by name (`personPicker`, the app's picker with the parents' names
     on each line, so two people of the same name can be told apart).
   - "They are not in the tree yet" opens, in the same place, a short form and nothing else: their first name,
     middle names and last name (first or last at least), behind "Name at birth, if it changed" the middle names
     and last name then, sex (not recorded unless said), born and died with the shared date control and its "How sure"
     (datefield.ts), "Still living" (which hides Died), and, optionally, how they are related to someone in the
     tree and how the person knows. While the name is typed, those in the tree with the same first name and
     surname, by their own name or another they go by, are offered ("Already in the tree? … Use this person"):
     choosing one is choosing them. The store is asked (`store.namesakes`) once the typing pauses, and nothing is
     sent before it has answered for the name as it stands: a press that comes sooner waits, with the dialog
     locked, and stops when there is somebody to look at first.
   - It answers `{personId}` for someone in the tree, `{newPerson}` for someone new (with `allowDuplicate: true`
     only after the person said, in the namesake step, that it is someone else of the same name), or null.
   - With `send`, the dialog stays open while the caller sends the choice: an error is shown in the dialog,
     and an answer of `{namesakes: [ids]}` (the API's `409 namesake_exists`) turns it to the namesake step:
     each candidate with "Use this person", and "No, this is someone else of the same name".
   - A real <dialog> opened with showModal: the focus goes in and comes back to the opener; Escape and the
     phone's Back close it (opening adds a step to the history at the same address, closing takes it away);
     the page under it does not scroll; on a phone it is a full-height sheet that follows the on-screen keyboard.
   - It asks for the people it is given by id (`quick`, `start`, `relative`, `namesakes`) and for their parents
     itself, so a page need not hold them. A page that draws `parentsLine` or `personPicker`'s `value` itself asks
     first: `peopleReady(ids)`.

   Names are only ever given by people: nothing here proposes or matches anyone from a picture. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { hold } from './hold.ts';
import { store } from './store.ts';
import { held, looking } from './people-cache.ts';
import { asTyped } from './as-typed.ts';
import { WAIT } from './loading.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import { RELATION_WORDS, childOf, proposalProblem, proposedYears, relationWords } from './person-match.ts';
import { splitGiven } from '../../services/api/src/core/name-parts.ts';
import type { NamesakesAnswer, NewPersonProposal, NewPersonRelation } from './person-match.ts';
import type { FormError, Picker, PickerOptions } from './ui.ts';
import type { LightPerson, PersonLine, StoreError } from './types.ts';

export type { NewPersonProposal, NewPersonRelation };
export { proposedYears, relationWords };

/** What the dialog answers: someone in the tree, or someone new. */
export type PersonChoice = { personId: string } | { newPerson: NewPersonProposal; allowDuplicate?: true };
/** What a caller's `send` answers: done (the dialog closes), a problem to show, or the namesakes the API found (`also`:
    by id, the other name it found them by). They need not be held: the dialog asks for them. */
export type SendResult = true | { error: string } | { namesakes: string[]; also?: Record<string, string> }
  /** something to confirm first (`confirm`: the question's title); `again` sends it on */
  | { confirm: string; words: string; ok: string; again: () => Promise<SendResult> };

export interface PersonDialogOptions {
  /** the dialog's heading ("Who is this?", "Add a parent") */
  title: string;
  /** the confirming button; a function gets the name chosen or typed ('' while there is none) */
  confirm: string | ((name: string) => string);
  /** the confirming button for someone new (default: `confirm`) */
  confirmNew?: string | ((name: string) => string);
  /** the button that leaves without choosing (default "Cancel") */
  cancel?: string;
  /** HTML at the top: a picture, a sentence of what is being done */
  lead?: string;
  /** offered before any typing (people named nearby, recent choices) */
  quick?: { label: string; ids: string[] };
  /** people who cannot be the answer (the person a box names now) */
  exclude?: string[];
  /** a relative being added: who they are to whom; `fixed` shows it as words instead of a choice (`words`: in
      place of the relation's own, "a step-parent of") */
  relative?: { relativeId: string; relation: NewPersonRelation; fixed?: boolean; words?: string };
  /** only someone new: the form at once, with no search of the tree (adding a person on the People page) */
  newOnly?: boolean;
  /** the choices of "They are", in place of the relations of a tag ([value, words]) */
  relations?: readonly (readonly [string, string])[];
  /** called after the form for someone new is drawn (to wire what `extra` holds) */
  wire?: () => void;
  /** what to open with (a request tried again): a person chosen, or the form filled in */
  start?: PersonChoice | null;
  /** open at the namesake step: the proposal, and the entries of the same name (ids) */
  namesakes?: { proposal: NewPersonProposal; candidates: string[] };
  /** HTML under the person (another field the caller reads in `send`, while the dialog is still open) */
  extra?: string;
  /** plain words above the buttons (what happens next) */
  note?: string;
  /** the form for someone new leaves out "How do you know?" (the caller asks it in its own step) */
  noNote?: boolean;
  /** someone new may be named (default true) */
  allowNew?: boolean;
  /** sends the choice while the dialog stays open (see above) */
  send?: (c: PersonChoice) => Promise<SendResult>;
  /** where the focus goes back to (default: what had it) */
  opener?: HTMLElement | null;
}

const esc = u.esc;
const SEX: [string, string][] = [['', 'Not recorded'], ['F', 'Female'], ['M', 'Male']];

/* ================= the people named ================= */
const parentsOf = (ids: readonly string[]): string[] => ids.flatMap((id) => (st.P[id] ? st.P[id].parents : []));
/** What has to be waited for before these people can be drawn with their parents' names; null when nothing has. */
export function peopleReady(ids: readonly (string | null | undefined)[]): Promise<void> | null {
  const list = ids.filter((id): id is string => !!id);
  if (!held.ready(list, looking.as)) return A.need(list).then(() => A.need(parentsOf(list)));
  const up = parentsOf(list);
  return held.ready(up, looking.as) ? null : A.need(up);
}
/* the people the server's namesake check names, ready to be drawn, without those who are not in the record. One who was
   added since everyone was read is not among those held: the server is asked again before they are left out */
function lookUp(ids: string[]): Promise<string[]> {
  return A.need(ids).then(() => {
    const gone = ids.filter((id) => A.absent(id));
    return gone.length && A.hasEveryone() ? store.people(gone, looking.as).then(() => undefined) : undefined;
  }).then(() => peopleReady(ids)).then(() => ids.filter((id) => !A.absent(id)));
}

/* ================= the picker with the parents' names ================= */
/** The parents' names of someone held ("child of …"), '' when none is on record. They have to be held too (`peopleReady`). */
export function parentsLine(p: { parents?: string[] } | null | undefined): string {
  const ids = p && Array.isArray(p.parents) ? p.parents : [];
  return childOf(ids.map((id) => (st.P[id] ? st.P[id].name : '')).filter(Boolean));
}
function lineOf(p: PersonLine): string {
  const full = st.P[p.id];
  return [u.when(full || p) || '', u.relOf(p)].filter(Boolean).join(' · ');
}
function personRow(p: PersonLine, also?: string): string {
  const kin = parentsLine(st.P[p.id]), line = lineOf(p);
  return u.avatar(st.P[p.id] || p) + '<span class="chip-t"><span class="chip-n">' + esc(p.name) + '</span>' + (line ? '<span class="chip-y">' + esc(line) + '</span>' : '') + (kin ? '<span class="chip-y pd-kin">' + esc(kin) + '</span>' : '') +
    (also ? '<span class="chip-y pd-also">Also known as ' + esc(also) + '</span>' : '') + '</span>';
}
export interface PersonPickerOptions extends PickerOptions {
  /** people left out of the matches */
  exclude?: string[];
  /** with each search: the words typed and how many matched (the dialog offers "not in the tree yet" on none) */
  onSearch?: (q: string, n: number) => void;
  /** HTML put at the end of the "nobody by that name" line */
  noneExtra?: string;
}
/**
 * The person search of `u.picker` (same markup, keys and interface), each match with its years, what they are to
 * the starting person and their parents' names. ui.ts is shared by every page, so this lives beside the dialog;
 * `u.picker` can take the parents' line from here when its own callers want it.
 */
export function personPicker(box: HTMLElement, o: PersonPickerOptions): Picker {
  const id = o.id, listId = id + '-list', skip = new Set(o.exclude || []);
  let sel: PersonLine | null = o.value || null, hits: LightPerson[] = [], cur = -1, seq = 0;
  box.innerHTML = '<label for="' + id + '">' + esc(o.label) + (o.optional ? ' <span class="opt">(optional)</span>' : '') + '</label>' + (o.hint ? '<p class="hint" id="' + id + '-hint">' + esc(o.hint) + '</p>' : '') +
    '<div class="picker"><div class="picked" id="' + id + '-picked" hidden></div>' +
    '<input id="' + id + '" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + listId + '" aria-describedby="' + (o.hint ? id + '-hint ' : '') + id + '-err" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="search" placeholder="' + esc(o.placeholder || 'Type a name') + '">' +
    '<div class="find-results" id="' + listId + '" role="listbox" aria-label="Matching people" hidden></div></div><p class="field-err" id="' + id + '-err" hidden></p>';
  const input = u.el(id, HTMLInputElement), list = u.el(listId), picked = u.el(id + '-picked');
  function close(): void { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function drawPicked(): void {
    if (sel) {
      picked.innerHTML = '<span class="chip pd-chip ' + u.sideClass(sel) + '">' + personRow(sel) + '</span><button type="button" class="btn quiet small" id="' + id + '-clear">Choose someone else</button>';
      picked.hidden = false; input.hidden = true;
      u.el(id + '-clear').addEventListener('click', () => { set(null); input.focus(); });
    } else { picked.hidden = true; picked.innerHTML = ''; input.hidden = false; }
  }
  function set(p: PersonLine | null, quiet?: boolean): void { sel = p; input.value = ''; close(); drawPicked(); if (!quiet && o.onChange) o.onChange(p); }
  function mark(): void { list.querySelectorAll('[role=option]').forEach((n, i) => { n.classList.toggle('on', i === cur); n.setAttribute('aria-selected', String(i === cur)); }); if (cur >= 0) input.setAttribute('aria-activedescendant', listId + '-' + cur); }
  let stop: (() => Promise<void>) | null = null;
  const run = u.debounce(() => {
    const q = input.value.trim(), n = ++seq;
    if (!q) { if (stop) stop(); stop = null; close(); if (o.onSearch) o.onSearch('', 0); return; }
    /* a slow answer: the indicator takes the place of the list, which is as tall as it was */
    const waited = u.wait(list, 'Looking in the tree…', { shape: 'rows', count: 3, ...(list.offsetHeight ? { height: list.offsetHeight } : {}) });
    stop = waited;
    setTimeout(() => { if (n === seq && stop === waited && list.hidden) { list.hidden = false; input.setAttribute('aria-expanded', 'true'); } }, WAIT.delay);
    /* as the page looks at them (the Tree page may look from someone else), and with their parents, who are on the lines */
    store.search({ q, limit: 10, order: 'gen', as: looking.as }).then((r) => Promise.resolve(peopleReady(r.people.map((p) => p.id))).then(() => r)).then((r) => waited().then(() => r), (e: unknown) => waited().then(() => { throw e; })).then((r) => {
      if (n !== seq) return;
      stop = null;
      hits = r.people.filter((p) => !skip.has(p.id)).slice(0, 8); cur = hits.length ? 0 : -1;
      list.innerHTML = hits.length ? hits.map((p, i) => '<div role="option" id="' + listId + '-' + i + '" class="opt-row pd-row ' + u.sideClass(p) + '" data-i="' + i + '">' + personRow(p) + '</div>').join('')
        : '<div class="none">Nobody called “' + esc(q) + '” in the tree.' + (o.noneExtra || '') + '</div>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true'); mark();
      if (o.onSearch) o.onSearch(q, hits.length);
    }).catch((e: StoreError) => { if (n === seq) { stop = null; hits = []; cur = -1; list.innerHTML = '<div class="none">' + esc(e.message) + '</div>'; list.hidden = false; } });
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!list.hidden) { e.preventDefault(); e.stopPropagation(); close(); } }
    else if (e.key === 'Enter') { e.preventDefault(); if (!list.hidden && hits[cur] && !list.hasAttribute('aria-busy')) set(hits[cur]); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; mark(); }
  });
  input.addEventListener('blur', () => { setTimeout(() => { if (!list.contains(document.activeElement)) close(); }, 150); });
  list.addEventListener('mousedown', (e) => { if (!u.hit(e, 'button')) e.preventDefault(); });
  list.addEventListener('click', (e) => { const t = u.hit(e, '[data-i]'); if (t) set(hits[+(t.dataset.i || 0)]); });
  drawPicked();
  return { get: () => sel, set: (p) => { set(p, true); }, input };
}

/* ================= the dialog ================= */
type Mode = 'find' | 'new' | 'same';
interface Open {
  o: PersonDialogOptions;
  mode: Mode;
  resolve: (c: PersonChoice | null) => void;
  back: Element | null;
  pushed: boolean;
  /** the person chosen in the search */
  who: PersonLine | null;
  /** the namesake step: the proposal and the entries of that name */
  same: { proposal: NewPersonProposal; ids: string[]; also: Record<string, string> } | null;
  find: Picker | null;
  rel: Picker | null;
  busy: boolean;
  /** draws it, once the people it was given are here */
  start: () => void;
  /** what was typed in the search last (the form's name starts from it) */
  typed: string;
}
let W: Open | null = null;
let DLG: HTMLDialogElement | null = null;
/** True while the dialog is open (the photo viewer leaves its keys alone then). */
export function personDialogOpen(): boolean { return !!W; }

function dlg(): HTMLDialogElement {
  if (DLG) return DLG;
  const d = document.createElement('dialog');
  d.id = 'pd-dlg'; d.className = 'pd-dlg'; d.setAttribute('aria-labelledby', 'pd-h');
  d.innerHTML = '<div class="pd-head"><h2 id="pd-h" tabindex="-1"></h2><button type="button" class="btn quiet small pd-x" data-pd="close">Close</button></div>' +
    '<div class="pd-body" id="pd-body"></div>' +
    '<div class="pd-foot" id="pd-foot"><button type="button" class="btn" id="pd-ok"></button><button type="button" class="btn quiet" data-pd="close" id="pd-no"></button></div>';
  document.body.appendChild(d);
  /* Escape: a list of matches closes first (the picker's own doing), then the dialog; the phone's Back gesture asks the same way */
  d.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); leave(); return; }
    /* Tab goes round inside the dialog (with two dialogs open, a browser may otherwise let it reach the page) */
    if (e.key !== 'Tab') return;
    const f = Array.from(d.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex="0"]')).filter((n) => !n.hasAttribute('disabled') && n.offsetParent !== null && n.tabIndex >= 0);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && (i < 0 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
  });
  d.addEventListener('close', () => { if (W && !W.busy) finish(null); });
  d.addEventListener('click', onClick);
  d.addEventListener('input', onInput);
  d.addEventListener('change', onInput);
  /* a click on the backdrop leaves too (never a drag that started inside and ended outside) */
  let downIn = false;
  d.addEventListener('pointerdown', (e) => { downIn = e.target !== d; });
  d.addEventListener('click', (e) => { if (e.target === d && !downIn && !inside(d, e)) leave(); });
  d.addEventListener('focusin', (e) => { if (e.target instanceof HTMLElement && keysOpen()) setTimeout(() => { if (e.target instanceof HTMLElement) e.target.scrollIntoView({ block: 'nearest' }); }, 60); });
  DLG = d;
  return d;
}
function inside(d: HTMLElement, e: MouseEvent): boolean { const r = d.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; }

/* the phone's keyboard: the sheet is as tall as what can be seen above it */
function keysOpen(): boolean { const vp = window.visualViewport; return !!vp && Math.abs(vp.scale - 1) < 0.01 && vp.height < window.innerHeight - 60; }
function follow(): void {
  if (!W || !DLG) return;
  const vp = window.visualViewport, narrow = window.matchMedia('(max-width: 700px)').matches;
  if (vp && narrow && keysOpen()) { DLG.style.height = vp.height + 'px'; DLG.style.maxHeight = vp.height + 'px'; DLG.style.top = vp.offsetTop + 'px'; }
  else { DLG.style.height = DLG.style.maxHeight = DLG.style.top = ''; }
}
if (window.visualViewport) { window.visualViewport.addEventListener('resize', follow); window.visualViewport.addEventListener('scroll', follow); }
window.addEventListener('resize', follow);

/* Back while the dialog is open: the step it added is gone, so it closes */
let backDone: (() => void) | null = null;
window.addEventListener('popstate', () => {
  if (backDone) { const f = backDone; backDone = null; f(); return; }
  if (!W || !W.pushed) return;
  /* Back while something is being sent stays where it is */
  if (W.busy) { nav.set(nav.route(), { push: true, state: { fhWho: 1 } }); return; }
  W.pushed = false; finish(null);
});

/**
 * Asks who someone is. Resolves `{personId}`, `{newPerson, allowDuplicate?}` or null (closed without a choice),
 * after the dialog has closed and the history step it added is gone. See the top of this file.
 */
export function personDialog(o: PersonDialogOptions): Promise<PersonChoice | null> {
  if (W) finish(null);
  const d = dlg();
  return new Promise((resolve) => {
    W = { o, mode: 'find', resolve, back: o.opener || document.activeElement, pushed: false, who: null, same: null, find: null, rel: null, busy: false, start: () => undefined, typed: '' };
    const w = W;
    check.drop();
    u.el('pd-h').textContent = o.title;
    u.el('pd-no').textContent = o.cancel || 'Cancel';
    const s = o.start;
    if (o.newOnly) W.mode = 'new';
    if (o.namesakes) { W.same = { proposal: o.namesakes.proposal, ids: o.namesakes.candidates, also: {} }; W.mode = 'same'; }
    else if (s && 'newPerson' in s && o.allowNew !== false) W.mode = 'new';
    const begin = (): void => {
      if (s && 'personId' in s && w.mode === 'find' && st.P[s.personId]) w.who = st.P[s.personId];
      draw();
      if (w.mode === 'new' && s && 'newPerson' in s) fillForm(s.newPerson);
    };
    w.start = () => {
      const wait = peopleReady([s && 'personId' in s ? s.personId : '', o.relative ? o.relative.relativeId : '', s && 'newPerson' in s && s.newPerson.relative ? s.newPerson.relative.relativeId : '', ...(o.quick ? o.quick.ids : []), ...(w.same ? [...w.same.ids, w.same.proposal.relative ? w.same.proposal.relative.relativeId : ''] : [])]);
      if (!wait) { begin(); return; }
      const body = u.el('pd-body');
      body.innerHTML = ''; u.el('pd-ok').hidden = true;
      u.whileLoading(body, 'Looking in the tree…', wait.then(() => (w.same ? lookUp(w.same.ids) : [])), { shape: 'rows', count: 3 }).then((ids) => {
        if (W !== w) return;
        if (w.same) w.same.ids = ids;
        begin(); focusFirst();
      }, (e: StoreError) => { if (W === w) body.innerHTML = '<div class="form-err" role="alert">' + esc(e.message) + '</div><p><button type="button" class="btn quiet small" data-pd="again">Try again</button></p>'; });
    };
    w.start();
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
    document.documentElement.classList.add('pd-lock');
    nav.set(nav.route(), { push: true, state: { fhWho: 1 } }); W.pushed = true;
    follow();
    focusFirst();
  });
}

/* the boxes of the name as one name */
function typedName(): string { return ['pd-given', 'pd-middle', 'pd-surname'].map((id) => (u.$(id, HTMLInputElement) || { value: '' }).value.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' '); }
/* one string of a name in parts: the last word is the last name, the words before it the first name and the middle
   names as the server tells them apart ("Ann Mary Lee" → "Ann", "Mary", "Lee") */
function nameSplit(name: string): { given: string; middle: string; surname: string } {
  const w = name.trim().split(/\s+/);
  if (w.length < 2) return { given: w[0] || '', middle: '', surname: '' };
  const said = splitGiven(w.slice(0, -1).join(' '));
  return { given: said.given || '', middle: said.middle || '', surname: w[w.length - 1] };
}
function label(f: string | ((n: string) => string) | undefined, name: string, fallback: string | ((n: string) => string)): string {
  const g = f || fallback;
  return typeof g === 'function' ? g(name) : g;
}
function okWords(): string {
  if (!W) return '';
  const o = W.o;
  if (W.mode === 'new') return label(o.confirmNew, typedName(), o.confirm);
  return label(o.confirm, W.who ? W.who.name : '', o.confirm);
}
function draw(): void {
  if (!W) return;
  const o = W.o, body = u.el('pd-body'), ok = u.el('pd-ok', HTMLButtonElement);
  const top = (o.lead ? '<div class="pd-lead">' + o.lead + '</div>' : '') + '<div class="form-err" id="pd-err" role="alert" tabindex="-1" hidden></div>';
  const tail = (o.extra && !(o.newOnly && W.mode === 'same') ? '<div class="pd-extra">' + o.extra + '</div>' : '') + (o.note ? '<p class="note pd-note">' + esc(o.note) + '</p>' : '');
  W.find = null; W.rel = null;
  if (W.mode === 'same' && W.same) {
    const p = W.same.proposal, ids = W.same.ids.filter((id) => st.P[id]);
    body.innerHTML = top + '<div class="pd-same-step"><p class="pd-say">There is already ' + (ids.length === 1 ? 'someone' : 'more than one person') + ' called <b>' + esc(p.name) + '</b> in the tree. Is it ' + (ids.length === 1 ? 'them' : 'one of them') + '?</p>' +
      (ids.length ? '<ul class="pd-cands">' + ids.map((id) => candidateRow(id, W && W.same && W.same.also[id] || (said.name === p.name ? said.also[id] : ''))).join('') + '</ul>' : '<p class="note">They may be in the tree under another of their names. Search for them, or add them as someone else of the same name.</p>') +
      '<div class="pd-same-a"><button type="button" class="btn quiet" data-pd="dup">No, this is someone else of the same name</button><button type="button" class="linkish" data-pd="form">Back to the details</button></div></div>' + tail;
    ok.hidden = true;
    return;
  }
  ok.hidden = false;
  if (W.mode === 'find') {
    const quick = (o.quick ? o.quick.ids : []).filter((id) => st.P[id] && (o.exclude || []).indexOf(id) < 0).slice(0, 6);
    body.innerHTML = top + '<div class="field pd-find" id="pd-find"></div>' +
      (quick.length ? '<div class="pd-quick" id="pd-quick"><span class="pd-quick-l">' + esc(o.quick ? o.quick.label : '') + '</span>' + quick.map((id) => '<button type="button" class="pd-q" data-pd-pick="' + esc(id) + '">' + esc(st.P[id].name) + (u.when(st.P[id]) ? '<small>' + esc(u.when(st.P[id])) + '</small>' : '') + '</button>').join('') + '</div>' : '') +
      (o.allowNew === false ? '' : '<div class="pd-or" aria-hidden="true"><span>or</span></div><button type="button" class="btn quiet pd-new-b" data-pd="new" aria-controls="pd-body">They are not in the tree yet</button>') + tail;
    W.find = personPicker(u.el('pd-find'), {
      id: 'pd-who', label: 'Find them in the tree', hint: 'Type part of a name. The years and the parents tell people of the same name apart.', placeholder: 'Type a name', value: W.who, exclude: o.exclude,
      noneExtra: o.allowNew === false ? '' : ' <button type="button" class="linkish" data-pd="new">Add them as someone new</button>',
      onChange: (p) => { if (W) { W.who = p; clearErr(); state(); if (p) ok.focus(); } },
      onSearch: (q) => { if (W) W.typed = q; },
    });
    const quickBox = u.$('pd-quick'); if (quickBox) quickBox.hidden = !!W.who;
  } else {
    const r = o.relative, fixed = r && r.fixed && st.P[r.relativeId];
    body.innerHTML = top + '<div class="pd-form" id="pd-form">' +
      (o.newOnly ? '' : '<p class="pd-back"><button type="button" class="linkish" data-pd="find">‹ Search the tree instead</button></p>') +
      u.field({ id: 'pd-given', label: 'First name', autocomplete: 'off', attrs: ' maxlength="80" autocapitalize="words" spellcheck="false"' }) +
      u.field({ id: 'pd-middle', label: 'Middle name or names', optional: true, autocomplete: 'off', attrs: ' maxlength="120" autocapitalize="words" spellcheck="false"' }) +
      u.field({ id: 'pd-surname', label: 'Last name', hint: 'As the family knew them; a woman’s maiden name if you know it.', autocomplete: 'off', attrs: ' maxlength="60" autocapitalize="words" spellcheck="false"' }) +
      '<details class="pd-birth" id="pd-birth"><summary>Name at birth, if it changed</summary><div class="pd-birth-in">' +
      u.field({ id: 'pd-bm', label: 'Middle name or names at birth', optional: true, autocomplete: 'off', attrs: ' maxlength="120" autocapitalize="words" spellcheck="false"' }) +
      u.field({ id: 'pd-bs', label: 'Last name at birth', optional: true, autocomplete: 'off', attrs: ' maxlength="100" autocapitalize="words" spellcheck="false"' }) + '</div></details>' +
      '<div class="pd-same" id="pd-same" aria-live="polite"></div>' +
      u.field({ id: 'pd-sex', label: 'Sex', options: SEX, value: '' }) +
      dateField('pd-born', 'Born', false, '', { sure: true, hint: 'The year is enough; “About” is fine.' }) +
      '<label class="pd-tick"><input type="checkbox" id="pd-living"> Still living</label>' +
      '<div id="pd-died-box">' + dateField('pd-died', 'Died', false, '', { sure: true, hint: 'Leave it empty if you do not know.' }) + '</div>' +
      (fixed && r ? '<p class="pd-rel-fixed">They are ' + esc(r.words || relationWords(r.relation)) + ' <b>' + esc(st.P[r.relativeId].name) + '</b>.</p>'
        : '<fieldset class="group pd-rel" id="pd-rel-box"><legend>How are they related to someone in the tree? <span class="opt">(optional)</span></legend>' +
          u.field({ id: 'pd-rel', label: 'They are', options: ([['', 'Choose how'] as const] as readonly (readonly [string, string])[]).concat(o.relations || RELATION_WORDS), value: r ? r.relation : '' }) +
          '<div class="field" id="pd-relp-box"></div></fieldset>') +
      (o.noNote ? '' : u.field({ id: 'pd-note', label: 'How do you know?', optional: true, textarea: true, rows: 2, hint: 'A few words for whoever checks it: “She was my grandmother’s sister”, “Her name is on the back of the photo”.', attrs: ' maxlength="300"' })) +
      '</div>' + tail;
    dateWire('pd-born'); dateWire('pd-died');
    if (!fixed) {
      W.rel = personPicker(u.el('pd-relp-box'), { id: 'pd-relp', label: 'Someone in the tree', placeholder: 'Type a name', value: r && st.P[r.relativeId] ? st.P[r.relativeId] : null, onChange: () => { clearErr(); } });
    }
    const given = u.el('pd-given', HTMLInputElement), surname = u.el('pd-surname', HTMLInputElement);
    if (W.typed && !given.value && !surname.value) { const x = nameSplit(W.typed); given.value = x.given; u.el('pd-middle', HTMLInputElement).value = x.middle; surname.value = x.surname; }
    namesakes(true);
    if (o.wire) o.wire();
  }
  state();
}
/* someone in the tree, as a line with the choice beside it; `also`: the other name they were found by */
function candidateRow(id: string, also: string | undefined): string {
  const p = st.P[id];
  if (!p) return '';
  return '<li class="pd-cand ' + u.sideClass(p) + '"><span class="pd-cand-p">' + personRow(p, also) + '</span><button type="button" class="btn small" data-pd-use="' + esc(id) + '">Use this person<span class="sr">: ' + esc(p.name) + '</span></button></li>';
}

/* ---------- "Already in the tree?" ---------- */
/* those with the same first name and surname as the name being typed. The server leaves out at most a hundred people:
   any beyond that (a very large family's links) are left out here */
const AT_MOST = 4, LEFT_OUT = 100;
interface Asked { name: string; not: string[] }
/* the last name looked for and the other names it was found under, kept for the namesake step, which may be another
   dialog (profile-edit.ts opens one when the server refuses) */
let said: { name: string; also: Record<string, string> } = { name: '', also: {} };
const check = asTyped<Asked, NamesakesAnswer>({
  pause: 150,
  key: (q) => JSON.stringify(q),
  ask: (q) => {
    const box = u.$('pd-same'), more = new Set(q.not.slice(LEFT_OUT));
    const p = store.namesakes(q.name, { limit: more.size ? 20 : AT_MOST, exclude: q.not.slice(0, LEFT_OUT), as: looking.as })
      .then((r) => ({ ...r, people: r.people.filter((x) => !more.has(x.id)).slice(0, AT_MOST), also: r.also || {} }))
      .then((r) => Promise.resolve(peopleReady(r.people.map((x) => x.id))).then(() => r));
    /* the list of an earlier name does not stand for this one */
    p.catch(() => { if (box && JSON.stringify(q) === JSON.stringify(asked())) box.innerHTML = ''; });
    /* a list that is up gives way to the indicator, as tall as it was; an empty box stays away until somebody is found */
    return box && box.firstChild ? u.whileLoading(box, 'Looking in the tree…', p, { shape: 'note', height: box.offsetHeight }) : p;
  },
  show: (r, q) => {
    said = { name: q.name, also: r.also };
    const box = u.$('pd-same');
    if (box) box.innerHTML = r.people.length ? '<p class="pd-same-h">Already in the tree?</p><ul class="pd-cands">' + r.people.map((p) => candidateRow(p.id, r.also[p.id])).join('') + '</ul>' : '';
  },
});
const asked = (): Asked => ({ name: typedName(), not: (W && W.o.exclude) || [] });
/* `now`: the form has just been drawn or filled in, and nobody is typing */
function namesakes(now?: boolean): void {
  if (!u.$('pd-same') || !u.$('pd-given') || !W) return;
  /* (the box is new and empty, whatever was found before) */
  if (now) check.drop();
  if (now) check.settled(asked()).catch(() => { /* asked again when it is sent */ }); else check.typed(asked());
}
/* Sends someone new once the tree has been looked through for the name as it stands. The dialog is locked while it is;
   whoever that finds has not been seen yet, so it stops there and shows them. */
function sendNew(p: NewPersonProposal): void {
  const w = W, q = asked();
  if (!w) return;
  if (check.answer(q)) { submit({ newPerson: p }); return; }
  clearErr();
  w.busy = true;
  const release = hold(dlg(), u.el('pd-ok'), 'Looking in the tree…');
  const over = (): boolean => { release(); if (W !== w) return false; w.busy = false; state(); return true; };
  check.settled(q).then((r) => {
    if (!over()) return;
    if (r.people.length) showErr([{ id: '', msg: (r.people.length === 1 ? 'Someone' : 'More than one person') + ' of that name is in the tree already. Look below first. If this is someone else, press the button again.' }]);
    else submit({ newPerson: p });
  }, (e: StoreError) => { if (over()) showErr([{ id: '', msg: 'The tree could not be searched for someone of that name. ' + (e && e.message ? e.message : 'Try again.') }]); });
}
function fillForm(p: NewPersonProposal): void {
  const set = (id: string, v: string): void => { const e = u.$(id); if (e && 'value' in e) (e as HTMLInputElement).value = v; };
  const x = p.given || p.surname ? { given: p.given || '', middle: p.middle || '', surname: p.surname || '' } : nameSplit(p.name || '');
  set('pd-given', x.given); set('pd-middle', x.middle); set('pd-surname', x.surname); set('pd-bm', p.birthMiddle || ''); set('pd-bs', p.birthSurname || '');
  const birth = u.$('pd-birth', HTMLDetailsElement); if (birth) birth.open = !!(p.birthMiddle || p.birthSurname); set('pd-sex', p.sex && p.sex !== 'U' ? p.sex : ''); set('pd-note', p.note || '');
  if (p.born) dateControl('pd-born').set(p.born);
  if (p.died) dateControl('pd-died').set(p.died);
  const living = u.$('pd-living', HTMLInputElement); if (living) living.checked = !!p.living;
  if (p.relative && W) { set('pd-rel', p.relative.relation); if (W.rel && st.P[p.relative.relativeId]) W.rel.set(st.P[p.relative.relativeId]); }
  namesakes(true); state();
}
/* what the buttons and the parts shown say now */
function state(): void {
  if (!W) return;
  const ok = u.el('pd-ok'), living = u.$('pd-living', HTMLInputElement), died = u.$('pd-died-box');
  if (died && living) died.hidden = living.checked;
  const quick = u.$('pd-quick'); if (quick) quick.hidden = !!W.who;
  if (!W.busy) ok.textContent = okWords();
}
function clearErr(): void { const b = u.$('pd-body'); if (b) u.clearErrors(b); }
function showErr(errs: FormError[]): void {
  const b = u.$('pd-body'); if (!b) return;
  u.showErrors(b, errs);
  const box = u.$('pd-err'); if (box) box.scrollIntoView({ block: 'nearest' });
}
function focusFirst(): void {
  if (!W) return;
  const t = W.mode === 'new' ? u.$('pd-given') : W.mode === 'same' ? u.$('pd-body') && u.el('pd-body').querySelector<HTMLElement>('[data-pd-use], [data-pd="dup"]') : W.who ? u.$('pd-ok') : u.$('pd-who');
  (t || u.el('pd-h')).focus({ preventScroll: true });
}

/* the proposal the form says, with what is wrong with it */
function readForm(): { p: NewPersonProposal | null; errs: FormError[] } {
  const errs: FormError[] = [], o = W ? W.o : null;
  const given = u.val('pd-given').replace(/\s+/g, ' '), middle = u.val('pd-middle').replace(/\s+/g, ' '), surname = u.val('pd-surname').replace(/\s+/g, ' '), name = typedName(), birthMiddle = u.val('pd-bm').replace(/\s+/g, ' '), birthSurname = u.val('pd-bs').replace(/\s+/g, ' '), sex = u.val('pd-sex'), living = !!(u.$('pd-living', HTMLInputElement) || { checked: false }).checked, note = u.val('pd-note');
  const born = dateControl('pd-born').check(errs, { what: 'the date of birth', maxLen: 120 });
  const died = living ? '' : dateControl('pd-died').check(errs, { what: 'the date of death', maxLen: 120 });
  const p: NewPersonProposal = { name, ...(given ? { given } : {}), ...(middle ? { middle } : {}), ...(surname ? { surname } : {}), ...(birthMiddle ? { birthMiddle } : {}), ...(birthSurname ? { birthSurname } : {}) };
  if (sex === 'M' || sex === 'F') p.sex = sex;
  if (born) p.born = born;
  if (died) p.died = died;
  if (living) p.living = true;
  if (note) p.note = note;
  const r = o && o.relative;
  if (r && r.fixed && st.P[r.relativeId]) p.relative = { relativeId: r.relativeId, relation: r.relation };
  else {
    const rel = u.val('pd-rel'), who = W && W.rel ? W.rel.get() : null;
    if (rel && who) p.relative = { relativeId: who.id, relation: rel as NewPersonRelation };
    else if (rel && !who) errs.push({ id: 'pd-relp', msg: 'Choose the person in the tree they are ' + relationWords(rel as NewPersonRelation) + ', or leave “They are” empty.' });
    else if (!rel && who) errs.push({ id: 'pd-rel', msg: 'Say how they are related to ' + who.name + '.' });
  }
  const bad = proposalProblem(p);
  if (bad) errs.unshift({ id: bad.field === 'died' ? 'pd-died' : bad.field === 'relative' ? 'pd-rel' : bad.field === 'name' ? 'pd-given' : bad.field === 'birthMiddle' ? 'pd-bm' : bad.field === 'birthSurname' ? 'pd-bs' : 'pd-' + bad.field, msg: bad.msg });
  /* what is wrong is shown where it can be seen */
  const hidden = u.$('pd-birth', HTMLDetailsElement); if (hidden && errs.some((x) => x.id === 'pd-bm' || x.id === 'pd-bs')) hidden.open = true;
  return { p: errs.length ? null : p, errs };
}

function confirm(): void {
  if (!W || W.busy) return;
  if (W.mode === 'find') {
    if (!W.who) { showErr([{ id: 'pd-who', msg: W.o.allowNew === false ? 'Choose someone from the tree.' : 'Choose someone from the tree, or say they are not in the tree yet.' }]); u.el('pd-who').focus(); return; }
    submit({ personId: W.who.id });
  } else if (W.mode === 'new') {
    const f = readForm();
    if (!f.p) { showErr(f.errs); return; }
    sendNew(f.p);
  }
}
/* sends the choice when the caller asked to, else answers with it */
function submit(c: PersonChoice): void {
  const w = W;
  if (!w) return;
  if (!w.o.send) { finish(c); return; }
  const btn = w.mode === 'same' ? u.el('pd-body').querySelector<HTMLElement>('[data-pd="dup"]') : u.el('pd-ok');
  clearErr();
  const run = (send: () => Promise<SendResult>): void => {
    if (W !== w) return;
    w.busy = true;
    /* what is on screen at the press is what is sent: nothing can be changed, pressed or left until the answer */
    const release = hold(dlg(), btn, 'Saving…');
    const done = (r: SendResult): void => {
      release();
      if (W !== w) return;
      w.busy = false;
      if (r === true) { finish(c); return; }
      /* asked with the dialog as it was: yes sends it on */
      if ('confirm' in r) {
        state();
        u.ask({ title: r.confirm, body: '<p>' + esc(r.words) + '</p>', ok: r.ok, cancel: 'No, let me look again' }).then((yes) => { if (yes) run(r.again); });
        return;
      }
      if ('namesakes' in r && 'newPerson' in c) { w.same = { proposal: c.newPerson, ids: r.namesakes, also: r.also || {} }; w.mode = 'same'; draw(); focusFirst(); return; }
      state();
      showErr([{ id: '', msg: 'error' in r ? r.error : 'That could not be saved.' }]);
    };
    send().then((r): SendResult | Promise<SendResult> => (r !== true && 'namesakes' in r ? lookUp(r.namesakes).then((ids) => ({ ...r, namesakes: ids })) : r)).then(done, (e: StoreError) => { done({ error: e && e.message ? e.message : 'That could not be saved. Try again.' }); });
  };
  const send = w.o.send;
  run(() => send(c));
}

function onClick(e: MouseEvent): void {
  if (!W) return;
  const t = u.hit(e, '[data-pd]'), use = u.hit(e, '[data-pd-use]'), pick = u.hit(e, '[data-pd-pick]');
  if (u.hit(e, '#pd-ok')) { confirm(); return; }
  if (use) { submit({ personId: use.dataset.pdUse || '' }); return; }
  if (pick) { const p = st.P[pick.dataset.pdPick || '']; if (p && W.find) { W.who = p; W.find.set(p); clearErr(); state(); u.el('pd-ok').focus(); } return; }
  if (!t) return;
  const what = t.dataset.pd;
  if (what === 'close') leave();
  else if (what === 'again') W.start();
  else if (what === 'new') { const typed = W.find ? W.find.input.value.trim() : ''; if (typed) W.typed = typed; W.mode = 'new'; draw(); focusFirst(); }
  else if (what === 'find') { W.mode = 'find'; draw(); focusFirst(); }
  else if (what === 'form' && W.same) { const p = W.same.proposal; W.mode = 'new'; draw(); fillForm(p); focusFirst(); }
  else if (what === 'dup' && W.same) submit({ newPerson: W.same.proposal, allowDuplicate: true });
}
function onInput(e: Event): void {
  if (!W) return;
  const id = e.target instanceof HTMLElement ? e.target.id : '';
  if (id === 'pd-given' || id === 'pd-middle' || id === 'pd-surname') { namesakes(); state(); }
  else if (id === 'pd-living') state();
}

/* the person leaving of their own accord: not while something is being sent */
function leave(): void { if (W && !W.busy) finish(null); }
/* closes, takes the history step away, gives the focus back, and only then answers */
function finish(c: PersonChoice | null): void {
  const w = W;
  if (!w) return;
  W = null;
  const d = dlg();
  if (d.open) { if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); }
  document.documentElement.classList.remove('pd-lock');
  d.style.height = d.style.maxHeight = d.style.top = '';
  u.el('pd-body').innerHTML = '';
  const back = w.back;
  const answer = (): void => {
    if (back instanceof HTMLElement && back.isConnected && back.offsetParent !== null) back.focus({ preventScroll: true });
    w.resolve(c);
  };
  if (w.pushed) {
    let called = false;
    const once = (): void => { if (called) return; called = true; backDone = null; answer(); };
    backDone = once; nav.skipNext(600); history.back();
    setTimeout(once, 500);
  } else answer();
}
