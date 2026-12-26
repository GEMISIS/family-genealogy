/* Editing a profile (api mode): `/people/<slug>/edit`. Loaded on demand by views.ts, as tree3d.ts is.

   The page stays exactly as readers see it. Each fact the reader may change gets a small pencil laid over the end of
   its line ("Edit date and place of birth"), taking no room; choosing one opens its form in the one dialog all edits
   share (`#pe-dlg`): the shared date, place and source controls, one line saying what will happen on save, who made
   the fact when it came from the site, Save, Cancel and, for what is there already, Remove. A bar fixed at the foot of
   the window says who decides, says "Saved" or "Sent", and holds "Add to this page" (a menu of what this reader may
   add), "History" and "Done". No form is ever put into the page, and after a save only what changed is drawn again.

   Who may do what is the server's (`GET /api/people/{id}/profile`): `editable` on each fact, `can` for the page. The
   facts are a registry (FACTS below): a key, its words, its form.

   Every save is one change of `POST /api/people/{id}/profile/changes` (profile-api.ts), or one per field where a
   form holds several, so that one that waits never holds up one that applies at once. `409 changed_since`: the
   page is drawn again with what is saved now, and the bar says so. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { MONTHS, dateField, dateSureLock, dateValueCheck, dateWire, parseDate } from './datefield.ts';
import { placeField, placeWire } from './placefield.ts';
import { sourceField, sourceWire } from './sourcefield.ts';
import { hold } from './hold.ts';
import { profileApi } from './profile-api.ts';
import type { DecisionResult } from './profile-api.ts';
import { changeCard, nowWords, rowsHtml } from './change-card.ts';
import { lifeEditor } from './profile-life-edit.ts';
import { ENTRY_KEY, lifeChipKey } from './profile-life-core.ts';
import type { DecisionInput } from './types.ts';
import { personDialog, personPicker } from './personfield.ts';
import { freeDialog, journeyDialog, recordDialog } from './send-dialog.ts';
import { storyEditing } from './profile-story.ts';
import { candidateIds } from './person-match.ts';
import type { PersonChoice } from './personfield.ts';
import { attributionWords, END_REASONS, addWords, kindWord, kindsOf, unusualWords, waitingFor, EVENT_KINDS, GRADES, NAME_KINDS, NAME_KIND_WORDS, DECLINE_REASONS, TEXT_FIELDS, TEXT_MAX, TEXT_WORDS, aboutChange, approvalWords, bornChange, changeWaits, confirmer, countWords, eventWord, headerChange, NAME_PARTS, partsChange, showsAs, isEventKind, isStoryLine, itemKey, lineChanged, lineWas, opNoun, outcomeWords, pictureUrl, resultWords, sectionOf, sentWords, splitFields, targetOf, waitingWords, linkWaitWords, linkWhat, twoParentsWords, expectedRest, expectedWords, marriedAlreadyWords, partnerLines } from './profile-core.ts';
import type { AddRelation, ConnectionFact, LinkDetails, NewPersonIn, ProfileChangeItem, Relation, ChangeView, FactView, LifeItem, LifeItemIn, NameParts, ProfileChange, ProfileEdit, ProfileOp, SectionKey, Sex, SourceRef, TextField } from './profile-core.ts';
import type { PlaceControl } from './placefield.ts';
import type { SourceControl } from './sourcefield.ts';
import type { FormError, Picker } from './ui.ts';
import type { StoreError } from './types.ts';

const esc = u.esc, field = u.field, val = u.val;
const ABOUT_MAX = 1200;
const THIS_YEAR = new Date().getFullYear();
const YEAR_ATTRS = ' inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off"';
const TOWN_ONLY = 'Give the town or village, not a street address. Street addresses are not kept.';

export interface EditOptions {
  personId: string;
  /** the profile (`article.person`), as readers see it */
  root: HTMLElement;
  /** the bar's line that says what will happen to a change */
  lede: HTMLElement | null;
  /** the page being drawn (A.current) */
  seq: number;
  /** reads the record again and draws what changed where it stands; `before` runs just ahead of that */
  redraw(before: () => void): Promise<void>;
  /** leaves editing: the page as readers see it, where it stands */
  leave(): void;
}

/** The form a fact opens: one of the forms below. */
interface FactDef {
  key: string;
  /** what its pencil says after "Edit" ("date of birth") */
  label: string;
  form: SectionKey;
  /** the caller may change it (the server's `editable`, and the page's rules) */
  editable(P: ProfileEdit, who: Who): boolean;
  /** it has a value now (else it is added from "Add to this page") */
  has(P: ProfileEdit): boolean;
}
interface Who { own: boolean; admin: boolean }

/* The facts of the page, in the order they are drawn. Each has a key, its words, its form and whether the caller may
   change it: the server's own word (`facts`: editable, hidden) where it gives one, else the fields of older answers.
   Where its pencil goes is `anchorOf` below (by the key: the view marks each fact with `data-fact`). */
const factOf = (P: ProfileEdit, key: string): FactView | undefined => (P.facts ? P.facts.find((f) => f.key === key) : undefined);
const may = (P: ProfileEdit, key: string, fallback: boolean): boolean => { const f = factOf(P, key); return f ? f.editable && !f.hidden : fallback; };
const isLiving = (P: ProfileEdit): boolean => (P.living ? P.living.value === true : !!P.person.living);
const textOf = (P: ProfileEdit, k: TextField): string | null => { const t = P.texts && P.texts[k]; return t && typeof t.value === 'string' && t.value ? t.value : null; };
const FACTS: readonly FactDef[] = [
  { key: 'header', label: 'name, sex and picture', form: 'header', editable: (P) => may(P, 'field:name', P.header.name.editable), has: () => true },
  { key: 'names', label: 'other names', form: 'names', editable: (P) => (P.lists ? P.lists.names.canAdd || P.header.names.some((n) => n.editable) : P.can.edit && P.header.name.editable), has: (P) => P.header.names.length > 0 },
  { key: 'born', label: 'date and place of birth', form: 'born', editable: (P) => may(P, 'field:born', P.born.editable && !P.born.hidden), has: (P) => !!(P.born.value && (P.born.value.d || P.born.value.p)) },
  /* died: for someone marked living, setting it is a death report (never on one's own page) */
  { key: 'died', label: 'date and place of death', form: 'died', editable: (P, w) => may(P, 'field:died', P.died.editable) && !(w.own && isLiving(P)), has: (P) => !!(P.died.value && (P.died.value.d || P.died.value.p)) },
  { key: 'buried', label: 'burial', form: 'buried', editable: (P) => may(P, 'field:buried', P.buried.editable) && !isLiving(P), has: (P) => !!(P.buried.value && (P.buried.value.p || P.buried.value.u)) },
  /* About is only ever the person's own words: an administrator may only empty it, with a reason */
  { key: 'about', label: 'your own words', form: 'about', editable: (P, w) => (w.own || (w.admin && !!P.about.value)) && may(P, 'field:about', P.about.editable && !P.about.hidden), has: (P) => !!P.about.value },
  { key: 'text:summary', label: 'summary', form: 'text', editable: (P) => may(P, 'field:summary', false), has: (P) => !!textOf(P, 'summary') },
  { key: 'text:evidence', label: 'evidence', form: 'text', editable: (P) => may(P, 'field:evidence', false), has: (P) => !!textOf(P, 'evidence') },
  { key: 'text:wall', label: 'where the paper runs out', form: 'text', editable: (P) => may(P, 'field:wall', false), has: (P) => !!textOf(P, 'wall') },
  { key: 'text:changes', label: 'research note', form: 'text', editable: (P) => may(P, 'field:changes', false), has: (P) => !!textOf(P, 'changes') },
  /* an administrator's judgement: the grade */
  { key: 'status', label: 'how sure the record is', form: 'status', editable: (P, w) => w.admin && may(P, 'field:status', false), has: () => true },
];
const TITLES: Record<SectionKey, string> = { header: 'Name, sex and picture', names: 'Other names', about: 'In your own words', born: 'Date and place of birth', homes: 'A home', events: 'A life event', work: 'Work', died: 'Date and place of death', buried: 'Burial', text: '', para: 'A paragraph of the life story', status: 'How sure the record is', group: 'Branch', conn: 'A family link' };
const PEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';

const WAIT = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/></svg>';

/* The research writes "12 Feb 1915"; the date control writes months in full. Such a date opens in its Year, Month and
   Day (not as "written another way"), and one left as it was is saved as it was written. */
function dateIn(t: string): string {
  if (parseDate(t).sure !== 'asis') return t;
  const x = t.replace(/\b(jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b\.?/gi, (m) => MONTHS.find((n) => n.slice(0, 3).toLowerCase() === m.slice(0, 3).toLowerCase()) || m);
  return parseDate(x).sure !== 'asis' ? x : t;
}
function dateOut(fid: string, errs: FormError[], r: { what: string; maxLen: number; original: string }): string {
  const d = dateValueCheck(fid, errs, { ...r, original: dateIn(r.original) });
  return d === dateIn(r.original) ? r.original : d;
}

/** What is open: a fact's form (key), for a line its id or 'new', or a line or name being taken away. */
interface Open { key: SectionKey; item: string | null; remove: boolean; back: string; at: string }

/* what a page of history the dialog added carries */
const STEP = { peDlg: 1 };

/** Starts editing on the page; the answer ends it (views.ts, or going to another page). */
export function mountProfileEdit(o: EditOptions): () => void {
  const id = o.personId, root = o.root;
  let P: ProfileEdit | null = null, open: Open | null = null, snapshot = '';
  let places: PlaceControl | null = null, endPlace: PlaceControl | null = null, srcCtl: SourceControl | null = null;

  /* the index (names, portraits) is read again once the reader leaves editing after a change */
  let ended = false, indexStale = false;
  const ends: (() => void)[] = [];
  const alive = (): boolean => !ended && A.current(o.seq) && root.isConnected;
  const first = (): string => (P ? A.firstName({ name: P.header.name.value || P.person.name }) : '');
  /* the member's own page, or someone else's (where each change is a suggestion the person, a parent or an administrator agrees to) */
  const own = (): boolean => !!P && P.mine;
  /* an administrator, on any page: changes apply at once, no source or reason is asked, the portrait may be chosen; About stays the person's own */
  const admin = (): boolean => !!P && !!st.user && st.user.isAdmin;
  const who = (): Who => ({ own: own(), admin: admin() });
  const yourPage = (): string => (own() ? 'your page' : 'the page');
  const src = (): string => (own() ? sourceField('pe-src') : admin() ? sourceField('pe-src', { empty: true, optional: true, hint: 'Optional for an administrator. A source makes the fact stronger: its number shows beside it.' }) : sourceField('pe-src', { empty: true, selfNote: 'Without a source, this needs to be confirmed by ' + (P ? confirmer(P.can) : 'an administrator') + '.' }));

  function refuseHere(): void { if (o.lede) o.lede.textContent = P ? approvalWords(P.can, first()) : 'Only the person themselves or an administrator can change this page.'; }
  /* a listener or an observer that goes when editing ends */
  function on(t: EventTarget, type: string, f: EventListener): void { t.addEventListener(type, f); ends.push(() => { t.removeEventListener(type, f); }); }
  function watch(el: HTMLElement | null, f: (recs: MutationRecord[]) => void): void {
    if (!el) return;
    const m = new MutationObserver((recs) => { if (alive()) f(recs); });
    m.observe(el, { childList: true, subtree: true });
    ends.push(() => { m.disconnect(); });
  }

  /* journeys, pictures, service, the derived entries, repeats and adding a picture: profile-life-edit.ts */
  const lifeEd = lifeEditor({
    id, root, data: () => P, setData: (p) => { P = p; }, alive, admin, own, first,
    open: (title, html, back, at) => { open = { key: 'text', item: '__life', remove: false, back, at }; showDialog(title, html); },
    settled: () => { const f = u.$('pe-form', HTMLFormElement); if (f) snapshot = formState(f); },
    dirty: () => dirty(), cancel: () => { tryClose(); }, close: (said) => { close(said); }, hide: () => { shut(); },
    redraw: (back, at, words, alert, reindex) => { redrawThen(back, at, words, alert, reindex); }, begin: (to) => { begin(to); },
    src: () => src(), why: () => whyField(), stale: () => { indexStale = true; }, marks: () => { marks(); lock(); }, onEnd: (f) => { ends.push(f); },
    attach: (el, html) => { attach(el, html); }, lockDlg: (btn, words) => { lockDlg(btn, words); }, unlockDlg: () => { unlockDlg(); },
  });

  function start(): void {
    if (!P) return;
    if (o.lede) o.lede.textContent = admin() ? 'You are an administrator: changes show straight away.' : own() ? outcomeWords(P.can) : 'You are suggesting changes. ' + approvalWords(P.can, first());
    decorate();
    on(root, 'click', onClick);
    const bar = (x: string, f: () => void): void => { const b0 = u.$(x, HTMLButtonElement); if (b0) { b0.disabled = false; b0.addEventListener('click', f); } };
    bar('pe-add', addMenu);
    bar('pe-hist', history_);
    bar('pe-review', startReview);
    bar('pe-waits', () => { const w0 = u.$('pe-waits'); waitingDialog((w0 && w0.dataset.waits || '').split(' ').filter(Boolean)); });
    /* the review is offered when something waits for this caller's decision on this page */
    offerReview();
    /* "A life over time" and the names arrive after the page, and are drawn again when they change: their lines get
       their pencils in the same moment (before the page is painted) */
    watch(u.$('p-life'), () => { if (q('#p-life li.lf:not([data-pe-done])')) decorateLife(); });
    watch(u.$('p-records'), () => { if (anchorOf('names') && !q('#pe-pen-names')) { decorateNames(); marks(); lock(); } });
    /* the Family panel's adopted, foster and other links arrive after the page (life.ts): their cards get pencils then */
    const again = u.debounce(() => { if (!alive()) return; decorateFamily(); marks(); lock(); }, 80);
    /* only the panel's own changes count, not the buttons put on it here */
    const ours = (n: Node): boolean => n instanceof HTMLElement && (n.classList.contains('pe-abs') || n.classList.contains('pe-wait-b') || n.classList.contains('pe-pen'));
    watch(q('.p-rail .fam'), (recs) => { if (recs.some((r) => Array.from(r.addedNodes).some((n) => !ours(n)) || Array.from(r.removedNodes).some((n) => !ours(n)))) again(); });
  }
  /* editing ends: the page is as readers see it again */
  function end(): void {
    if (ended) return;
    ended = true;
    ends.forEach((f) => { f(); });
    clearTimeout(toastTimer);
    /* the page went to another address, or editing was left with Back: a dialog still open goes without a step back */
    if (D) { if (D.open) hideDialog(true); D.remove(); D = null; }
    undecorate();
    document.body.classList.remove('pe-mode');
    /* a corrected name changes the page's address too */
    if (indexStale) { indexStale = false; store.invalidate(); A.reloadIndex().then(() => { if (A.current(o.seq) && root.isConnected && !u.$('pe-bar') && !document.querySelector('dialog[open]')) nav.set('p-' + id); }); }
  }

  /* ---------- the pencils: over the right edge of each fact, taking no room, so the page does not move ---------- */
  const pen = (key: string, label: string, data?: string): string => '<button type="button" class="pe-pen" id="pe-pen-' + esc(key) + '" ' + (data || 'data-fact-edit="' + esc(key) + '"') + ' aria-label="Edit ' + esc(label) + '" title="Edit ' + esc(label) + '">' + PEN + '</button>';
  const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null => root.querySelector<T>(sel);
  const cssq = (s: string): string => s.replace(/["\\]/g, '\\$&');
  /** Puts a pencil on a fact, taking no room (position: absolute): nothing on the page moves. The styles say where. */
  function attach(el: HTMLElement | null, html: string): void {
    if (!el) return;
    el.classList.add('pe-anchor');
    /* always a child of the fact itself, never of a mark inside it: the styles say where it stands */
    el.insertAdjacentHTML('beforeend', '<span class="pe-abs">' + html + '</span>');
  }

  /** The element a fact's pencil (and its "waiting" mark) is on. */
  function anchorOf(key: string): HTMLElement | null {
    if (key === 'header') return q('[data-fact="header"]');
    if (key === 'names') { const h = u.$('rec-names'); return h ? h.closest<HTMLElement>('section') : null; }
    if (key === 'about') return q('[data-fact="about"]');
    if (key === 'narrative') return q('[data-fact="narrative"]') || q('[data-fact="bio-none"]');
    if (key === 'born' || key === 'died') return q('dd[data-fact-v="' + key + '"]') || q('[data-fact="dates"]');
    if (key === 'buried') return q('dd[data-fact-v="buried"]');
    if (key === 'text:evidence') return q('dd[data-fact-v="evidence"]');
    if (key.indexOf('text:') === 0) return q('[data-fact="' + key.slice(5) + '"]');
    if (key === 'status' || key === 'group') return q('[data-fact="tags"]');
    if (key.indexOf('para:') === 0) return q('[data-para="' + key.slice(5) + '"]');
    if (ENTRY_KEY.test(key)) return q('li[data-entry="' + cssq(key) + '"]');
    if (key.indexOf('life:') === 0) return q('li[data-pe-line="' + cssq(key.slice(5)) + '"]');
    if (key.indexOf('conn:') === 0) { const [, rel, oid] = key.split(':'); return q('.fam-link[data-link="' + rel + '"][data-id="' + cssq(oid) + '"]'); }
    return null;
  }

  function undecorate(): void {
    root.querySelectorAll('.pe-abs, .pe-wait-b').forEach((x) => { x.remove(); });
    root.querySelectorAll('.pe-anchor, .pe-waiting').forEach((x) => { x.classList.remove('pe-anchor', 'pe-waiting'); });
    root.querySelectorAll<HTMLElement>('[data-pe-done]').forEach((x) => { delete x.dataset.peDone; delete x.dataset.peLine; });
  }
  /* the life story as one section, with a dialog of its own kind (profile-story.ts) */
  const story = storyEditing({
    id, profile: () => P, take: (p) => { P = p; }, admin, own, first, alive,
    pencil: () => { attach(anchorOf('narrative'), pen('narrative', 'the life story', 'data-story="edit"')); },
    show: (title, html) => { open = { key: 'text', item: '__story', remove: false, back: 'pe-pen-narrative', at: 'narrative' }; showDialog(title, html); },
    arm: (f) => { snapshot = formState(f); },
    source: () => src(), leave: () => { tryClose(); }, close: (said) => { close(said); },
    redraw: (said) => { redrawThen('pe-pen-narrative', 'narrative', said); }, stale: () => { stalePage = true; },
    lock: (btn, words) => { lockDlg(btn, words); }, unlock: () => { unlockDlg(); },
  });
  function decorate(): void {
    if (!P) return;
    const w = who(), P0 = P;
    for (const f of FACTS) {
      if (!f.editable(P0, w) || f.key === 'names' || !f.has(P0)) continue; /* an empty fact is added from "Add to this page" */
      attach(anchorOf(f.key), pen(f.key, f.label));
    }
    decorateDates();
    decoratePicture();
    story.decorate();
    decorateParagraphs();
    decorateNames();
    decorateFamily();
    decorateLife();
    marks();
    lock();
  }
  const fact = (key: string): FactDef | undefined => FACTS.find((x) => x.key === key);
  const can = (key: string): boolean => { const f = fact(key); return !!f && !!P && f.editable(P, who()); };
  /* the line of dates under the name is the one place the dates of birth and death are always reached from: whether or
     not the record has a row for them, and when the date is only an expected one */
  const datesKeys = (): string[] => ['born', 'died'].filter((k) => can(k) && (k === 'born' || !isLiving(P as ProfileEdit)));
  function decorateDates(): void {
    const keys = datesKeys();
    if (!keys.length) return;
    const born = fact('born') as FactDef, died = fact('died') as FactDef;
    attach(q('[data-fact="dates"]'), keys.length > 1 ? pen('dates', 'the dates of birth and death', 'data-dates="1"') : pen('dates', keys[0] === 'born' ? born.label : died.label, 'data-fact-edit="' + keys[0] + '"'));
  }
  /* born or died: asked when both may be changed */
  function whichDate(): void {
    open = { key: 'text', item: '__dates', remove: false, back: 'pe-pen-dates', at: 'dates' };
    showDialog('Which date?', '<ul class="pe-menu">' + datesKeys().map((k) => '<li><button type="button" class="pe-menu-b" data-when="' + k + '">' + esc(cap((fact(k) as FactDef).label)) + '</button></li>').join('') + '</ul><div class="pe-actions"><button type="button" class="btn quiet" id="pe-cancel">Cancel</button></div>');
    u.el('pe-cancel').addEventListener('click', () => { close(); });
  }
  /* the picture beside the name opens "Name, sex and picture": the whole circle is the button, with a mark at its foot */
  function decoratePicture(): void {
    const head = q('#ps-head');
    if (!head || !can('header') || head.querySelector('.pe-av')) return;
    head.classList.add('pe-anchor');
    head.insertAdjacentHTML('beforeend', '<span class="pe-abs pe-av-w"><button type="button" class="pe-pen pe-av" id="pe-pen-avatar" data-fact-edit="header" aria-label="Edit name, sex and picture" title="Edit name, sex and picture"><span class="pe-av-mark">' + PEN + '</span></button></span>');
  }

  /* other names: the pencil on "Also written as" (records.ts draws it after the page) */
  function decorateNames(): void {
    if (!P) return;
    const f = FACTS.find((x) => x.key === 'names');
    if (!f || !f.editable(P, who()) || q('#pe-pen-names')) return;
    const sec = anchorOf('names');
    if (sec) attach(sec, pen('names', f.label));
  }
  /* the narrative's paragraphs: a pencil at each (taking one away is in its dialog) */
  function decorateParagraphs(): void {
    if (!P || !P.paragraphs) return;
    const paras = P.paragraphs;
    root.querySelectorAll<HTMLElement>('[data-para]').forEach((el) => {
      const pv = paras.find((x) => String(x.index) === el.dataset.para);
      if (pv && pv.editable && !el.querySelector('.pe-pen')) attach(el, pen('para-' + pv.index, 'paragraph ' + (pv.index + 1) + ' of the life story', 'data-para-edit="' + pv.index + '"'));
    });
  }
  /* family connections: a pencil on each relative's card in the Family panel, and on a partner's "Married" row */
  const conns = (): ConnectionFact[] => (P && P.connections ? P.connections : []);
  function decorateFamily(): void {
    for (const c of conns()) {
      if (!c.person || !(c.editable || c.removable)) continue;
      const card = anchorOf('conn:' + c.relation + ':' + c.person.id);
      if (card && !card.querySelector('.pe-pen')) attach(card, pen(c.key, 'the link to ' + c.person.name + ', ' + c.role, 'data-conn="' + esc(c.key) + '"'));
      const dd = c.relation === 'partner' ? q('dd[data-fact-v="married:' + cssq(c.person.id) + '"]') : null;
      if (dd && !dd.querySelector('.pe-pen')) attach(dd, pen('m-' + c.person.id, 'the marriage to ' + c.person.name, 'data-conn="' + esc(c.key) + '"'));
    }
    /* "Parents not yet found" / "Mother not yet found": the card itself adds one; it keeps its size */
    const rules = P && P.lists && P.lists.connections, ghost = q('.p-rail .fam .chip.ghost:not(.pl-ghost)');
    if (rules && rules.parent.canAdd && ghost && !ghost.querySelector('.pl-addcover')) attach(ghost, '<button type="button" class="pl-addcover" data-conn-add="parent" aria-label="' + esc('Add a parent: ' + (ghost.textContent || '')) + '" title="Add a parent"><span aria-hidden="true">+ Add</span></button>');
  }
  /* A waiting link: a chip on the relative's card, over its edge, so the card keeps its size. One that would add
     someone has no card yet: a dashed one at the end of the panel, so nothing above it moves. A change sent from the
     other person's page is turned round (their parent is this page's child). */
  interface LinkWait { id: string; relation: AddRelation; kind: string; otherId: string; name: string; adds: boolean; words: string }
  function linkWaits(): LinkWait[] {
    if (!P) return [];
    const out: LinkWait[] = [], me = st.user ? st.user.personId : null;
    for (const x of P.review || []) {
      const l = (x.after || x.before) as { relation?: AddRelation; kind?: string; person?: { id: string; name: string }; newPerson?: { name: string }; coParent?: { id: string }; sharedParents?: ({ id: string } | null)[] } | null;
      if (!x.link || x.state !== 'waiting' || !l || !l.relation) continue;
      const here = x.personId === id;
      /* sent from the other parent's page: here it is a child */
      const byParent = !here && ((!!l.coParent && l.coParent.id === id) || (l.sharedParents || []).some((s) => !!s && s.id === id));
      const other = here || byParent ? l.person : x.person, name = other ? other.name : here || byParent ? (l.newPerson ? l.newPerson.name : '') : '';
      if (!name) continue;
      const relation: AddRelation = byParent ? 'child' : here || l.relation === 'partner' || l.relation === 'sibling' ? l.relation : l.relation === 'parent' ? 'child' : 'parent';
      const c = P.pending.find((p) => p.id === x.id);
      out.push({ id: x.id, relation, kind: byParent && l.relation === 'sibling' ? '' : l.kind || '', otherId: other ? other.id : '', name, adds: !x.before, words: linkWaitWords(c || { needs: x.needs, waitingOn: x.expected }, me) });
    }
    return out;
  }
  function famWaits(): void {
    const box = q('.p-rail .fam');
    if (!box) return;
    box.querySelectorAll<HTMLElement>('.fam-link').forEach((card) => { card.querySelectorAll('.pe-wait-b').forEach((b) => { b.remove(); }); card.classList.remove('pe-waiting'); });
    const by = new Map<HTMLElement, LinkWait[]>(), ghosts: string[] = [];
    for (const w of linkWaits()) {
      const card = w.otherId ? anchorOf('conn:' + w.relation + ':' + w.otherId) : null;
      if (card) by.set(card, (by.get(card) || []).concat(w));
      else if (w.adds) {
        const q0 = st.P[w.otherId];
        ghosts.push('<button type="button" class="chip ghost pl-ghost" data-waits="' + esc(w.id) + '">' + (q0 ? u.avatar(q0) : '') + '<span class="chip-t"><span class="chip-n">' + (w.otherId ? esc(w.name) : '<i>' + esc(w.name) + '</i>') + '</span><span class="chip-y">' + esc(cap(w.relation === 'sibling' ? (w.kind === 'half' ? 'half-brother or half-sister' : 'brother or sister') : w.kind ? kindWord(w.relation, w.kind) : w.relation)) + (w.otherId ? '' : ' · <i>not in the tree yet</i>') + '</span><span class="pl-chip">' + esc(w.words) + '</span></span></button>');
      }
    }
    by.forEach((list, card) => {
      card.classList.add('pe-waiting');
      attach(card, '<button type="button" class="pe-wait-b pl-wait" data-waits="' + esc(list.map((w) => w.id).join(' ')) + '" title="' + esc(list[0].words) + '">' + WAIT + '<span class="sr">' + esc(list[0].words) + ': the link to ' + esc(list[0].name) + '</span></button>');
    });
    /* written only when it differs: the panel is watched for changes */
    const want = ghosts.length ? '<p class="fam-label">Waiting to be added</p>' + ghosts.join('') : '';
    let slot = box.querySelector<HTMLElement>(':scope > .pl-waiting');
    if (!slot) { if (!want) return; box.insertAdjacentHTML('beforeend', '<div class="pl-waiting"></div>'); slot = box.querySelector<HTMLElement>(':scope > .pl-waiting'); }
    if (slot && slot.dataset.drawn !== want) { slot.dataset.drawn = want; slot.innerHTML = want; slot.hidden = !want; }
  }
  function headerWaits(): boolean {
    if (!P) return false;
    const h = P.header, can = P.can;
    return changeWaits(h.name, !!h.name.value, can) || changeWaits(h.birthSurname, !!h.birthSurname.value, can) || changeWaits(h.sex, h.sex.value !== 'U', can);
  }
  function bornWaits(): boolean {
    if (!P) return false;
    const b = P.born.value || {}, parts = P.born.parts;
    if (parts) return (!!b.d && parts.d === 'admin') || (!!b.p && parts.p === 'admin');
    return changeWaits(P.born, !!(b.d || b.p), P.can);
  }

  /* the lines of "A life over time": a pencil on each that may be changed (it arrives after the page) */
  const LIFE_ENTRIES = 'li[data-lk], li[data-lid], li[data-vital]';
  const byKey = (): Map<string, LifeItem[]> => { const m = new Map<string, LifeItem[]>(); (P ? P.life : []).forEach((l) => { const k = itemKey(l); m.set(k, (m.get(k) || []).concat(l)); }); return m; };
  function decorateLife(): void {
    const life = u.$('p-life');
    if (!P || !life) return;
    const keys = byKey(), seen = new Set<string>();
    life.querySelectorAll<HTMLElement>('li[data-pe-line]').forEach((li) => { seen.add(li.dataset.peLine || ''); });
    life.querySelectorAll<HTMLElement>(LIFE_ENTRIES).forEach((li) => {
      if (li.dataset.peDone) return;
      li.dataset.peDone = '1';
      /* "Born", "Died" and "Buried" are the record's own facts, dated or not: the same dialog as in the header */
      const vital = li.dataset.vital || '';
      if (vital && can(vital)) { attach(li, pen('life-' + vital, (fact(vital) as FactDef).label, 'data-fact-edit="' + vital + '"')); return; }
      const free = (list: LifeItem[] | undefined): LifeItem | undefined => (list || []).filter((x) => !seen.has(x.id))[0];
      const l = free(P!.life.filter((x) => x.id === li.dataset.lid)) || free(keys.get(li.dataset.lk || '')) || free(keys.get(li.dataset.lh || ''));
      if (!l) return;
      seen.add(l.id);
      li.dataset.peLine = l.id;
      if (l.editable) attach(li, pen('life-' + l.id, l.type === 'home' ? (l.place ? 'the home in ' + l.place : 'this home') : '“' + (l.title || l.text) + '”', 'data-line="' + esc(l.id) + '"'));
    });
    lifeEd.decorate();
    marks();
    lock();
  }
  /** Lines of the life the page does not show by themselves (they are reached from "Add to this page"). */
  function unshown(): LifeItem[] {
    const life = u.$('p-life'), seen = new Set<string>();
    if (life) life.querySelectorAll<HTMLElement>('li[data-pe-line]').forEach((li) => { seen.add(li.dataset.peLine || ''); });
    return P ? P.life.filter((l) => l.editable && !seen.has(l.id)) : [];
  }

  /* the waiting changes: a quiet mark on the fact they are about (its outline, and "Waiting" beside the pencil, which
     opens them); changes that add something new are counted on the bar */
  function marks(): void {
    if (!P) return;
    root.querySelectorAll('.pe-wait-b').forEach((x) => { x.remove(); });
    root.querySelectorAll('.pe-waiting').forEach((x) => { x.classList.remove('pe-waiting'); });
    const by = new Map<HTMLElement, string[]>();
    const put = (cid: string, at: HTMLElement | null): void => { if (at) by.set(at, (by.get(at) || []).concat(cid)); };
    /* a reviewer sees what waits for them, at its fact (`key`); anyone else their own waiting changes */
    const rv = reviewable();
    rv.forEach((x) => { put(x.id, anchorOf(keyAt(x.key || ''))); });
    for (const c of P.pending) { if (rv.some((x) => x.id === c.id)) continue; put(c.id, anchorOf(chipAt(c.op, sectionOf(c.op, P.life)))); }
    by.forEach((ids, el) => { el.classList.add('pe-anchor', 'pe-waiting'); el.insertAdjacentHTML('beforeend', '<button type="button" class="pe-wait-b" data-waits="' + esc(ids.join(' ')) + '" title="Waiting">' + WAIT + '<span class="sr">Waiting: ' + ids.length + ' suggested ' + (ids.length === 1 ? 'change' : 'changes') + '</span></button>'); });
    famWaits();
    const ids = rv.map((x) => x.id).concat(P.pending.filter((c) => !rv.some((x) => x.id === c.id)).map((c) => c.id)), n = rv.length ? 0 : ids.length, b = u.$('pe-waits');
    if (b) { b.hidden = !n; b.textContent = n === 1 ? '1 waiting' : n + ' waiting'; b.dataset.waits = ids.join(' '); }
  }
  /** The server's key of a fact (`field:born`, `life:<id>`, `connection:parent:<id>`…) → where it is on this page. */
  function keyAt(k: string): string {
    const [kind, rest] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
    if (kind === 'field') return rest === 'name' || (NAME_PARTS as readonly string[]).includes(rest) || rest === 'birthSurname' || rest === 'sex' ? 'header' : rest === 'living' ? 'died' : rest === 'group' ? 'status' : TEXT_FIELDS.indexOf(rest as TextField) >= 0 ? 'text:' + rest : rest;
    if (k === 'portrait') return 'header';
    if (kind === 'name') return 'names';
    if (kind === 'life') return rest === 'new' ? 'new' : 'life:' + rest;
    if (kind === 'paragraph') return rest === 'new' ? 'new' : 'para:' + rest;
    if (kind === 'connection') { const [rel, oid] = rest.split(':'); return oid === 'new' ? 'new' : 'conn:' + rel + ':' + oid; }
    return k;
  }
  /** The fact a waiting change is about (a change of several fields: the first). */
  function chipAt(op: ProfileOp, k: SectionKey): string {
    /* the life story is one section, also for a change sent as a paragraph or a summary */
    if (story.served() && (op.op.indexOf('paragraph-') === 0 || (op.op === 'fields' && ('narrative' in op.fields || 'summary' in op.fields)))) return 'narrative';
    const entry = lifeChipKey(op); if (entry) return entry;
    if (op.op === 'paragraph-add' || op.op === 'connection-add' || op.op === 'life-add' || op.op === 'name-add') return 'new';
    if (op.op === 'paragraph-edit' || op.op === 'paragraph-remove') return 'para:' + op.index;
    if (op.op === 'connection-edit' || op.op === 'connection-remove') return 'conn:' + op.relation + ':' + op.otherId;
    if (op.op === 'life-edit' || op.op === 'life-remove') return 'life:' + op.id;
    if (op.op === 'name-remove') return 'names';
    if (op.op === 'fields' && k === 'text') { const t = TEXT_FIELDS.find((x) => x in op.fields); return 'text:' + (t || 'summary'); }
    if (k === 'group') return 'status';
    return k;
  }
  /* while the dialog is open, nothing else on the page opens one */
  function lock(): void {
    root.querySelectorAll<HTMLButtonElement>('.pe-pen, .pe-wait-b').forEach((b) => { b.disabled = !!open; });
  }

  function lineOf(item: string | null): LifeItem | null { return P && item && item !== 'new' ? P.life.find((l) => l.id === item) || null : null; }
  function actions(save: string, danger?: boolean): string {
    return '<div class="pe-actions"><button type="submit" class="btn' + (danger ? ' danger' : '') + '" id="pe-save">' + esc(save) + '</button><button type="button" class="btn quiet" id="pe-cancel">Cancel</button></div>';
  }
  const formOpen = (inner: string): string => '<form class="form pe-form" id="pe-form" novalidate>' + u.formTop() + inner + '</form>';
  function yearBox(fid: string, label: string, v: number | null | undefined): string { return field({ id: fid, label, optional: true, value: v ? String(v) : '', cls: 'pe-year', attrs: YEAR_ATTRS }); }

  /* the reason of a removal: a member says a few words; for an administrator it is optional, with one-tap choices
     (`must`: emptying someone's own words is the one removal that needs it from them too) */
  const WHY_CHOICES = ['Entered by mistake', 'Duplicate', 'Not about this person'];
  function whyField(must = !admin()): string {
    if (!admin()) return field({ id: 'pe-why', label: 'Why?', textarea: true, rows: 2, required: true, hint: 'A few words for the record, such as “It was a mistake” or “I never lived there”.', attrs: ' maxlength="300"' });
    return '<div class="field"><label for="pe-why">Why?' + (must ? '' : ' <span class="opt">(optional)</span>') + '</label><div class="pv-chips pe-why-chips" role="group" aria-label="Reasons to choose from">' + WHY_CHOICES.map((w) => '<button type="button" class="pv-chip" data-why="' + esc(w) + '">' + esc(w) + '</button>').join('') + '</div>' +
      '<input type="text" id="pe-why" maxlength="300" autocomplete="off" aria-describedby="pe-why-err" placeholder="Or say why in a few words"' + (must ? ' required aria-required="true"' : '') + '><p class="field-err" id="pe-why-err" hidden></p></div>';
  }
  const connOf = (key: string | null): ConnectionFact | null => conns().find((c) => c.key === key) || null;
  /* someone being added: the relation, who (chosen in the dialog), and what the member confirmed */
  let adding: { relation: AddRelation; choice: PersonChoice; kind?: string; allowDuplicate?: true; allowUnusual?: true } | null = null;
  /* a change of a link's kind or dates whose unusual dates the person has confirmed */
  let unusualOk = false, coPick: Picker | null = null;
  const choiceName = (c: PersonChoice): string => ('newPerson' in c ? c.newPerson.name : st.P[c.personId] ? st.P[c.personId].name : 'them');
  /* who is being added, in a line (written again when the namesake step changes who) */
  const addingLead = (): string => (!adding ? '' : 'Adding ' + ('newPerson' in adding.choice ? '<i>' + esc(adding.choice.newPerson.name) + '</i> (not in the tree yet)' : '<b>' + esc(choiceName(adding.choice)) + '</b>') + ' as ' + (adding.relation === 'partner' ? 'the partner' : adding.relation === 'sibling' ? 'a brother or sister' : 'a ' + adding.relation) + ' of ' + esc(first()) + '.');
  /* any administrator, their own page included: no reason is asked for, and a link shows at once */
  const boss = (): boolean => !!st.user && st.user.isAdmin;
  function connForm(): string {
    if (!P || !open) return '';
    const c = connOf(open.item), rel: AddRelation = c ? c.relation : adding ? adding.relation : 'parent';
    if (open.remove && c && c.person) {
      return formOpen('<p class="pe-q">Remove the link between <b>' + esc(first()) + '</b> and <b>' + esc(c.person.name) + '</b> (' + esc(c.role) + ')? Both stay in the tree; only this link goes.' + (admin() ? '' : ' An administrator checks every removal.') + '</p>' + whyField() + actions('Remove the link', true));
    }
    const lead = c && c.person ? '<p class="pe-q">The link to <b>' + esc(c.person.name) + '</b>, ' + esc(c.role) + '.</p>'
      : adding ? '<p class="pe-q" id="pl-lead">' + addingLead() + '</p>' : '';
    const end = (body: string): string => formOpen(lead + body + src() + actions(c ? 'Save' : 'Add the link'));
    if (!c && adding && adding.relation === 'sibling') return end(siblingQuestions());
    const kind = c ? c.kind : (adding && adding.kind) || (rel === 'partner' ? 'marriage' : 'birth');
    const kinds = field({ id: 'pe-ck', label: rel === 'partner' ? 'They were' : 'What kind of ' + (rel === 'parent' ? 'parent' : 'child'), options: kindsOf(rel as Relation), value: kind });
    if (rel === 'partner') return end(kinds + partnerQuestions(c));
    return end(kinds + (!c && rel === 'child' ? coParentQuestion() : ''));
  }
  /* one choice among a few, each a line that is easy to tap */
  const pick = (name: string, value: string, words: string, small: string, on: boolean): string => '<label class="srcf-opt"><input type="radio" name="' + name + '" value="' + esc(value) + '"' + (on ? ' checked' : '') + '><span><b>' + esc(words) + '</b>' + (small ? '<small>' + esc(small) + '</small>' : '') + '</span></label>';
  const picked = (name: string): string => { const r = document.querySelector<HTMLInputElement>('#pe-form input[name="' + name + '"]:checked'); return r ? r.value : ''; };
  const choices = (id: string, legend: string, inner: string, hidden?: boolean): string => '<fieldset class="group pl-choices" tabindex="-1" id="' + id + '"' + (hidden ? ' hidden' : '') + '><legend>' + esc(legend) + '</legend><div class="srcf-opts">' + inner + '</div><p class="field-err" id="' + id + '-err" hidden></p></fieldset>';
  const otherId = (): string => (adding && 'personId' in adding.choice ? adding.choice.personId : '');
  /* this person's partners, those of now first */
  function partnerChoices(): { id: string; name: string; label: string }[] {
    const ids = conns().filter((c) => c.relation === 'partner' && c.person && c.person.id !== otherId()).map((c) => c.person!.id);
    return partnerLines(id, ids, st.P[id] && st.P[id].unions, (x) => st.P[x]).map((l) => {
      const c = conns().find((x) => x.relation === 'partner' && x.person && x.person.id === l.id)!;
      return { id: l.id, name: c.person!.name, label: l.label || cap(c.role) };
    });
  }
  /* "Who is the other parent?": sent as `coParentId`, so that the child is linked to both in one change */
  function coParentQuestion(): string {
    const list = partnerChoices();
    return choices('pe-co', 'Who is the other parent?', list.map((x) => pick('pe-co', x.id, x.name, x.label, false)).join('') +
      pick('pe-co', '__else', 'Someone else', 'Find them in the tree', false) + pick('pe-co', '__none', 'Not known', 'Only ' + first() + ' is recorded for now', !list.length), adding!.kind === 'step') +
      '<div class="field" id="pe-co-else" hidden></div>';
  }
  /* the birth parents on record: whom a brother or sister may share */
  function birthParents(): string[] {
    const other = conns().filter((c) => c.relation === 'parent' && c.person && c.kind !== 'birth').map((c) => c.person!.id);
    return ((st.P[id] && st.P[id].parents) || []).filter((x) => !!st.P[x] && other.indexOf(x) < 0);
  }
  function siblingQuestions(): string {
    const parents = birthParents(), names = parents.map((x) => st.P[x].name).join(' and ');
    return choices('pe-sib', 'Which parents do they share?', pick('pe-sib', 'full', 'Full brother or sister', parents.length > 1 ? 'A child of ' + names : 'Shares ' + names, true) + pick('pe-sib', 'half', 'Half-brother or half-sister', 'Shares one parent', false)) +
      choices('pe-half', 'The parent they share', parents.map((x) => pick('pe-half', x, st.P[x].name, '', parents.length === 1)).join(''), true) +
      '<p class="note">For a step or adoptive brother or sister, add them on that parent’s page, as their child.</p>';
  }
  /* when and where it began, and whether and how it ended */
  function partnerQuestions(c: ConnectionFact | null): string {
    const st0 = c && c.start ? c.start : { d: null, p: null }, en0 = endOf(c), ended = !!(en0.d || en0.reason || en0.p);
    const union = c && c.person ? ((st.P[id] && st.P[id].unions) || []).find((x) => x.id === c.person!.id) : undefined;
    const byDeath = !ended && union && union.end && union.end.by === 'death' ? (union.end.who && st.P[union.end.who] ? st.P[union.end.who].name : '') : '';
    return dateField('pe-cs', 'When they married or got together', false, st0.d || '', { sure: true }) + placeField('pe-cp', 'Where', { value: st0.p || '' }) +
      '<fieldset class="group pe-sex"><legend>Did it end?</legend>' + (byDeath ? '<p class="hint">' + esc(byDeath) + ' has died, so it already shows as ended by that death. Answer No unless it ended before.</p>' : '') +
      '<div class="pe-radios"><label class="pe-radio"><input type="radio" name="pe-ended" value="no"' + (ended ? '' : ' checked') + '> No</label><label class="pe-radio"><input type="radio" name="pe-ended" value="yes"' + (ended ? ' checked' : '') + '> Yes</label></div></fieldset>' +
      '<div class="pl-end" id="pe-end"' + (ended ? '' : ' hidden') + '>' + field({ id: 'pe-cr', label: 'How it ended', options: ([['', 'Choose how']] as readonly (readonly [string, string])[]).concat(END_REASONS), value: en0.reason || '' }) +
      dateField('pe-ce', 'When it ended', false, en0.d || '', { sure: true }) + placeField('pe-ep', 'Where it ended', { value: en0.p || '' }) + '</div>';
  }
  const endOf = (c: ConnectionFact | null): { d: string | null; reason: string | null; p: string | null } => ({ d: (c && c.end && c.end.d) || null, reason: (c && c.end && c.end.reason) || null, p: (c && c.end && c.end.p) || null });

  function form(k: SectionKey): string {
    if (!P || !open) return '';
    const h = P.header;
    if (k === 'conn') return connForm();
    if (open.remove) {
      const f = fieldKeyOf(open), l = lineOf(open.item), pw = k === 'para' ? paraOf(open.item) : null;
      const what = f ? '' : k === 'names' ? (h.names.find((n) => n.id === open!.item) || { full: '' }).full : pw ? '“' + (pw.text.replace(/<[^>]*>/g, '').slice(0, 80)) + (pw.text.length > 80 ? '…' : '') + '”' : l ? lineWords(l) : '';
      const lead = '<p class="pe-q">' + (what ? 'Remove <b>' + esc(what) + '</b> from ' + yourPage() + '?' : 'The page will no longer say it.') + '</p>';
      /* emptying a fact is a change like any other: a member says how they know, as for one */
      return formOpen(lead + (f && !admin() ? (k === 'about' ? '' : src()) : whyField()) + actions('Remove', true));
    }
    if (k === 'header') {
      const pics = h.pictures.filter((x) => x.canBePortrait);
      /* the small square is served only for a picture that is a portrait: the others show the whole picture */
      const shown = (x: (typeof pics)[number]): string => (!x.chosen && String((factOf(P!, 'picture:' + x.mediaId)?.value as { url?: string } | null | undefined)?.url || '')) || x.url || pictureUrl(x.photo);
      const whose = own() ? 'your' : 'their', choose = !own() && !admin() ? '<p class="note">Only ' + esc(first()) + ' or an administrator chooses the profile picture.</p>' : pics.length
        ? '<fieldset class="group pe-pics"><legend>Profile picture</legend><p class="hint" id="pe-pic-hint">Choose one of ' + whose + ' pictures. The square cut from it shows beside ' + whose + ' name.</p><div class="pe-pic-row">' +
          pics.map((x, i) => '<label class="pe-pic"><input type="radio" name="pe-pic" value="' + esc(x.mediaId) + '"' + (x.chosen ? ' checked' : '') + ' aria-describedby="pe-pic-hint"><img src="' + esc(shown(x)) + '" alt=""><span>' + esc(x.caption || 'Picture ' + (i + 1)) + '</span></label>').join('') + '</div></fieldset>'
        : own() ? '<p class="note">To choose a profile picture, first add a picture of yourself on <a href="#my-story-pictures">My story</a>.</p>'
        : '<p class="note">There is no picture of ' + esc(first()) + ' to choose yet. Pictures are added and tagged in <a href="#photos">Photos</a>.</p>';
      const parts = nameShown(), auto = (v: string): string => ' autocomplete="' + (own() ? v : 'off') + '"';
      /* one the server worked out is only shown, as the placeholder: the box stays empty unless the person types */
      const worked = (!h.birthSurname.value && h.birthSurname.derived) || '';
      const bsBox = field({ id: 'pe-bs', label: parts ? 'Last name at birth' : 'Surname at birth', optional: true, value: h.birthSurname.value || '',
        hint: worked ? 'Worked out from a parent’s name: ' + esc(worked) + '. Type it here to record it, or leave it.' : 'If it was different, for example before marriage.',
        attrs: (worked ? ' placeholder="' + esc(worked) + '"' : '') + ' maxlength="200" autocomplete="off"' });
      /* ADD-A-PICTURE SLOT: adding a new picture from this dialog goes into `#pe-addpic`, under the chooser
         (profile-life-edit.ts fills it, `headerPicture`) */
      const picture = '<div class="pe-picture">' + choose + '<div id="pe-addpic" data-slot="add-picture"></div></div>';
      const pictureFirst = ((own() || admin()) && pics.length > 0) || open.back === 'pe-pen-avatar';
      /* the name in parts; one box for the whole name where the server knows no parts */
      return formOpen((pictureFirst ? picture : '') + (parts
        ? field({ id: 'pe-given', label: 'First and middle names', value: parts.given, attrs: ' maxlength="120"' + auto('given-name') }) +
          field({ id: 'pe-surname', label: 'Last name', value: parts.surname, attrs: ' maxlength="100"' + auto('family-name') }) + bsBox +
          '<div class="pe-years">' + field({ id: 'pe-suffix', label: 'Suffix', optional: true, hint: 'Jr., III', value: parts.suffix, attrs: ' maxlength="40" autocomplete="off"' }) +
          field({ id: 'pe-nick', label: 'Known as', optional: true, hint: 'A nickname', value: parts.nickname, attrs: ' maxlength="80" autocomplete="off"' }) + '</div>' +
          '<p class="pe-count" id="pe-shows" aria-live="polite">Shows as: ' + esc(h.name.value) + '</p>'
        : field({ id: 'pe-name', label: 'Name on ' + yourPage(), value: h.name.value, required: true, hint: own() ? 'As the family knows you, for example “Kit Alder”.' : 'As the family knows them, for example “Kit Alder”.', attrs: ' maxlength="200" autocomplete="' + (own() ? 'name' : 'off') + '"' }) + bsBox) +
        '<fieldset class="group pe-sex"><legend>Sex</legend><div class="pe-radios">' + ([['F', 'Female'], ['M', 'Male'], ['U', 'Not recorded']] as const).map((x) => '<label class="pe-radio"><input type="radio" name="pe-sex" value="' + x[0] + '"' + (h.sex.value === x[0] ? ' checked' : '') + '> ' + x[1] + '</label>').join('') + '</div></fieldset>' +
        (pictureFirst ? '' : picture) + src() + actions('Save'));
    }
    if (k === 'names') {
      /* the names there are, each with "Take away" where it may be, then a new one */
      const rows = h.names.map((n) => '<li><span><b>' + esc(n.full) + '</b> <span class="pe-nk">' + esc(NAME_KIND_WORDS[n.kind] || n.kind) + (n.fromYear ? ', from ' + n.fromYear : '') + '</span></span>' + (n.editable ? '<button type="button" class="pe-drop" data-drop="' + esc(n.id) + '">Remove<span class="sr"> the name ' + esc(n.full) + '</span></button>' : '') + '</li>').join('');
      return formOpen((rows ? '<ul class="pe-names">' + rows + '</ul><p class="pe-sub">Add another</p>' : '') + field({ id: 'pe-nk', label: 'What kind of name', options: NAME_KINDS.map((x) => [x, NAME_KIND_WORDS[x]] as const), value: 'married' }) +
        field({ id: 'pe-nf', label: 'The name in full', required: true, hint: 'For example “Kit Rowan”.', attrs: ' maxlength="200" autocomplete="off"' }) +
        yearBox('pe-ny', 'From the year', null) + src() + actions('Add the name'));
    }
    if (k === 'about' && !own()) {
      /* an administrator may only take someone's own words away, saying why */
      return formOpen('<p class="pe-q">Take ' + esc(first()) + '’s own words away from the page? Only ' + esc(first()) + ' writes them; you can empty them, and the reason is kept.</p>' +
        whyField(true) + actions('Take the words away', true));
    }
    const P0 = P;
    if (k === 'died') {
      const d = P0.died.value || {}, report = !!P0.died.report || (isLiving(P0) && !admin());
      return formOpen((report ? '<p class="pe-report">This goes to the administrators only. ' + esc(first()) + ' is not told.</p>' : '') +
        dateField('pe-dd', 'Date of death', false, dateIn(d.d || ''), { sure: true }) +
        placeField('pe-dp', 'Place of death', { value: d.p || '', cc: d.cc, rg: d.rg }) +
        (isLiving(P0) ? '<label class="pe-radio"><input type="checkbox" id="pe-dx"> ' + esc(first()) + ' has died, and the date is not known</label>' : '') + src() + actions(report ? 'Send the report' : 'Save'));
    }
    if (k === 'buried') {
      const b = P0.buried.value || {};
      return formOpen(placeField('pe-bup', 'Where they are buried', { value: b.p || '', hint: 'The town, or the cemetery and its town. Please do not enter a street address.' }) +
        field({ id: 'pe-bu', label: 'A memorial page', optional: true, type: 'url', value: b.u || '', hint: 'The address of a grave or memorial page online, starting with https://.', attrs: ' maxlength="2000" autocomplete="off" spellcheck="false" inputmode="url"' }) + src() + actions('Save'));
    }
    if (k === 'text') {
      const tk = (open.item || 'summary') as TextField, t = textOf(P0, tk) || '';
      return formOpen(field({ id: 'pe-tv', label: cap(TEXT_WORDS[tk]), textarea: true, rows: tk === 'summary' ? 3 : 5, value: t, hint: 'Plain text. Leave it empty to take it away.', attrs: ' maxlength="' + TEXT_MAX + '"' }) + src() + actions('Save'));
    }
    if (k === 'para') {
      const pw = paraOf(open.item);
      return formOpen(field({ id: 'pe-pv', label: pw ? 'Paragraph ' + (pw.index + 1) : 'A new paragraph', textarea: true, rows: 6, value: pw ? pw.text.replace(/<[^>]*>/g, '') : '', hint: 'Plain text, as it should read in the life story.', attrs: ' maxlength="' + TEXT_MAX + '"' }) + src() + actions(pw ? 'Save' : 'Add the paragraph'));
    }
    if (k === 'status') {
      return formOpen(field({ id: 'pe-status', label: 'How sure the record is', options: GRADES, value: P0.status ? P0.status.value : 'unknown', hint: 'Your judgement as an administrator: it shows as the mark beside the name.' }) + actions('Save'));
    }
    if (k === 'about') {
      const t = P.about.value || '';
      return formOpen(field({ id: 'pe-about', label: 'In your own words', textarea: true, rows: 7, value: t, hint: 'Plain text: what you do, where you grew up, what you would like the family to know. It shows on your page above the family research.', attrs: ' maxlength="' + (ABOUT_MAX + 200) + '"' }) +
        '<p class="pe-count" id="pe-about-n">' + esc(countWords(t.length, ABOUT_MAX)) + '</p>' + actions('Save'));
    }
    if (k === 'born') {
      const b = P.born.value || {}, x = expecting();
      return formOpen(dateField('pe-bd', 'Date of birth', false, dateIn(x.date), { sure: true, hint: 'The year is enough. Add the month and the day if you like.' }) +
        (x.offer ? '<label class="pe-radio pe-expect"><input type="checkbox" id="pe-bx"' + (x.on ? ' checked' : '') + '> Not born yet: this is when the baby is expected</label>' : '') +
        placeField('pe-bp', 'Place of birth', { value: b.p || '', cc: b.cc, rg: b.rg, hint: 'The country, the state or region, then the town or city. Please do not enter a street address.' }) +
        src() + actions('Save'));
    }
    const l = lineOf(open.item);
    if (k === 'homes') {
      return formOpen(placeField('pe-place', 'Where it was', { required: true, value: l ? l.place : '', hint: 'The country, the state or region, then the town or city. Please do not enter a street address.' }) +
        '<div class="pe-years">' + yearBox('pe-from', 'From', l ? l.fromYear : null) + yearBox('pe-to', 'To', l ? l.toYear : null) + '</div>' +
        field({ id: 'pe-text', label: 'Anything to add', optional: true, value: l ? l.text : '', hint: 'For example “With my grandparents”.', attrs: ' maxlength="600" autocomplete="off"' }) +
        src() + actions(l ? 'Save' : 'Add the home'));
    }
    if (k === 'events') {
      const story = !!l && isStoryLine(l), kind = l ? l.kind : 'education';
      const kindBox = l && !isEventKind(l.kind) ? '<p class="pe-kind-fixed"><b>Kind</b> ' + esc(eventWord(l.kind)) + '</p>' : field({ id: 'pe-kind', label: 'What kind of event', options: EVENT_KINDS, value: kind });
      return formOpen(kindBox + field({ id: 'pe-title', label: 'What happened', required: true, value: l ? l.title || l.text : '', hint: 'In a few words: “Started at Millbrook High School”, “Confirmed at St Mary’s”.', attrs: ' maxlength="' + (story ? 600 : 200) + '" autocomplete="off"' }) +
        dateField('pe-date', 'When', false, l ? dateIn(l.date) : '', { sure: true }) +
        placeField('pe-place', 'Where', { value: l ? l.place : '' }) +
        (story ? '' : field({ id: 'pe-org', label: 'School, church, regiment or other organisation', optional: true, value: l ? l.organization : '', attrs: ' maxlength="200" autocomplete="off"' }) +
          field({ id: 'pe-text', label: 'A sentence about it', optional: true, textarea: true, rows: 2, value: l ? l.text : '', attrs: ' maxlength="600"' })) +
        src() + actions(l ? 'Save' : 'Add the event'));
    }
    const fy = l ? yearOfText(l.date) : null, ty = l ? yearOfText(l.end) : null;
    return formOpen(field({ id: 'pe-title', label: 'What the work was', required: true, value: l ? l.title : '', hint: 'For example “Teacher” or “Nurse at the county hospital”.', attrs: ' maxlength="200" autocomplete="off"' }) +
      field({ id: 'pe-org', label: 'Employer', optional: true, value: l ? l.organization : '', attrs: ' maxlength="200" autocomplete="off"' }) +
      placeField('pe-place', 'Where', { value: l ? l.place : '' }) +
      '<div class="pe-years">' + yearBox('pe-from', 'From', fy) + yearBox('pe-to', 'To', ty) + '</div>' +
      field({ id: 'pe-text', label: 'A sentence about it', optional: true, textarea: true, rows: 2, value: l ? l.text : '', attrs: ' maxlength="600"' }) +
      src() + actions(l ? 'Save' : 'Add the work'));
  }
  /* the parts of the name as the page has them, or null where the answer carries none */
  function nameShown(): NameParts | null {
    const h = P && P.header;
    if (!h || !h.given || !h.surname || !h.suffix || !h.nickname) return null;
    return { given: h.given.value || '', surname: h.surname.value || '', suffix: h.suffix.value || '', nickname: h.nickname.value || '' };
  }
  const nameTyped = (): NameParts => ({ given: val('pe-given'), surname: val('pe-surname'), suffix: val('pe-suffix'), nickname: val('pe-nick') });
  /* a baby not born yet: the record writes "Expected Jan 2027" (on the born field, else in the years under the name).
     The date control shows the date itself, and a box says that it is only expected. */
  function expecting(): { offer: boolean; on: boolean; date: string } {
    const now = (P && P.born.value && P.born.value.d) || '';
    const said = now ? expectedRest(now) : expectedRest((st.P[id] && st.P[id].years) || '');
    return { offer: !!P && isLiving(P) && (!now || said !== null), on: said !== null, date: said === null ? now : said };
  }
  function yearOfText(s: string): number | null { const m = /\b(\d{4})\b/.exec(s || ''); return m ? Number(m[1]) : null; }

  function wireForm(k: SectionKey): void {
    const f = u.el('pe-form', HTMLFormElement);
    places = u.$('pe-place-box') ? placeWire('pe-place') : u.$('pe-bp-box') ? placeWire('pe-bp') : u.$('pe-dp-box') ? placeWire('pe-dp') : u.$('pe-bup-box') ? placeWire('pe-bup') : null;
    if (u.$('pe-dd-box')) dateWire('pe-dd');
    if (u.$('pe-cs-box')) dateWire('pe-cs');
    if (u.$('pe-ce-box')) dateWire('pe-ce');
    if (u.$('pe-cp-box')) places = placeWire('pe-cp');
    endPlace = u.$('pe-ep-box') ? placeWire('pe-ep') : null;
    srcCtl = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    if (u.$('pe-bd-box')) { dateWire('pe-bd'); if (P && isLiving(P) && parseDate(dateIn(expecting().date)).sure === 'exact') dateSureLock('pe-bd', true); }
    if (u.$('pe-date-box')) dateWire('pe-date');
    if (k === 'events') wireMove();
    const about = u.$('pe-about', HTMLTextAreaElement);
    if (about) {
      const n = u.el('pe-about-n');
      about.addEventListener('input', () => { const len = about.value.length; n.textContent = countWords(len, ABOUT_MAX); n.classList.toggle('over', len > ABOUT_MAX); n.setAttribute('aria-live', len > ABOUT_MAX - 100 ? 'polite' : 'off'); });
    }
    const nk = u.$('pe-nk', HTMLSelectElement);
    if (nk) { const yr = u.el('pe-ny').closest<HTMLElement>('.field'); const fit = (): void => { if (yr) yr.hidden = nk.value !== 'married'; }; nk.addEventListener('change', fit); fit(); }
    if (k === 'conn') wireLink(f);
    if (k === 'header' && !open?.remove) lifeEd.headerPicture(f);
    const shows = u.$('pe-shows'), parts = nameShown();
    if (shows && P && parts) {
      const shown = { name: P.header.name.value, birthSurname: P.header.birthSurname.value ?? P.header.birthSurname.derived ?? null, ...parts };
      f.addEventListener('input', () => { const words = 'Shows as: ' + showsAs(shown, nameTyped()); if (shows.textContent !== words) shows.textContent = words; });
    }
    u.el('pe-cancel').addEventListener('click', () => { tryClose(); });
    f.addEventListener('submit', (e) => { e.preventDefault(); save(k, f); });
    snapshot = formState(f);
  }
  /* "A move" asks where they moved to. An event keeps one place, so where from is said in "What happened". */
  function wireMove(): void {
    const kind = u.$('pe-kind', HTMLSelectElement), l = lineOf(open ? open.item : null);
    const legend = u.$('pe-place-box')?.querySelector('legend')?.firstChild, hint = u.$('pe-title-hint');
    if (!legend || !hint) return;
    const where = legend.nodeValue, what = hint.textContent;
    const fit = (): void => {
      const move = (kind ? kind.value : l ? l.kind : '') === 'migration';
      legend.nodeValue = move ? 'Where to ' : where;
      hint.textContent = move ? 'Say where from and where to, for example “Moved from Ashby to Millbrook”.' : what;
    };
    if (kind) kind.addEventListener('change', fit);
    fit();
  }
  /* a link's dialog says in its own words what saving does; "Remove this link" says that only the link goes */
  function wireLink(f: HTMLFormElement): void {
    if (!P || !open) return;
    const c = connOf(open.item), box = u.el('pe-dlg-b'), rel = c ? c.relation : adding ? adding.relation : 'parent';
    const other = c && c.person ? A.firstName(c.person) : adding ? A.firstName({ name: choiceName(adding.choice) }) : '';
    const rule = P.lists && P.lists.connections ? P.lists.connections[rel === 'sibling' ? 'child' : rel] : null;
    const what = box.querySelector('.pe-what');
    const newOne = !c && !!adding && 'newPerson' in adding.choice;
    /* who is asked: a brother or sister is the shared parents' to say; a child of two, both parents' */
    const say = (): void => {
      if (!what || !open) return;
      const co = picked('pe-co'), coName = co === '__else' ? (coPick && coPick.get() ? A.firstName(coPick.get()!) : '') : co && co !== '__none' && st.P[co] ? A.firstName(st.P[co]) : '';
      const coShown = !u.$('pe-co')?.hidden && coName;
      what.textContent = !boss() && !open.remove && rel === 'sibling' && !newOne ? 'The parents they share, and ' + other + ', or whoever answers for them, are asked to agree. An administrator answers if nobody can.'
        : !boss() && !open.remove && coShown ? (newOne ? 'An administrator checks someone new before they show. ' + coName + ' is asked to agree too.' : (own() ? coName + ' and ' + other : first() + ', ' + coName + ' and ' + other) + ', or whoever answers for them, are asked to agree. An administrator answers if nobody can.')
          : linkWhat({ admin: boss(), own: own(), remove: open.remove, add: c || !adding ? null : newOne ? 'new' : 'person', onChange: c ? c.onChange : rule ? rule.onChange : 'admin', alsoAdmin: c ? !!c.alsoAdmin : false, first: first(), other });
    };
    coPick = null;
    const elseBox = u.$('pe-co-else');
    if (elseBox) coPick = personPicker(elseBox, { id: 'pe-co-who', label: 'The other parent', placeholder: 'Type a name', exclude: [id, otherId()].filter(Boolean), onChange: () => { say(); } });
    /* the parts that belong to an answer are shown with it */
    const fit = (): void => {
      if (elseBox) elseBox.hidden = picked('pe-co') !== '__else' || !!u.$('pe-co')?.hidden;
      const co = u.$('pe-co'); if (co) co.hidden = val('pe-ck') === 'step';
      const half = u.$('pe-half'); if (half) half.hidden = picked('pe-sib') !== 'half';
      const en = u.$('pe-end'); if (en) en.hidden = picked('pe-ended') !== 'yes';
      say();
    };
    f.addEventListener('change', (e) => {
      /* what was said to be missing is no longer, once it is chosen */
      const t = e.target, key = t instanceof HTMLInputElement && t.type === 'radio' ? t.name : t instanceof HTMLSelectElement ? t.id : '';
      const said = key ? u.$(key + '-err') : null;
      if (said) { said.hidden = true; u.$(key)?.removeAttribute('aria-invalid'); }
      fit();
    });
    if (!open.remove) fit(); else say();
    if (open.remove) {
      u.el('pe-dlg-t').textContent = 'Remove this link?';
      const label = f.querySelector('label[for="pe-why"]');
      if (label && boss()) label.innerHTML = 'Why? <span class="opt">(optional)</span>';
      return;
    }
    const rm = box.querySelector('[data-pe-remove]'), acts = f.querySelector('.pe-actions');
    if (rm && acts && c && c.person) {
      rm.textContent = 'Remove this link';
      acts.insertAdjacentHTML('beforebegin', '<p class="note pl-keep">“Remove this link” takes away only the link: ' + esc(c.person.name) + ' stays in the tree.</p>');
    }
  }
  function formState(f: HTMLFormElement): string {
    return JSON.stringify(Array.from(f.querySelectorAll<HTMLInputElement>('input, select, textarea')).map((x) => (x.type === 'radio' || x.type === 'checkbox' ? x.checked : x.value)));
  }
  /** a form with something typed into it that is not saved */
  function dirty(): boolean { const f = u.$('pe-form', HTMLFormElement); return !!f && formState(f) !== snapshot; }

  /* ---------- opening and closing ---------- */
  function lineOf2(lid: string): LifeItem | null { return P ? P.life.find((l) => l.id === lid) || null : null; }
  function sectionKeyOf(l: LifeItem): SectionKey { return l.type === 'home' ? 'homes' : l.type === 'work' ? 'work' : 'events'; }
  function onClick(e: Event): void {
    const b = u.hit<HTMLButtonElement>(e, 'button');
    if (!b || b.disabled) return;
    if (lifeEd.click(b)) return;
    if (b.dataset.withdraw) { withdraw(b); return; }
    if (b.dataset.why) { const w = u.$('pe-why', HTMLInputElement); if (w) { w.value = b.dataset.why; w.focus(); } return; }
    if (b.dataset.rvwhy) {
      const w = u.$('pe-rv-why', HTMLTextAreaElement), e0 = u.$('pe-rv-err');
      if (w) { w.value = b.dataset.rvwhy; w.removeAttribute('aria-invalid'); if (e0) e0.hidden = true; if (window.matchMedia('(pointer: fine)').matches) w.focus(); }
      if (b.parentElement) Array.from(b.parentElement.children).forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); });
      return;
    }
    if (b.dataset.rv || (b.dataset.ccExist && open && open.item === '__review')) { reviewClick(b); return; }
    if (b.dataset.story || b.dataset.menu === 'story') { story.click(b); return; }
    if (b.dataset.menu) { fromMenu(b.dataset.menu); return; }
    if (b.dataset.dates) { if (!open) whichDate(); return; }
    if (b.dataset.when) { begin({ key: b.dataset.when as SectionKey, item: null, remove: false, back: 'pe-pen-dates', at: b.dataset.when }); return; }
    if (b.hasAttribute('data-pe-remove') && open) { begin({ ...open, remove: true }); return; }
    if (b.closest('.pe-actions')) return; /* Save and Cancel have their own */
    if (b.dataset.waits && !open) { waitingDialog(b.dataset.waits.split(' ')); return; }
    /* inside the names form: "Take away" beside a name turns the form into the question why */
    if (open && open.key === 'names' && b.dataset.drop && b.closest('#pe-form')) { begin({ key: 'names', item: b.dataset.drop, remove: true, back: open.back, at: 'names' }); return; }
    if (b.dataset.conn && b.closest('.pe-menu')) { const c = connOf(b.dataset.conn); if (c && c.person) begin({ key: 'conn', item: c.key, remove: false, back: 'pe-add', at: 'conn:' + c.relation + ':' + c.person.id }); return; }
    if (open && !(b.dataset.line && b.closest('.pe-menu'))) return;
    if (b.dataset.line && b.closest('.pe-menu')) { const l = lineOf2(b.dataset.line); if (l) begin({ key: sectionKeyOf(l), item: l.id, remove: false, back: 'pe-add', at: 'life:' + l.id }); return; }
    const fk = b.dataset.factEdit;
    if (fk) { const f = FACTS.find((x) => x.key === fk); if (f) begin({ key: f.form, item: f.form === 'names' ? 'new' : f.form === 'text' ? fk.slice(5) : null, remove: false, back: b.id, at: fk }); }
    else if (b.dataset.conn) { const c = connOf(b.dataset.conn); if (c && c.person) begin({ key: 'conn', item: c.key, remove: false, back: b.id, at: 'conn:' + c.relation + ':' + c.person.id }); }
    else if (b.dataset.connDrop) { const c = connOf(b.dataset.connDrop); if (c && c.person) begin({ key: 'conn', item: c.key, remove: true, back: b.id, at: 'conn:' + c.relation + ':' + c.person.id }); }
    else if (b.dataset.connAdd) addLink(b.dataset.connAdd as Relation, b);
    else if (b.dataset.paraEdit) begin({ key: 'para', item: b.dataset.paraEdit, remove: false, back: b.id, at: 'para:' + b.dataset.paraEdit });
    else if (b.dataset.line) { const l = lineOf2(b.dataset.line); if (l) begin({ key: sectionKeyOf(l), item: l.id, remove: false, back: b.id, at: 'life:' + l.id }); }
  }
  /* ---------- the dialog: one, shared; every edit happens in it, so the page never moves ---------- */
  let D: HTMLDialogElement | null = null, pushed = false, backTo: HTMLElement | null = null;
  /* while something is being sent (hold.ts): nothing in the dialog can be changed, and it cannot be left */
  let release: (() => void) | null = null;
  function lockDlg(btn: HTMLElement, words: string): void { unlockDlg(); release = hold(dlg(), btn, words); say(words); }
  function unlockDlg(): void { const r = release; release = null; if (r) r(); }
  function dlg(): HTMLDialogElement {
    if (D && D.isConnected) return D;
    const old = u.$('pe-dlg'); if (old) old.remove();
    document.body.insertAdjacentHTML('beforeend', '<dialog class="pd-dlg pe-dlg" id="pe-dlg" aria-labelledby="pe-dlg-t"><div class="pd-head"><h2 id="pe-dlg-t" tabindex="-1"></h2><button type="button" class="btn quiet small pd-x" id="pe-dlg-x">Close</button></div><div class="pd-body pe-dlg-b" id="pe-dlg-b"></div></dialog>');
    D = u.el('pe-dlg') as HTMLDialogElement;
    const d = D;
    u.el('pe-dlg-x').addEventListener('click', () => { tryClose(); });
    d.addEventListener('cancel', (e) => { e.preventDefault(); tryClose(); });
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); tryClose(); } });
    /* the browser closed it by itself (a second Escape): the page follows */
    d.addEventListener('close', () => { if (open && !release && d === D && !d.open) close(); });
    d.addEventListener('click', onClick);
    /* a press that begins and ends on the dark around it leaves, as Cancel does */
    let out = false;
    d.addEventListener('pointerdown', (e) => { out = e.target === d; });
    d.addEventListener('click', (e) => { if (e.target === d && out) tryClose(); });
    return D;
  }
  /* Back on a phone closes it: opening adds a step at the same address */
  function onPop(): void {
    /* still on this dialog's own step (the event was another dialog's Back, just before this one opened): nothing to do */
    const at: unknown = history.state;
    if (at && typeof at === 'object' && 'peDlg' in at) return;
    if (!pushed || !D || !D.open) return;
    /* Back while something is being sent: the step is put back and the dialog stays */
    if (release) { nav.set('edit-' + id, { push: true, state: STEP }); return; }
    pushed = false; tryClose(true);
  }
  /** Closes the dialog, asking first when something typed in it would be lost (`viaBack`: its step is gone already). */
  let asking = false;
  function tryClose(viaBack?: boolean): void {
    if (release) return;
    if (!asking && !dirty()) { close(undefined, viaBack); return; }
    if (viaBack) { nav.set('edit-' + id, { push: true, state: STEP }); pushed = true; }
    if (asking) return;
    asking = true;
    const at = document.activeElement;
    u.ask({ title: 'Leave without saving?', body: '<p>What you typed has not been saved.</p>', ok: 'Leave without saving', cancel: 'Keep editing' }).then((yes) => {
      asking = false;
      if (ended) return;
      if (yes) close(); else if (at instanceof HTMLElement && at.isConnected) at.focus({ preventScroll: true });
    });
  }
  function showDialog(title: string, html: string): void {
    unlockDlg();
    const d = dlg();
    u.el('pe-dlg-t').textContent = title;
    const body = u.el('pe-dlg-b'); body.innerHTML = html; body.scrollTop = 0;
    if (!d.open) {
      backTo = document.activeElement instanceof HTMLElement && !d.contains(document.activeElement) ? document.activeElement : backTo;
      if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
      document.documentElement.classList.add('pd-lock');
      if (!pushed) { nav.set('edit-' + id, { push: true, state: STEP }); pushed = true; }
    }
    fitKeyboard();
    lock();
    const h = u.el('pe-dlg-t'); h.focus({ preventScroll: true });
  }
  /* a full-height sheet on a phone that follows the on-screen keyboard */
  function fitKeyboard(): void {
    const d = D, vp = window.visualViewport;
    if (!d || !d.open) return;
    const narrow = window.matchMedia('(max-width: 700px)').matches;
    if (vp && narrow && window.innerHeight - vp.height > 80) { d.style.height = vp.height + 'px'; d.style.maxHeight = vp.height + 'px'; d.style.top = vp.offsetTop + 'px'; const f = document.activeElement; if (f && d.contains(f) && f.matches('input, select, textarea')) f.scrollIntoView({ block: 'nearest' }); }
    else d.style.height = d.style.maxHeight = d.style.top = '';
  }
  function hideDialog(viaBack?: boolean): void {
    unlockDlg();
    const d = D;
    if (d && d.open) { if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); }
    document.documentElement.classList.remove('pd-lock');
    if (pushed && !viaBack) { pushed = false; nav.skipNext(600); history.back(); }
    pushed = false;
    if (d) { const b = u.$('pe-dlg-b'); if (b) b.innerHTML = ''; d.style.height = d.style.maxHeight = d.style.top = ''; }
  }

  /** What will happen to the change this dialog makes, in one line. */
  function whatLine(to: Open): string {
    if (!P) return '';
    if (admin()) return 'Shows straight away. It is kept in the change log.';
    if (to.remove && !fieldKeyOf(to)) return own() ? 'An administrator checks every removal before it is made.' : 'This is a suggestion. An administrator checks every removal.';
    if (!own() && P.can.outcome !== 'at-once') return 'This is a suggestion. ' + approvalWords(P.can, first()).replace(/ to each change(.*)\./, ' to it.').replace('checks each change', 'checks it');
    const waits = to.key === 'header' ? headerWaits() : to.key === 'born' ? bornWaits() : to.key === 'conn' ? !!(connOf(to.item) && connOf(to.item)!.onChange !== 'at-once') : (to.item && lineOf(to.item) ? changeWaits(lineOf(to.item), true, P.can) : false);
    return waits ? 'An administrator checks this change before it shows.' : 'Shows straight away.';
  }
  /** "Suggested by Clara Linden, kept by Gerald Rowan on 25 Dec 2026" for the fact this dialog changes (when it came from the site). */
  function attributionOf(to: Open): string {
    if (!P || !P.facts || to.remove) return '';
    const key = to.key === 'header' ? 'field:name' : to.key === 'born' || to.key === 'died' || to.key === 'buried' || to.key === 'about' || to.key === 'status' ? 'field:' + to.key
      : to.key === 'text' ? 'field:' + (to.item || '') : to.key === 'para' ? 'paragraph:' + (to.item || '') : to.key === 'conn' ? (to.item || '') : to.item && lineOf(to.item) ? 'life:' + to.item : '';
    const f = P.facts.find((x) => x.key === key) || (to.key === 'conn' ? conns().find((c) => c.key === to.item) as unknown as FactView | undefined : undefined);
    return f ? attributionWords(f.attribution, (iso) => u.date(iso)) : '';
  }
  /** The server's key of the field a form changes ('' for a line, a name, a paragraph, a link). */
  function fieldKeyOf(to: Open): string {
    return to.key === 'born' || to.key === 'died' || to.key === 'buried' || to.key === 'about' ? 'field:' + to.key : to.key === 'text' ? 'field:' + (to.item || 'summary') : '';
  }
  /** What the dialog changes is there already and may be taken away (a name: in its own list). */
  function removable(to: Open): boolean {
    if (to.remove || !P) return false;
    const c = to.key === 'conn' ? connOf(to.item) : null, f = fieldKeyOf(to), l = lineOf(to.item);
    if (c) return c.removable;
    if (to.key === 'para') return !!P.paragraphs && P.paragraphs.some((x) => String(x.index) === to.item && x.removable);
    if (l) return l.editable;
    if (!f || (to.key === 'about' && !own())) return false;
    const v = factOf(P, f);
    return !!v && v.removable;
  }
  function titleOf(to: Open): string {
    if (to.key === 'about' && !own()) return 'In ' + first() + '’s own words';
    const l = lineOf(to.item), what = to.key === 'text' ? cap(TEXT_WORDS[(to.item || 'summary') as TextField]) : to.key === 'conn' && !connOf(to.item) && adding ? addWords(adding.relation, adding.kind) + ' of ' + first() : TITLES[to.key];
    if (to.remove) return to.key === 'names' ? 'Remove this name?' : l || to.key === 'para' || to.key === 'conn' ? 'Remove this?' : 'Remove: ' + what.charAt(0).toLowerCase() + what.slice(1);
    return what;
  }
  function begin(to: Open): void {
    if (!P) return;
    open = to;
    const att = attributionOf(to);
    showDialog(titleOf(to), '<p class="pe-what">' + esc(whatLine(to)) + '</p>' + (att ? '<p class="pe-attr">' + esc(att) + '</p>' : '') + form(to.key));
    /* what is there already is removed from its dialog, not from the page */
    const acts = u.el('pe-dlg-b').querySelector('.pe-actions');
    if (removable(to) && acts) acts.insertAdjacentHTML('beforeend', '<button type="button" class="btn quiet pe-rm" data-pe-remove>Remove…</button>');
    wireForm(to.key);
  }
  /* takes the open form away (nothing on the page is redrawn) */
  function shut(viaBack?: boolean): void {
    hideDialog(viaBack);
    open = null; places = null; srcCtl = null;
    lock();
  }
  let stalePage = false;
  function close(said?: string, viaBack?: boolean): void {
    const back = open ? open.back : '', at = open ? open.at : '';
    adding = null; unusualOk = false;
    if (stalePage) { stalePage = false; shut(viaBack); redrawThen(back, at, said || ''); return; }
    shut(viaBack);
    const b = (back && u.$(back)) || backTo;
    if (b && b.isConnected) b.focus({ preventScroll: true });
    if (said) saidAt(at, said);
  }
  /* "Saved" (or what became of it): a quiet note on the bar, said politely; the page does not move */
  function saidAt(_at: string, words: string): void {
    const t = u.$('pe-toast');
    if (t) {
      t.textContent = words; t.hidden = false;
      t.classList.toggle('pe-sent', /administrator|asked|agree|suggestion/i.test(words));
      if (o.lede) o.lede.hidden = true;
      clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; if (o.lede) o.lede.hidden = false; }, 8000);
    }
    const live = u.$('pe-live');
    if (live) { live.textContent = ''; setTimeout(() => { live.textContent = words; }, 60); }
  }
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** After a change: the page read again and what changed drawn where it stands; only then does the dialog close, the
      focus go back to the fact's pencil and the bar say what happened. A link changed the tree (`reindex`): the people
      index is read again first, so the family panel, the relation line and the Tree page are right without a reload. */
  function redrawThen(back: string, at: string, words: string, alert?: string, reindex?: boolean): void {
    if (!P) return;
    const show = (): void => {
      if (ended) return;
      if (open) shut();
      decorate();
      offerReview();
      const b = [back, 'pe-pen-' + at, 'pe-add'].map((x) => (x ? u.$(x) : null)).find((x) => !!x && x.getClientRects().length > 0);
      if (b) b.focus({ preventScroll: true });
      if (words || alert) saidAt(at, alert || words);
      /* a corrected name is in the page's address too (once the dialog's own step is gone from the history) */
      if (reindex) setTimeout(() => { if (alive() && !(D && D.open)) nav.set('edit-' + id); }, 400);
    };
    (reindex ? (store.invalidate(), A.reloadIndex()) : Promise.resolve()).then(() => o.redraw(undecorate)).then(show, show);
  }

  /* ---------- "Add to this page": everything the caller may add, in the dialog ---------- */
  function addMenu(): void {
    if (!P) return;
    const w = who(), P0 = P, items: [string, string][] = [];
    const f = (k: string): FactDef | undefined => FACTS.find((x) => x.key === k);
    const can = (k: string): boolean => { const x = f(k); return !!x && !!x.form && x.editable(P0, w); };
    if (can('names')) items.push(['names', 'Another name: married, a nickname, another spelling']);
    if (can('born') && !f('born')!.has(P0)) items.unshift(['born', 'Date and place of birth']);
    if (can('died') && !f('died')!.has(P0)) items.push(['died', isLiving(P0) ? 'Report that ' + first() + ' has died' : 'Date and place of death']);
    if (can('buried') && !f('buried')!.has(P0)) items.push(['buried', 'Where they are buried']);
    if (can('about') && !f('about')!.has(P0)) items.push(['about', 'A few lines in your own words']);
    TEXT_FIELDS.forEach((k) => { if (w.admin && can('text:' + k) && !textOf(P0, k)) items.push(['text:' + k, cap(TEXT_WORDS[k])]); });
    if (story.canAdd()) items.push(['story', 'The life story']);
    if (!story.served() && P0.lists && P0.lists.paragraphs && P0.lists.paragraphs.canAdd) items.push(['para:new', 'A paragraph of the life story']);
    if (!P0.lists || P0.lists.life.canAdd) items.push(['add:homes', 'A home'], ['add:events', 'A life event: school, service, a move, an award…'], ['add:work', 'Work']);
    const rules = P0.lists && P0.lists.connections;
    if (rules) {
      if (rules.parent && rules.parent.canAdd) items.push(['conn:parent', 'A parent'], ['conn:step', 'A step-parent']);
      if (rules.partner && rules.partner.canAdd) items.push(['conn:partner', 'A husband, wife or partner']);
      if (rules.child && rules.child.canAdd) items.push(['conn:child', 'A child'], ['conn:sibling', 'A brother or sister']);
    }
    if (lifeEd.canAddPicture()) items.push(['ple:picture', 'A picture']);
    items.push(['ask:journey', 'A journey they made'], ['ask:record', 'A record that says something different']);
    const rest = unshown();
    /* links the Family panel does not draw (a foster or adoptive link the index leaves out): reached from here */
    const loose = conns().filter((c) => c.person && (c.editable || c.removable) && !anchorOf('conn:' + c.relation + ':' + c.person.id));
    showDialog('Add to this page', '<p class="pe-what">' + esc(admin() ? 'What you add shows straight away.' : own() ? 'New things you add show straight away.' : 'What you add is a suggestion: ' + approvalWords(P0.can, first()).toLowerCase()) + '</p>' +
      '<ul class="pe-menu">' + items.map(([k, words]) => '<li><button type="button" class="pe-menu-b" data-menu="' + esc(k) + '">' + esc(words) + '</button></li>').join('') +
      '<li><button type="button" class="pe-menu-b pe-menu-else" data-menu="else">Something else… <small>something wrong, a story, anything that has no place above</small></button></li></ul>' +
      (loose.length ? '<p class="pe-sub">Family links not drawn in the Family panel</p><ul class="pe-menu">' + loose.map((c) => '<li><button type="button" class="pe-menu-b" data-conn="' + esc(c.key) + '">' + esc((c.person ? c.person.name : '') + ' · ' + c.role) + '</button></li>').join('') + '</ul>' : '') +
      (rest.length ? '<p class="pe-sub">Other lines of ' + esc(yourPage()) + '</p><ul class="pe-menu">' + rest.map((l) => '<li><button type="button" class="pe-menu-b" data-line="' + esc(l.id) + '">' + esc(lineWords(l)) + '</button></li>').join('') + '</ul>' : '') +
      ((P0.lists && P0.lists.connections) ? '<p class="note pl-note">Grandparents are added and changed on a parent’s page.</p>' : ''));
  }
  function lineWords(l: LifeItem): string {
    const years = l.type === 'home' ? [l.fromYear, l.toYear].filter((x) => x).join(' to ') : [l.date, l.end].filter(Boolean).join(' to ');
    return [l.type === 'home' ? l.place : l.title || l.text, years].filter(Boolean).join(', ');
  }
  function fromMenu(k: string): void {
    if (k === 'else') { somethingElse(); return; }
    /* the person dialog is a dialog of its own: this one is closed first (its step in the history taken back), then it opens */
    if (k.indexOf('conn:') === 0) {
      const r = k.slice(5), btn = (): HTMLElement => u.$('pe-add') || document.body;
      hideDialog(); open = null; lock();
      setTimeout(() => { if (alive()) addLink(r === 'step' ? 'parent' : (r as AddRelation), btn(), r === 'step' ? 'step' : undefined); }, 350);
      return;
    }
    /* a journey and a rival record go to an administrator from a dialog of their own (send-dialog.ts) */
    if (k.indexOf('ask:') === 0) { after((o0) => { (k === 'ask:journey' ? journeyDialog : recordDialog)(o0); }); return; }
    if (k.indexOf('add:') === 0) { begin({ key: k.slice(4) as SectionKey, item: 'new', remove: false, back: 'pe-add', at: 'new' }); return; }
    if (k === 'para:new') { begin({ key: 'para', item: 'new', remove: false, back: 'pe-add', at: 'new' }); return; }
    const f = FACTS.find((x) => x.key === k);
    if (f && f.form) begin({ key: f.form, item: f.form === 'names' ? 'new' : f.form === 'text' ? k.slice(5) : null, remove: false, back: 'pe-add', at: k });
  }
  /* "Something else…": what has no place on the page, in words, about this person (send-dialog.ts) */
  function somethingElse(): void {
    after((o0) => { freeDialog({ ...o0, title: 'Something else about ' + first(), note: 'A whole family story has its own page: <a href="#stories-write">Write a story</a>. To add a picture, choose “A picture” under “Add to this page”.' }); });
  }
  /* this dialog closes (its step in the history taken back), then the other one opens */
  function after(go: (o0: { personId: string; opener: HTMLElement | null; done(words: string): void }) => void): void {
    hideDialog(); open = null; lock();
    setTimeout(() => { if (alive()) go({ personId: id, opener: u.$('pe-add'), done: (words) => { if (alive()) saidAt('else', words); } }); }, 350);
  }

  /* ---------- the waiting changes: what they are, take one back, or review them (an administrator, the person) ---------- */
  /* one walk through them: the list as it was when it began (so "2 of 3" holds still), and those done with */
  let reviewList: ProfileChangeItem[] = [], reviewAt = 0, reviewSaid = '';
  const reviewGone = new Set<string>(), reviewTally = { kept: 0, dropped: 0 };
  const isAdm = (): boolean => !!(st.user && st.user.isAdmin);
  /* who reviews here: an administrator (everything), or the person (or a parent answering for them), who is offered
     only what still waits for their own answer — never what they sent themselves */
  function reviewable(): ProfileChangeItem[] {
    const me = st.user ? st.user.personId : null;
    return (P && P.review ? P.review : []).filter((x) => !x.by.mine && (isAdm() || (x.needs !== 'admin' && x.expected.some((e) => e.id === me) && !x.agreed.some((a) => !!a.person && a.person.id === me))));
  }
  const reviewer = (): 'admin' | 'person' | null => (!reviewable().length ? null : isAdm() ? 'admin' : 'person');
  function loadReview(): Promise<ProfileChangeItem[]> { return Promise.resolve(reviewable()); }
  /* on the bar: "3 suggested changes are waiting", and "Review" (opened at once when the reader came to review) */
  function offerReview(): void {
    const r = u.$('pe-review'); if (!r) return;
    const n = reviewable().length;
    let line = u.$('pr-count');
    if (!line) { r.insertAdjacentHTML('beforebegin', '<span class="pr-count" id="pr-count"></span>'); line = u.el('pr-count'); r.setAttribute('aria-describedby', 'pr-count'); }
    line.textContent = n === 1 ? '1 suggested change is waiting' : n + ' suggested changes are waiting';
    line.hidden = r.hidden = !n;
    r.textContent = 'Review';
    let auto = false;
    try { auto = sessionStorage.getItem('pe-review') === id; if (auto) sessionStorage.removeItem('pe-review'); } catch { /* none */ }
    /* after this turn: the rest of the page's buttons are wired by then */
    if (auto) setTimeout(() => { if (alive() && !open) startReview(); }, 0);
  }
  function waitingDialog(ids: string[]): void {
    if (!P) return;
    const i = reviewable().findIndex((x) => ids.indexOf(x.id) >= 0);
    if (i < 0) { listWaiting(ids); return; }
    walk(reviewable(), i);
  }
  function listWaiting(ids: string[]): void {
    if (!P) return;
    const now = Date.now(), agreedBy = confirmer(P.can) !== 'an administrator' ? confirmer(P.can) : '';
    const list = P.pending.filter((c) => ids.indexOf(c.id) >= 0);
    open = { key: 'text', item: '__wait', remove: false, back: '', at: '' };
    showDialog(list.length === 1 ? 'A suggested change' : list.length + ' suggested changes', list.map((c) => {
      const link = c.op.op.indexOf('connection-') === 0;
      const words = link ? esc(waitingFor(c, c.agreed ? agreedBy : '') + ': ') + (c.op.op === 'connection-add' && 'newPerson' in c.op.other ? esc(c.summary.replace(c.op.other.newPerson.name, '\u0000')).replace('\u0000', '<i>' + esc(c.op.other.newPerson.name) + '</i> (not in the tree yet)') : esc(c.summary)) : esc(waitingWords(c, P!.life, now, c.agreed ? agreedBy : ''));
      return '<div class="pe-wait"><span>' + words + '</span>' + (c.canWithdraw ? ' <button type="button" class="btn quiet small" data-withdraw="' + esc(c.id) + '">Take it back</button>' : '') + '</div>';
    }).join('') + '<div class="pe-actions"><button type="button" class="btn quiet" id="pe-cancel">Close</button></div>');
    u.el('pe-cancel').addEventListener('click', () => { close(); });
  }
  function startReview(): void {
    loadReview().then((list) => {
      if (!alive()) return;
      if (list.length) walk(list, 0); else saidAt('', 'Nothing on this page is waiting for you.');
    }, (e: StoreError) => { saidAt('', e.message); });
  }
  function walk(list: ProfileChangeItem[], at: number): void {
    reviewList = list; reviewAt = at; reviewSaid = '';
    reviewGone.clear(); reviewTally.kept = reviewTally.dropped = 0;
    drawReview();
  }
  const senderOf = (x: ProfileChangeItem): string => (x.by.person ? x.by.person.name : x.by.name);
  const reviewLeft = (): ProfileChangeItem[] => reviewList.filter((x) => !reviewGone.has(x.id));
  const namesakes = (x: ProfileChangeItem): boolean => !!(x.candidates && x.candidates.length);
  /* "Keep all": the same sender's, leaving out what wants a look of its own (a death, someone who may be in the tree) */
  const together = (x: ProfileChangeItem): ProfileChangeItem[] => (x.deathReport || namesakes(x) ? [] : reviewLeft().filter((y) => senderOf(y) === senderOf(x) && !y.deathReport && !namesakes(y)));
  /* on to the next one still to decide (round to the first when at the end); past the list when none is left */
  function advance(): void {
    for (let i = 1; i <= reviewList.length; i++) {
      const n = (reviewAt + i) % reviewList.length;
      if (!reviewGone.has(reviewList[n].id)) { reviewAt = n; return; }
    }
    reviewAt = reviewList.length;
  }
  /* a line said politely inside the dialog (the page's own live line is out of reach while a dialog is up) */
  function say(words: string): void {
    const d = dlg();
    let line = d.querySelector<HTMLElement>('.pr-say');
    if (!line) { d.insertAdjacentHTML('beforeend', '<p class="sr pr-say" role="status" aria-live="polite"></p>'); line = d.querySelector<HTMLElement>('.pr-say'); }
    const l = line; if (!l) return;
    l.textContent = '';
    setTimeout(() => { l.textContent = words; }, 80);
  }
  const chips = (words: readonly string[]): string => '<div class="pv-chips pr-chips" role="group" aria-label="Reasons to choose from">' + words.map((w) => '<button type="button" class="pv-chip" data-rvwhy="' + esc(w) + '" aria-pressed="false">' + esc(w) + '</button>').join('') + '</div>';
  function drawReview(): void {
    const item = reviewList[reviewAt];
    if (!item) { finishReview(); return; }
    const adm = isAdm(), from = senderOf(item), all = adm ? together(item) : [], left = reviewLeft().length;
    const title = reviewList.length > 1 ? 'Suggested change ' + (reviewAt + 1) + ' of ' + reviewList.length : 'A suggested change';
    open = { key: 'text', item: '__review', remove: false, back: left ? 'pe-review' : 'pe-add', at: '' };
    showDialog(title, (reviewSaid ? '<p class="pr-last" aria-hidden="true">' + esc(reviewSaid) + '</p>' : '') +
      changeCard(item, { mode: adm ? 'admin' : 'inbox', me: st.user ? st.user.personId : null, actions: false, inDialog: true }) +
      '<div class="pv-reason pr-why" id="pe-rv-box" hidden><label for="pe-rv-why">' + (adm ? 'Why not keep it? <span class="opt">(optional)</span>' : 'Why is it not right?') + '</label>' +
      (adm ? '' : '<p class="hint" id="pr-why-hint">' + esc(A.firstName({ name: from })) + ' is told, in these words. 3 to 300 characters.</p>') +
      chips(adm ? ['Not correct', 'No source for it', 'Already on the page', 'Not about this person'] : DECLINE_REASONS) +
      '<textarea id="pe-rv-why" rows="2" maxlength="300"' + (adm ? '' : ' required aria-required="true" aria-describedby="pr-why-hint pe-rv-err"') + '></textarea><p class="field-err" id="pe-rv-err" role="alert" hidden></p></div>' +
      '<div class="pr-moved" id="pr-moved" role="alert" hidden></div>' +
      '<p class="field-err" id="pe-rv-fail" role="alert" hidden></p>' +
      '<div class="pe-actions pr-acts" id="pr-acts"><button type="button" class="btn" data-rv="keep">' + (adm ? (namesakes(item) ? 'Add as someone new' : 'Keep') : 'Agree') + '</button><button type="button" class="btn quiet" data-rv="drop">' + (adm ? 'Don’t keep' : 'Not right') + '</button>' +
      (all.length > 1 ? '<button type="button" class="btn quiet" data-rv="all">Keep all ' + all.length + ' from ' + esc(A.firstName({ name: from })) + '</button>' : '') +
      (left > 1 ? '<button type="button" class="btn quiet" data-rv="skip">Next<span class="sr">, deciding this one later</span></button>' : '') + '</div>');
    u.el('pe-dlg-b').scrollTop = 0;
    say(reviewSaid);
  }
  /* after the last one: the page drawn again with what is saved now, and the bar's count with it */
  function finishReview(): void {
    const k = reviewTally.kept, d = reviewTally.dropped, adm = isAdm();
    const said = [k ? k + (adm ? ' kept' : ' agreed') : '', d ? d + (adm ? ' not kept' : ' turned down') : ''].filter(Boolean).join(', ');
    stalePage = false;
    redrawThen(reviewable().length ? 'pe-review' : 'pe-add', '', said ? 'Review finished: ' + said + '.' : 'Review finished.');
  }
  type Extra = { acceptCurrent?: true; existingPersonId?: string; allowDuplicate?: true };
  /* one request for one decision or for several ("Keep all"); then the record as it is now is read, so that the page
     is right however the dialog is left. A namesake's choice goes by the queue's own route, which takes it */
  function decide(items: ProfileChangeItem[], decision: 'approve' | 'reject', note: string, extra: Extra = {}): Promise<DecisionResult[]> {
    const rest = { ...(note ? { note } : {}), ...(extra.acceptCurrent ? { acceptCurrent: true as const } : {}) };
    let job: Promise<DecisionResult[]>;
    if (isAdm() && (extra.existingPersonId || extra.allowDuplicate)) {
      const one = items[0].id;
      job = store.admin.decide(one, { decision, ...rest, ...extra } as DecisionInput).then((): DecisionResult[] => [{ id: one, outcome: 'applied' }], (e: StoreError): DecisionResult[] => {
        if (e.code !== 'changed_since' && e.code !== 'already_decided') throw e;
        return [{ id: one, outcome: e.code, message: e.message, now: e.body && (e.body as Record<string, unknown>).now }];
      });
    } else if (isAdm()) job = profileApi.decideAdmin(items.map((x) => ({ id: x.id, decision: decision === 'approve' ? 'keep' as const : 'decline' as const, ...rest })));
    else job = profileApi.decideMine(items.map((x) => ({ id: x.id, decision, ...rest })));
    return job.then((results) => {
      if (!results.some((r) => r.outcome !== 'changed_since' && r.outcome !== 'refused')) return results;
      stalePage = true; indexStale = true;
      /* something applied: a name or a family link may have changed, so the people index is read again too */
      const index = results.some((r) => r.outcome === 'applied') ? (store.invalidate(), A.reloadIndex()) : Promise.resolve();
      return index.then(() => profileApi.get(id)).then((p) => {
        P = p;
        /* those still to come are read again with it, so that "now" on the next card is what the page holds now */
        reviewList = reviewList.map((x) => (p.review || []).find((y) => y.id === x.id) || x);
        return results;
      }, () => results);
    });
  }
  function reviewClick(b: HTMLElement): void {
    const item = reviewList[reviewAt];
    if (!item || !open) return;
    const act = b.dataset.rv, adm = isAdm(), box = u.$('pe-rv-box'), acts = u.$('pr-acts');
    if (act === 'skip') { reviewSaid = ''; advance(); drawReview(); return; }
    if (act === 'leave') { reviewGone.add(item.id); reviewSaid = 'Left as it is: it is still waiting.'; advance(); drawReview(); return; }
    const send = (items: ProfileChangeItem[], decision: 'approve' | 'reject', note: string, extra: Extra, doing: string): void => {
      const fail = u.$('pe-rv-fail');
      if (release) return;
      if (fail) fail.hidden = true;
      lockDlg(b, doing);
      /* a button that is disabled loses the focus: it is given back, so a refusal does not drop it on the page */
      const back = (): void => { b.focus({ preventScroll: true }); };
      decide(items, decision, note, extra).then((results) => {
        if (!alive()) return;
        unlockDlg();
        results.forEach((r) => {
          if (r.outcome === 'changed_since' || r.outcome === 'refused') return;
          reviewGone.add(r.id);
          if (r.outcome === 'applied' || r.outcome === 'waiting') reviewTally.kept++; else if (r.outcome === 'declined') reviewTally.dropped++;
        });
        /* closed while it was being sent: the page is drawn again with what came of it */
        if (!open || open.item !== '__review') { if (stalePage && !open) { stalePage = false; redrawThen('pe-review', '', 'Saved.'); } return; }
        const bad = results.find((r) => r.outcome === 'changed_since' || r.outcome === 'refused');
        const done = results.filter((r) => r !== bad && r.outcome !== 'changed_since' && r.outcome !== 'refused');
        reviewSaid = !done.length ? '' : done.length > 1 ? done.length + (decision === 'approve' ? ' kept.' : ' not kept.')
          : done[0].outcome === 'already_decided' ? 'That one had been decided or taken back meanwhile.'
          : done[0].outcome === 'waiting' ? 'Agreed. An administrator checks it too.'
          : done[0].outcome === 'declined' ? (adm ? 'Not kept.' : 'Turned down. ' + A.firstName({ name: senderOf(item) }) + ' is told why.')
          : adm ? 'Kept. It is on the page now.' : 'Agreed. It is on the page now.';
        if (!bad) { advance(); drawReview(); return; }
        const at = reviewList.findIndex((x) => x.id === bad.id);
        if (at >= 0 && (at !== reviewAt || done.length)) { reviewAt = at; drawReview(); } else back();
        problem(bad);
      }, (e: StoreError) => {
        if (!alive()) return;
        unlockDlg();
        back();
        if (e.code === 'reason_required' && box) { box.hidden = false; const err = u.$('pe-rv-err'); if (err) { err.textContent = e.message; err.hidden = false; } return; }
        const f = u.$('pe-rv-fail'); if (f) { f.textContent = e.message || 'That could not be sent. Try again.'; f.hidden = false; f.scrollIntoView({ block: 'nearest' }); }
      });
    };
    /* "it has changed since": what the page reads now, and the choice; anything else refused is said */
    const problem = (r: DecisionResult): void => {
      if (r.outcome !== 'changed_since') { const f = u.$('pe-rv-fail'); if (f) { f.textContent = r.message || 'That could not be decided.'; f.hidden = false; f.scrollIntoView({ block: 'nearest' }); } return; }
      const moved = u.$('pr-moved'), a = u.$('pr-acts'), now = nowWords(r.now);
      if (!moved) return;
      moved.innerHTML = '<p>This part of the page has changed since it was suggested.' + (now ? ' The page now reads <b>' + esc(now) + '</b>.' : '') + '</p><p>Apply the suggestion anyway, in place of what is there now? Or leave it, and nothing changes.</p><div class="cc-acts"><button type="button" class="btn" data-rv="anyway">Apply anyway</button><button type="button" class="btn quiet" data-rv="leave">Leave it</button></div>';
      moved.hidden = false; if (a) a.hidden = true; if (box) box.hidden = true;
      const go = moved.querySelector<HTMLElement>('button'); if (go) { go.focus({ preventScroll: true }); moved.scrollIntoView({ block: 'nearest' }); }
    };
    if (act === 'anyway') send([item], 'approve', '', { acceptCurrent: true }, 'Keeping…');
    else if (b.dataset.ccExist) send([item], 'approve', '', { existingPersonId: b.dataset.ccExist }, 'Linking…');
    else if (act === 'keep') send([item], 'approve', '', adm && namesakes(item) ? { allowDuplicate: true } : {}, adm ? 'Keeping…' : 'Sending…');
    else if (act === 'all') send(together(item), 'approve', '', {}, 'Keeping…');
    else if (act === 'drop' && box) {
      if (box.hidden) {
        box.hidden = false;
        b.textContent = adm ? 'Don’t keep it' : 'Turn it down';
        const many = acts && acts.querySelector<HTMLElement>('[data-rv="all"]'); if (many) many.hidden = true;
        /* a keyboard goes to the box; a finger has the reasons to tap first, without the keyboard in the way */
        const t = window.matchMedia('(pointer: fine)').matches ? u.$('pe-rv-why') : box.querySelector<HTMLElement>('.pv-chip');
        if (t) t.focus({ preventScroll: true });
        box.scrollIntoView({ block: 'nearest' });
        return;
      }
      const note = val('pe-rv-why');
      if (!adm && (note.length < 3 || note.length > 300)) { const err = u.$('pe-rv-err'); if (err) { err.textContent = 'Say in a few words why it is not right (3 to 300 characters).'; err.hidden = false; } const t = u.$('pe-rv-why'); if (t) { t.setAttribute('aria-invalid', 'true'); t.focus(); } return; }
      send([item], 'reject', note, {}, 'Sending…');
    }
  }

  /* ---------- the history of this page: what the server shows this reader, newest first ---------- */
  function histRow(x: ProfileChangeItem): string {
    const day = (iso: string | null | undefined): string => (iso ? ' on ' + u.date(iso) : '');
    const by = x.proposedBy ? x.proposedBy.name : senderOf(x), d = x.decidedBy;
    const self = !!d && !!x.proposedBy && (d.accountId && x.proposedBy.accountId ? d.accountId === x.proposedBy.accountId : d.person && x.proposedBy.person ? d.person.id === x.proposedBy.person.id : d.name === x.proposedBy.name);
    const role = x.decidedRole, lines: string[] = [];
    if (x.state === 'applied' && self) lines.push('Changed by ' + by + (role === 'admin' ? ' (an administrator)' : '') + day(x.when));
    else {
      lines.push('Suggested by ' + by + day(x.created));
      (x.agreedBy || []).forEach((a) => { if (!(d && a.name === d.name && (role === 'subject' || role === 'parent'))) lines.push(a.name + (a.role === 'parent' ? ', a parent,' : '') + ' agreed' + day(a.at)); });
      const who = d ? d.name + (role === 'admin' ? ' (an administrator)' : role === 'parent' ? ' (a parent)' : '') : 'an administrator';
      lines.push(x.state === 'withdrawn' ? 'Taken back by ' + by + day(x.when)
        : x.state === 'declined' ? 'Not kept by ' + who + day(x.when)
        : role === 'members' ? 'Kept: both people agreed' + day(x.when)
        : role === 'subject' || role === 'parent' ? 'Agreed by ' + who + ', and kept' + day(x.when)
        : 'Kept by ' + who + day(x.when));
    }
    return '<li class="pr-h pr-' + esc(x.state) + '" tabindex="-1"><h3>' + esc(x.summary) + '</h3>' + rowsHtml(x) +
      '<ul class="pr-h-who">' + lines.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul>' +
      (x.note && x.state !== 'withdrawn' ? '<p class="pr-h-why"><b>Reason:</b> ' + esc(x.note) + '</p>' : '') +
      (x.deathReport ? '<p class="cc-mark cc-death">A death report</p>' : '') + '</li>';
  }
  function history_(): void {
    open = { key: 'text', item: '__hist', remove: false, back: 'pe-hist', at: '' };
    showDialog('History of this page', '<div id="pr-hist"><p class="note">Reading the history…</p></div><div class="pe-actions pr-foot"><button type="button" class="btn quiet" id="pe-cancel">Close</button></div>');
    u.el('pe-cancel').addEventListener('click', () => { close(); });
    const more = (cursor: string | null): void => {
      profileApi.history(id, cursor).then((r) => {
        const box = u.$('pr-hist'); if (!box || !alive()) return;
        const html = r.changes.map(histRow).join('');
        const old = u.$('pr-hist-more'); if (old) old.remove();
        let list = u.$('pr-hist-l');
        const had = list ? list.children.length : 0;
        if (!cursor) box.innerHTML = r.changes.length ? '<ol class="pr-hist" id="pr-hist-l">' + html + '</ol>' : '<p class="note">Nothing has been changed on this page on the site yet.</p>';
        else if (list) list.insertAdjacentHTML('beforeend', html);
        list = u.$('pr-hist-l');
        if (r.next) {
          box.insertAdjacentHTML('beforeend', '<div id="pr-hist-more"><button type="button" class="btn quiet">Show more<span class="sr"> (older changes)</span></button></div>');
          const btn = u.el('pr-hist-more').querySelector('button');
          if (btn) btn.addEventListener('click', () => { u.busy(btn, true, 'Reading…'); more(r.next); });
        }
        if (cursor && list) { const first0 = list.children[had]; if (first0 instanceof HTMLElement) first0.focus(); say(r.changes.length + ' older changes shown.'); }
      }, (e: StoreError) => {
        const box = u.$('pr-hist'); if (!box) return;
        const words = '<p class="field-err" role="alert">The history could not be read. ' + esc(e.message) + '</p>';
        /* older ones that failed: what is shown stays, and "Show more" can be tried again */
        const btn = box.querySelector<HTMLButtonElement>('#pr-hist-more button');
        if (!cursor || !btn) { box.innerHTML = words; return; }
        u.busy(btn, false);
        btn.insertAdjacentHTML('afterend', words);
      });
    };
    more(null);
  }

  /* "Add a parent / a partner / a child": who, in the shared dialog (someone in the tree, or not yet); then the kind
     of link and how they know, in place under the button */
  function addLink(rel: AddRelation, btn: HTMLElement, kind?: string): void {
    if (!P) return;
    /* brothers and sisters are the people who share a parent: with none on record, the parent comes first */
    if (rel === 'sibling' && !birthParents().length) { parentFirst(); return; }
    const linked = conns().map((c) => (c.person ? c.person.id : '')).filter(Boolean);
    const rule = P.lists && P.lists.connections ? P.lists.connections[rel === 'sibling' ? 'child' : rel] : null;
    const note = boss() || (rule && rule.onNewPerson === 'at-once') ? 'The link shows straight away.' : rule && rule.onChange === 'admin' ? 'An administrator checks it before it shows.' : 'Someone already in the tree is asked to agree. Someone new is checked by an administrator first.';
    personDialog({
      title: addWords(rel, kind) + ' of ' + first(),
      confirm: (n) => (n ? 'Next: ' + n : 'Next'),
      relative: { relativeId: id, relation: rel === 'partner' ? 'spouse' : rel, fixed: true, ...(kind === 'step' ? { words: 'a step-parent of' } : {}) },
      exclude: [id].concat(linked),
      note,
      noNote: true, /* "How do you know?" is asked with the kind of link */
      opener: btn,
    }).then((c) => {
      if (!c || !alive()) return;
      adding = { relation: rel, choice: stripRelative(c), ...(kind ? { kind } : {}) };
      begin({ key: 'conn', item: 'new:' + rel, remove: false, back: btn.id || 'pe-add', at: 'connadd:' + rel });
    });
  }
  function parentFirst(): void {
    adding = null;
    open = { key: 'text', item: '__noparents', remove: false, back: 'pe-add', at: 'new' };
    showDialog('Add a parent first', '<p class="pe-q">Brothers and sisters are the people who share a parent, and no parent of <b>' + esc(first()) + '</b> is on record yet. Add one, then the brother or sister.</p><div class="pe-actions"><button type="button" class="btn" data-menu="conn:parent">Add a parent</button><button type="button" class="btn quiet" id="pe-cancel">Cancel</button></div>');
    u.el('pe-cancel').addEventListener('click', () => { close(); });
  }
  /* the dialog's proposal carries who they are to whom; the link says that itself */
  function stripRelative(c: PersonChoice): PersonChoice {
    if (!('newPerson' in c)) return c;
    const np: NewPersonIn & { relative?: unknown } = { ...c.newPerson };
    delete np.relative;
    return { newPerson: np, ...(c.allowDuplicate ? { allowDuplicate: true } : {}) } as PersonChoice;
  }
  const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
  const paraOf = (i: string | null): { index: number; text: string } | null => { const pv = P && P.paragraphs ? P.paragraphs.find((x) => String(x.index) === i) : undefined; return pv ? { index: pv.index, text: pv.text } : null; };
  /* ---------- saving ---------- */
  function save(k: SectionKey, f: HTMLFormElement): void {
    if (!P || !open || release) return;
    const errs: FormError[] = [];
    const sources = (): SourceRef[] => (srcCtl ? srcCtl.check(errs) : []);
    const ops: ProfileOp[] = [];
    let srcs: SourceRef[] = [], later: (() => ProfileOp | null) | null = null, note = '';
    const plainText = (fid: string, what: string, max: number): string => {
      const t = (u.$(fid, HTMLTextAreaElement) || { value: '' }).value.replace(/\r\n/g, '\n').trim();
      if (t.length > max) errs.push({ id: fid, msg: what + ' can be at most ' + max.toLocaleString('en-US') + ' characters (it has ' + t.length.toLocaleString('en-US') + ').' });
      else if (/[<>]/.test(t)) errs.push({ id: fid, msg: 'Plain text only: leave out < and >.' });
      return t;
    };
    const why = (): string => {
      const w = val('pe-why');
      if (!w && admin() && !(k === 'about' && !own())) return '';
      if (w.length < 3 || w.length > 300) errs.push({ id: 'pe-why', msg: 'Say in a few words why (3 to 300 characters).' });
      else if (/[<>]/.test(w)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
      return w;
    };
    if (k === 'conn') {
      const c = connOf(open.item);
      if (open.remove) {
        const w = boss() ? val('pe-why') : why();
        if (boss() && /[<>]/.test(w)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
        if (c && c.person) ops.push({ op: 'connection-remove', relation: c.relation, otherId: c.person.id, reason: w });
        /* an administrator's takes the card away at once: the focus goes to "Add to this page" */
        if (boss()) open.back = 'pe-add';
      }
      else {
        const rel: AddRelation = c ? c.relation : adding ? adding.relation : 'parent';
        const kind = rel === 'sibling' ? picked('pe-sib') || 'full' : val('pe-ck');
        const det: LinkDetails & { coParentId?: string; sharedParentIds?: string[] } = { kind };
        if (rel === 'partner') {
          const sd = dateValueCheck('pe-cs', errs, { what: 'the date', maxLen: 80, original: c && c.start ? c.start.d || '' : '' });
          const sp = places ? places.check(errs, { what: 'the place', maxLen: 200, original: c && c.start ? c.start.p || '' : '' }) : { text: '', cc: '', rg: '' };
          det.start = { d: sd || null, p: sp.text || null, ...(sp.text && sp.cc ? { cc: sp.cc, ...(sp.rg ? { rg: sp.rg } : {}) } : {}) };
          const was = endOf(c), had = !!(was.d || was.reason || was.p);
          if (picked('pe-ended') === 'yes') {
            const ed = dateValueCheck('pe-ce', errs, { what: 'the date it ended', maxLen: 80, original: was.d || '' }), er = val('pe-cr');
            const ep = endPlace ? endPlace.check(errs, { what: 'where it ended', maxLen: 200, original: was.p || '' }) : { text: '' };
            const now = { d: ed || null, reason: er || null, p: ep.text || null };
            if (!had || now.d !== was.d || now.reason !== was.reason || now.p !== was.p) {
              if (!er) errs.push({ id: 'pe-cr', msg: 'Choose how it ended, or answer No.' });
              det.end = now;
            }
          } else if (had) det.end = null; /* it did not end after all */
        }
        if (!c && rel === 'sibling' && kind === 'half') {
          const shared = picked('pe-half');
          if (!shared) errs.push({ id: 'pe-half', msg: 'Say which parent they share.' }); else det.sharedParentIds = [shared];
        }
        if (!c && rel === 'child' && kind !== 'step' && u.$('pe-co')) {
          const co = picked('pe-co');
          if (co === '__else') { const who0 = coPick && coPick.get(); if (who0) det.coParentId = who0.id; else errs.push({ id: 'pe-co-who', msg: 'Find the other parent by name, or choose “Not known”.' }); }
          else if (!co) errs.push({ id: 'pe-co', msg: 'Say who the other parent is, or choose “Not known”.' });
          else if (co !== '__none') det.coParentId = co;
        }
        srcs = sources();
        if (c && c.person) {
          const startOf = (s0: { d?: string | null; p?: string | null } | null | undefined): string => JSON.stringify([(s0 && s0.d) || null, (s0 && s0.p) || null]);
          if (kind !== c.kind || det.end !== undefined || (rel === 'partner' && startOf(det.start) !== startOf(c.start))) ops.push({ op: 'connection-edit', relation: rel as Relation, otherId: c.person.id, was: c.value, ...det, ...(unusualOk ? { allowUnusual: true } : {}) } as ProfileOp);
        } else if (adding) {
          /* how they know says something about someone new, too: it goes into their entry */
          const s0 = srcs[0], who = adding.choice;
          if ('newPerson' in who && s0 && s0.kind === 'self' && s0.note && s0.note.length <= 300 && !/[<>]/.test(s0.note)) who.newPerson.note = s0.note;
          ops.push({ op: 'connection-add', relation: rel, other: adding.choice as { personId: string } | { newPerson: NewPersonIn }, ...det, ...(adding.allowDuplicate || ('allowDuplicate' in adding.choice && adding.choice.allowDuplicate) ? { allowDuplicate: true } : {}), ...(adding.allowUnusual ? { allowUnusual: true } : {}) } as ProfileOp);
        }
      }
    } else if (open.remove && fieldKeyOf(open)) {
      if (admin()) note = why(); else if (k !== 'about') srcs = sources();
      const b = P.born.value || {}, d = P.died.value || {}, g = P.buried.value || {}, tk = (open.item || 'summary') as TextField;
      const dp = { d: null, p: null }, was: Record<string, unknown> = k === 'born' ? { born: { d: b.d ?? null, p: b.p ?? null } } : k === 'died' ? { died: { d: d.d ?? null, p: d.p ?? null } } : k === 'buried' ? { buried: { p: g.p ?? null, u: g.u ?? null } } : k === 'about' ? { about: P.about.value } : { [tk]: textOf(P, tk) };
      ops.push({ op: 'fields', fields: k === 'born' ? { born: dp } : k === 'died' ? { died: dp } : k === 'buried' ? { buried: { p: null, u: null } } : k === 'about' ? { about: null } : { [tk]: null }, was });
    } else if (open.remove) {
      const w = why();
      if (k === 'names') ops.push({ op: 'name-remove', id: open.item || '', reason: w });
      else if (k === 'para') { const pw = paraOf(open.item); if (pw) ops.push({ op: 'paragraph-remove', index: pw.index, reason: w, was: pw.text }); }
      else ops.push({ op: 'life-remove', id: open.item || '', reason: w });
    } else if (k === 'about' && !own()) {
      note = why();
      ops.push({ op: 'fields', fields: { about: null }, was: { about: P.about.value } });
    } else if (k === 'died') {
      const now = P.died.value || {};
      const d = dateOut('pe-dd', errs, { what: 'the date of death', maxLen: 120, original: now.d || '' });
      const pl = places ? places.check(errs, { what: 'the place of death', maxLen: 200, original: now.p || '' }) : { text: '', cc: '', rg: '' };
      srcs = sources();
      const died: Record<string, unknown> = {};
      if ((now.d || '') !== d) died.d = d || null;
      if ((now.p || '') !== pl.text) { died.p = pl.text || null; if (pl.text && pl.cc) { died.cc = pl.cc; if (pl.rg) died.rg = pl.rg; } }
      if (Object.keys(died).length) {
        const living = isLiving(P) && (!!d || !!pl.text);
        ops.push({ op: 'fields', fields: { died, ...(living ? { living: false } : {}) }, was: { died: { d: now.d ?? null, p: now.p ?? null }, ...(living ? { living: true } : {}) } } as ProfileOp);
      } else if (isLiving(P) && !!(u.$('pe-dx', HTMLInputElement) || { checked: false }).checked) ops.push({ op: 'fields', fields: { living: false }, was: { living: true } });
    } else if (k === 'buried') {
      const now = P.buried.value || {};
      const pl = places ? places.check(errs, { what: 'the place', maxLen: 200, original: now.p || '' }) : { text: '', cc: '', rg: '' };
      const url = val('pe-bu');
      if (url && !/^https?:\/\/[^\s]+$/i.test(url)) errs.push({ id: 'pe-bu', msg: 'That does not look like a web address. It should start with https://.' });
      srcs = sources();
      const buried: Record<string, unknown> = {};
      if ((now.p || '') !== pl.text) { buried.p = pl.text || null; if (pl.text && pl.cc) { buried.cc = pl.cc; if (pl.rg) buried.rg = pl.rg; } }
      if ((now.u || '') !== url) buried.u = url || null;
      if (Object.keys(buried).length) ops.push({ op: 'fields', fields: { buried }, was: { buried: { p: now.p ?? null, u: now.u ?? null } } } as ProfileOp);
    } else if (k === 'text') {
      const tk = (open.item || 'summary') as TextField, old = textOf(P, tk), t = plainText('pe-tv', cap(TEXT_WORDS[tk]), TEXT_MAX);
      srcs = sources();
      if ((old || '') !== t) ops.push({ op: 'fields', fields: { [tk]: t || null }, was: { [tk]: old } } as ProfileOp);
    } else if (k === 'para') {
      const pw = paraOf(open.item), t = plainText('pe-pv', 'The paragraph', TEXT_MAX);
      if (!t) errs.push({ id: 'pe-pv', msg: pw ? 'To take the paragraph away, use “Remove” below.' : 'Write the paragraph.' });
      srcs = sources();
      if (t && pw && pw.text.replace(/<[^>]*>/g, '') !== t) ops.push({ op: 'paragraph-edit', index: pw.index, text: t, was: pw.text });
      else if (t && !pw) ops.push({ op: 'paragraph-add', text: t });
    } else if (k === 'status') {
      const v = val('pe-status');
      if (v && P.status && v !== P.status.value) ops.push({ op: 'fields', fields: { status: v }, was: { status: P.status.value } });
    } else if (k === 'header') {
      const parts = nameShown(), typed = parts ? nameTyped() : null;
      const name = typed ? P.header.name.value : val('pe-name'), bs = val('pe-bs');
      if (typed ? !typed.given && !typed.surname : !name) errs.push({ id: typed ? 'pe-given' : 'pe-name', msg: own() ? 'Your name is needed.' : 'A name is needed.' });
      [...(typed ? [['pe-given', typed.given, 'The name'], ['pe-surname', typed.surname, 'The last name'], ['pe-suffix', typed.suffix, 'The suffix'], ['pe-nick', typed.nickname, 'The nickname']] : [['pe-name', name, 'The name']]), ['pe-bs', bs, 'The surname']].forEach(([fid, v, what]) => { if (/[<>]/.test(v)) errs.push({ id: fid, msg: what + ' must be plain text: leave out < and >.' }); });
      const sexIn = f.querySelector<HTMLInputElement>('input[name="pe-sex"]:checked'), sex = (sexIn ? sexIn.value : P.header.sex.value) as Sex;
      /* with parts, the surname at birth goes with them: the header's own change is left the sex alone */
      const named = parts && typed ? partsChange({ birthSurname: P.header.birthSurname.value, ...parts }, { birthSurname: bs, ...typed }) : null;
      const fields = headerChange({ name: P.header.name.value, birthSurname: P.header.birthSurname.value, sex: P.header.sex.value }, { name, birthSurname: typed ? P.header.birthSurname.value || '' : bs, sex });
      srcs = sources();
      if (named) ops.push(named);
      if (fields) splitFields(fields).forEach((x) => { ops.push(x); });
      const pic = f.querySelector<HTMLInputElement>('input[name="pe-pic"]:checked'), was = P.header.pictures.find((x) => x.chosen);
      if (pic && (!was || was.mediaId !== pic.value)) ops.push({ op: 'portrait', mediaId: pic.value });
    } else if (k === 'names') {
      const kind = val('pe-nk') as (typeof NAME_KINDS)[number], full = val('pe-nf'), y = kind === 'married' ? yearIn('pe-ny', 'The year', errs) : null;
      if (!full) errs.push({ id: 'pe-nf', msg: 'Write the name in full.' });
      else if (/[<>]/.test(full)) errs.push({ id: 'pe-nf', msg: 'The name must be plain text: leave out < and >.' });
      srcs = sources();
      ops.push({ op: 'name-add', name: { kind, full, ...(y ? { fromYear: y } : {}) } });
    } else if (k === 'about') {
      const t = u.el('pe-about', HTMLTextAreaElement).value;
      if (t.trim().length > ABOUT_MAX) errs.push({ id: 'pe-about', msg: 'At most ' + ABOUT_MAX.toLocaleString('en-US') + ' characters: it has ' + t.trim().length.toLocaleString('en-US') + '.' });
      else if (/[<>]/.test(t)) errs.push({ id: 'pe-about', msg: 'Plain text only: leave out < and >.' });
      const c = aboutChange(P.about.value, t);
      if (c) ops.push(c);
    } else if (k === 'born') {
      const d = bornDate(errs);
      const p = places ? places.check(errs, { what: 'the place of birth', maxLen: 200, original: P.born.value.p || '' }) : { text: '', cc: '', rg: '' };
      srcs = sources();
      const c = bornChange(P.born.value || {}, d, p);
      if (c && c.fields.born && 'd' in c.fields.born && 'p' in c.fields.born) {
        /* the date and the place one after the other: each against the page as it is by then */
        const b0 = P.born.value || {};
        ops.push(bornChange(b0, d, { text: b0.p || '', cc: b0.cc || '', rg: b0.rg || '' }) as ProfileOp);
        later = (): ProfileOp | null => { const b = P ? P.born.value || {} : {}; return bornChange(b, b.d || '', p); };
      } else if (c) ops.push(c);
    } else {
      const item = lineIn(k, errs);
      srcs = sources();
      const l = lineOf(open.item);
      if (item) {
        if (!l) ops.push({ op: 'life-add', item });
        else if (lineChanged(l, item)) ops.push({ op: 'life-edit', id: l.id, item, was: lineWas(l) });
      }
    }
    if (u.showErrors(f, errs)) return;
    if (!ops.length) { close('Nothing had changed.'); return; }
    lockDlg(u.el('pe-save', HTMLButtonElement), 'Saving…');
    run(ops, srcs, k, f, later, note);
  }
  /* the date of birth as it is to be saved; an expected one may be next year, and is written "Expected Jan 2027" */
  function bornDate(errs: FormError[]): string {
    const now = (P && P.born.value && P.born.value.d) || '', box = u.$('pe-bx', HTMLInputElement);
    const what = 'the date of birth', maxLen = 120;
    if (box && box.checked) {
      const x = expecting(), date = dateValueCheck('pe-bd', errs, { what, maxLen: maxLen - 9, max: THIS_YEAR + 1, original: dateIn(x.date) });
      if (!date) return '';
      return x.on && now && date === dateIn(x.date) ? now : expectedWords(date);
    }
    const n0 = errs.length, d = dateOut('pe-bd', errs, { what, maxLen, original: now });
    if (box && errs.length > n0 && val('pe-bd') === String(THIS_YEAR + 1)) errs[errs.length - 1].msg += ' If the baby is not born yet, tick “Not born yet”.';
    return d;
  }
  function yearIn(fid: string, what: string, errs: FormError[]): number | null {
    const s = val(fid);
    if (!s) return null;
    if (!/^\d{4}$/.test(s) || +s < 1000 || +s > THIS_YEAR) { errs.push({ id: fid, msg: what + ' must be a year, such as 1990 (no later than ' + THIS_YEAR + ').' }); return null; }
    return +s;
  }
  function lineIn(k: SectionKey, errs: FormError[]): LifeItemIn | null {
    if (!P || !open) return null;
    const l = lineOf(open.item), n0 = errs.length;
    const pl = places ? places.check(errs, { what: k === 'homes' ? 'where it was' : 'the place', required: k === 'homes', maxLen: 160, original: l ? l.place : '' }) : { text: '', cc: '', rg: '' };
    const place = pl.text ? (pl.cc ? { name: pl.text, cc: pl.cc, ...(pl.rg ? { rg: pl.rg } : {}) } : pl.text) : undefined;
    const text = val('pe-text');
    if (text.length > 600) errs.push({ id: 'pe-text', msg: 'At most 600 characters (it has ' + text.length + ').' });
    else if (/[<>]/.test(text)) errs.push({ id: 'pe-text', msg: 'Plain text only: leave out < and >.' });
    if (k === 'homes') {
      const from = yearIn('pe-from', 'The first year', errs), to = yearIn('pe-to', 'The last year', errs);
      if (from && to && to < from) errs.push({ id: 'pe-to', msg: 'The last year cannot be before the first.' });
      return errs.length > n0 ? null : { type: 'home', place, ...(from ? { fromYear: from } : {}), ...(to ? { toYear: to } : {}), ...(text ? { text } : {}) };
    }
    const title = val('pe-title'), org = val('pe-org');
    if (!title) errs.push({ id: 'pe-title', msg: k === 'work' ? 'Say what the work was.' : 'Say what happened.' });
    else if (/[<>]/.test(title)) errs.push({ id: 'pe-title', msg: 'Plain text only: leave out < and >.' });
    if (/[<>]/.test(org)) errs.push({ id: 'pe-org', msg: 'Plain text only: leave out < and >.' });
    if (k === 'work') {
      const from = yearIn('pe-from', 'The first year', errs), to = yearIn('pe-to', 'The last year', errs);
      if (from && to && to < from) errs.push({ id: 'pe-to', msg: 'The last year cannot be before the first.' });
      return errs.length > n0 ? null : { type: 'work', title, ...(org ? { organization: org } : {}), ...(place ? { place } : {}), ...(from ? { date: String(from) } : {}), ...(to ? { end: String(to) } : {}), ...(text ? { text } : {}) };
    }
    const date = dateOut('pe-date', errs, { what: 'the date', maxLen: 80, original: l ? l.date : '' });
    const kindSel = u.$('pe-kind', HTMLSelectElement), kind = kindSel ? kindSel.value : l && isEventKind(l.kind) ? l.kind : 'other';
    const story = !!l && isStoryLine(l);
    return errs.length > n0 ? null : { type: 'event', kind, title, ...(date ? { date } : {}), ...(place ? { place } : {}), ...(!story && org ? { organization: org } : {}), ...(!story && text ? { text } : {}) };
  }

  /* A save may be several changes (each field of the header, the date and the place of birth, the picture): one
     request each, one after the other, so that one which waits for an administrator never holds up one that applies
     at once. It stops at the first refusal; what went before it stays done, and the line says so. */
  function run(ops: ProfileOp[], sources: SourceRef[], k: SectionKey, f: HTMLFormElement, later: (() => ProfileOp | null) | null, note = ''): void {
    const saved: string[] = [], sent: string[] = [];
    /* a link that waits: who for */
    let linkSent = null as ChangeView | null;
    const send = (op: ProfileOp): Promise<void> => {
      const change: ProfileChange = { op, sources: op.op === 'portrait' || op.op === 'name-remove' || op.op === 'life-remove' || op.op === 'paragraph-remove' || op.op === 'connection-remove' || (op.op === 'fields' && 'about' in op.fields) ? [] : sources, ...(note ? { note } : {}) };
      return profileApi.send(id, change).then((r) => {
        indexStale = true;
        if (r.applied && r.profile) P = r.profile;
        /* the server may split a save itself: the new part applied (`change`), the critical part waiting (`waiting`) */
        (r.applied ? saved : sent).push(opNoun(r.change && r.change.op ? r.change.op : op));
        if (!r.applied && op.op.indexOf('connection-') === 0) linkSent = r.change;
        if (r.applied && Array.isArray(r.waiting)) r.waiting.forEach((w) => { sent.push(opNoun(w.op)); });
      });
    };
    const step = (i: number): Promise<void> => {
      if (i < ops.length) return send(ops[i]).then(() => step(i + 1));
      const last = later ? later() : null; later = null;
      return last ? send(last) : Promise.resolve();
    };
    const removal = !!open && open.remove && ops.length === 1 || ops.length === 1 && (ops[0].op === 'name-remove' || ops[0].op === 'life-remove' || ops[0].op === 'paragraph-remove');
    const said = (): string => (!own() && sent.length && !saved.length ? (P ? sentWords(P.can, sent.length) : 'Sent.') : sent.length && !saved.length && sent.length === 1 ? 'Sent. An administrator will check it.' : removal && saved.length ? 'Removed.' : own() ? resultWords(saved, sent) : resultWords(saved, sent).replace(/\byour\b/g, 'the').replace(/\bYour\b/g, 'The'));
    /* what waits, and a link (the family it touches), are read afresh: the answer's page may not show them yet */
    const settle = (): Promise<void> => (sent.length || ops.some((x) => x.op.indexOf('connection-') === 0) ? profileApi.get(id).then((p) => { P = p; }, () => undefined) : Promise.resolve());
    const back = open ? open.back : '', at = open ? open.at : '';
    const links = ops.some((x) => x.op.indexOf('connection-') === 0);
    step(0).then(settle).then(() => {
      if (!alive()) return;
      if (links) { adding = null; unusualOk = false; }
      const linked = !links || !saved.length ? '' : ops[0].op === 'connection-add' ? 'Added.' : ops[0].op === 'connection-remove' ? 'The link is removed. Both are still in the tree.' : 'Saved.';
            /* the index holds the names, portraits and links the rest of the page (and the site) shows */
      const inIndex = links || ops.some((x) => x.op === 'portrait' || (x.op === 'fields' && ('name' in x.fields || 'birthSurname' in x.fields || NAME_PARTS.some((n) => n in x.fields) || 'sex' in x.fields || 'living' in x.fields)));
      redrawThen(back, at, linkSent ? 'Sent. ' + waitingFor(linkSent) + '.' : linked || said(), undefined, inIndex && saved.length > 0);
    }, (e: StoreError) => {
      if (!alive()) return;
      if (saved.length || sent.length) {
        /* part of the save went through: the form stays open for the rest, and the page is drawn again when it closes */
        stalePage = true;
        settle().then(() => { if (alive()) refused(e, k, f, said()); });
        return;
      }
      refused(e, k, f);
    });
  }
  function refused(e: StoreError, k: SectionKey, f: HTMLFormElement, before?: string): void {
    /* the form is given back as it was, except where the page is drawn again in its place */
    if (e.code !== 'changed_since') unlockDlg();
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (e.code === 'changed_since') {
      const back = open ? open.back : '', at = open ? open.at : '';
      profileApi.get(id).then((p) => {
        if (!alive()) return;
        P = p;
        redrawThen(back, at, '', 'This was changed somewhere else while you had it open, so your change was not saved. The page now shows what is saved. Make your change again if it is still needed.');
      }, () => { unlockDlg(); u.showErrors(f, [{ id: '', msg: e.message }]); });
      return;
    }
    if (k === 'conn' && adding) {
      const a = adding;
      if (e.code === 'namesake_exists' && 'newPerson' in a.choice) {
        const known = (candidateIds(e.body) || []).filter((x) => !!st.P[x]);
        personDialog({ title: addWords(a.relation, a.kind) + ' of ' + first(), confirm: (n) => (n ? 'Next: ' + n : 'Next'), relative: { relativeId: id, relation: a.relation === 'partner' ? 'spouse' : a.relation, fixed: true }, namesakes: { proposal: a.choice.newPerson, candidates: known }, noNote: true, opener: u.$('pe-save') }).then((c) => {
          if (!c || !alive() || !adding) return;
          adding.choice = stripRelative(c);
          if ('allowDuplicate' in c && c.allowDuplicate) adding.allowDuplicate = true;
          const lead = u.$('pl-lead'); if (lead) lead.innerHTML = addingLead();
          save(k, f);
        });
        return;
      }
      if (e.code === 'no_parents') { parentFirst(); return; }
    }
    /* a second marriage while one is open, or ages that are unusual: confirmed in plain words, then sent again */
    if (k === 'conn' && open && (e.code === 'unusual_dates' || e.code === 'already_married')) {
      const b = (e.body || {}) as { parentBorn?: unknown; childBorn?: unknown; parentId?: string; personId?: string; partners?: ({ name?: string } | null)[] };
      const c = connOf(open.item), rel: AddRelation = c ? c.relation : adding ? adding.relation : 'parent';
      const other = A.firstName({ name: c && c.person ? c.person.name : adding ? choiceName(adding.choice) : '' });
      let title = 'Are the dates right?', ok = 'Yes, that is right', words: string;
      if (e.code === 'already_married') {
        title = 'Add this marriage anyway?'; ok = 'Add it anyway';
        words = marriedAlreadyWords(b.personId && st.P[b.personId] ? st.P[b.personId].name : other, (b.partners || []).map((x) => (x && x.name) || ''));
      } else {
        /* the server names the parent where there are two to choose from */
        const named = b.parentId && b.parentId !== id && st.P[b.parentId] ? A.firstName(st.P[b.parentId]) : '';
        words = rel === 'parent' ? unusualWords(other, first(), b.parentBorn, b.childBorn) : unusualWords(named && named !== other ? named : first(), other, b.parentBorn, b.childBorn);
      }
      u.ask({ title, body: '<p>' + esc(words) + '</p>', ok, cancel: 'No, let me look again' }).then((yes) => {
        if (!yes || !alive() || !open) return;
        if (adding) adding.allowUnusual = true; else unusualOk = true;
        save(k, f);
      });
      return;
    }
    let at = '';
    if (k === 'conn' && (e.code === 'too_many_parents' || e.code === 'conflict' || e.code === 'implausible_dates')) at = u.$('pe-ck') ? 'pe-ck' : '';
    if (e.code === 'street_address') at = places ? places.focusId() : '';
    else if (e.code === 'source_required' || e.code === 'invalid_source') { if (srcCtl) { srcCtl.open(); at = srcCtl.focusId(); } }
    else if (e.code === 'reason_required') at = u.$('pe-why') ? 'pe-why' : '';
    /* the server says "this person": on a parent's page that is the child, so the child is named */
    let two = '';
    if (k === 'conn' && e.code === 'too_many_parents') {
      const c = connOf(open ? open.item : null), rel = c ? c.relation : adding ? adding.relation : 'parent';
      two = twoParentsWords(rel === 'sibling' ? 'child' : rel, rel === 'parent' ? first() : A.firstName({ name: c && c.person ? c.person.name : adding ? choiceName(adding.choice) : '' }));
    }
    /* one new person at a time waits for each kind of relative: said by name, not as "a change to this link" */
    if (k === 'conn' && e.code === 'already_pending' && adding && 'newPerson' in adding.choice && P) {
      const rel = adding.relation === 'sibling' ? 'brother or sister' : adding.relation, mine = adding.relation, was = P.pending.map((c) => c.op).find((op) => op.op === 'connection-add' && op.relation === mine && 'newPerson' in op.other);
      const name = was && was.op === 'connection-add' && 'newPerson' in was.other ? was.other.newPerson.name : '';
      two = 'You have a new ' + rel + (name ? ', ' + name + ',' : '') + ' waiting for an administrator already. Once that is decided you can add another (or take it back from “Waiting” and send again).';
    }
    const msg = (before ? before + ' But: ' : '') + (two || (e.code === 'street_address' ? TOWN_ONLY : e.message || 'That could not be saved. Try again.'));
    u.showErrors(f, [{ id: at, msg }]);
  }

  function withdraw(b: HTMLButtonElement): void {
    const cid = b.dataset.withdraw || '';
    const c = P ? P.pending.find((x) => x.id === cid) : null;
    const k: SectionKey = c && P ? sectionOf(c.op, P.life) : 'header';
    const t = c ? targetOf(c.op) : null;
    const at = k === 'homes' || k === 'events' || k === 'work' ? (t ? 'life:' + t : 'add:') : k;
    if (release) return;
    lockDlg(b, 'Taking it back…');
    profileApi.withdraw(cid).then(() => profileApi.get(id)).then((p) => {
      if (!alive()) return;
      P = p;
      redrawThen('pe-pen-' + at, at, 'Taken back. Nothing was changed.');
    }, (e: StoreError) => {
      unlockDlg();
      b.insertAdjacentHTML('afterend', '<span class="field-err">' + esc(e.code === 'already_decided' ? 'An administrator has decided it already.' : e.message) + '</span>');
    });
  }

  /* ---------- starting (last: every function and constant above is ready, even when it runs at once) ---------- */
  document.body.classList.add('pe-mode');
  const done = u.$('pe-done'); if (done) done.addEventListener('click', () => { o.leave(); });
  /* another page: editing is over */
  ends.push(nav.onChange(() => { end(); }));
  on(window, 'popstate', onPop);
  if (window.visualViewport) { on(window.visualViewport, 'resize', fitKeyboard); on(window.visualViewport, 'scroll', fitKeyboard); }
  profileApi.get(id).then((p) => { if (!alive()) return; P = p; if (!p.can.edit) { refuseHere(); return; } start(); }, (e: StoreError) => {
    if (!alive()) return;
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (o.lede) o.lede.textContent = 'The page could not be opened for editing. ' + (e.message || '');
  });
  return end;
}
