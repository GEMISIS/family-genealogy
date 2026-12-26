/* Editing a profile in place (api mode): `/people/<slug>/edit`. Loaded on demand by views.ts, as tree3d.ts is.

   The page stays as it is: the header, the record, "A life over time", the pictures, everything where it was. Each
   fact the reader may change gets a small, quiet pencil beside it ("Edit date of birth"); lists get "Add a home",
   "Add an event", "Add work" at their end; a fact that is empty and may be filled shows a quiet "Add a date of
   birth" in its place. Choosing one opens its form just under it (the shared date, place and source controls),
   with Save and Cancel; one at a time; focus goes into the form and back to the pencil. A save redraws the page where
   it stands, with "Saved" (or "Sent…" and the waiting chip) beside the fact. A slim bar under the name says whose
   page this is and who decides (the person's own page, a suggestion to someone else's, an administrator), with
   "Done", which goes back to the page as readers see it, at the same place.

   Who may do what is the server's (`GET /api/people/{id}/profile`): `editable` on each fact, `can` for the page.
   The facts are a registry (FACTS below): a key, where its pencil stands on the page, its form, the change it
   sends. Facts the server cannot change yet (died, buried, living, the research's summary and timeline lines) are
   in it with no form: they get a pencil when the server says they are editable and a form is added for them.

   Every save is one change of `POST /api/people/{id}/profile/changes` (profile-api.ts), or one per field where a
   form holds several, so that one that waits never holds up one that applies at once. `409 changed_since`: the
   page is drawn again with what is saved now, and says so at the fact. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { dateField, dateSureLock, dateValueCheck, dateWire } from './datefield.ts';
import { placeField, placeWire } from './placefield.ts';
import { sourceField, sourceWire } from './sourcefield.ts';
import { profileApi } from './profile-api.ts';
import { EVENT_KINDS, GRADES, NAME_KINDS, NAME_KIND_WORDS, TEXT_FIELDS, TEXT_MAX, TEXT_WORDS, aboutChange, approvalWords, bornChange, changeWaits, confirmer, countWords, eventWord, headerChange, isEventKind, isStoryLine, itemKey, lineChanged, lineWas, opNoun, outcomeWords, pictureUrl, resultWords, sectionOf, sentWords, splitFields, targetOf, waitingWords } from './profile-core.ts';
import type { ChangeView, FactView, LifeItem, LifeItemIn, ProfileChange, ProfileEdit, ProfileOp, SectionKey, Sex, SourceRef, TextField } from './profile-core.ts';
import type { PlaceControl } from './placefield.ts';
import type { SourceControl } from './sourcefield.ts';
import type { FormError } from './ui.ts';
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
  /** reads the record again and draws the page again where it stands (this module is mounted again on it) */
  redraw(): Promise<void>;
  /** leaves editing for a route, keeping the place on the page */
  leave(route: string): void;
}

/** The form a fact opens: one of the forms below (null: the server has no change for it yet). */
interface FactDef {
  key: string;
  /** what its pencil says after "Edit" ("date of birth"), and its empty placeholder after "Add" */
  label: string;
  empty?: string;
  form: SectionKey | null;
  /** the caller may change it (the server's `editable`, and the page's rules) */
  editable(P: ProfileEdit, who: Who): boolean;
  /** it has a value now (else its placeholder stands in for it) */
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
  { key: 'names', label: 'other names', empty: 'another name', form: 'names', editable: (P) => (P.lists ? P.lists.names.canAdd || P.header.names.some((n) => n.editable) : P.can.edit && P.header.name.editable), has: (P) => P.header.names.length > 0 },
  { key: 'born', label: 'date and place of birth', empty: 'a date and place of birth', form: 'born', editable: (P) => may(P, 'field:born', P.born.editable && !P.born.hidden), has: (P) => !!(P.born.value && (P.born.value.d || P.born.value.p)) },
  /* died: for someone marked living, setting it is a death report (never on one's own page) */
  { key: 'died', label: 'date and place of death', empty: 'a date and place of death', form: 'died', editable: (P, w) => may(P, 'field:died', P.died.editable) && !(w.own && isLiving(P)), has: (P) => !!(P.died.value && (P.died.value.d || P.died.value.p)) },
  { key: 'buried', label: 'burial', empty: 'where they are buried', form: 'buried', editable: (P) => may(P, 'field:buried', P.buried.editable) && !isLiving(P), has: (P) => !!(P.buried.value && (P.buried.value.p || P.buried.value.u)) },
  /* About is only ever the person's own words: an administrator may only empty it, with a reason */
  { key: 'about', label: 'your own words', empty: 'a few lines in your own words', form: 'about', editable: (P, w) => (w.own || (w.admin && !!P.about.value)) && may(P, 'field:about', P.about.editable && !P.about.hidden), has: (P) => !!P.about.value },
  { key: 'text:summary', label: 'summary', empty: 'a summary', form: 'text', editable: (P) => may(P, 'field:summary', false), has: (P) => !!textOf(P, 'summary') },
  { key: 'text:evidence', label: 'evidence', empty: 'the evidence', form: 'text', editable: (P) => may(P, 'field:evidence', false), has: (P) => !!textOf(P, 'evidence') },
  { key: 'text:wall', label: 'where the paper runs out', empty: 'where the paper runs out', form: 'text', editable: (P) => may(P, 'field:wall', false), has: (P) => !!textOf(P, 'wall') },
  { key: 'text:changes', label: 'research note', empty: 'a research note', form: 'text', editable: (P) => may(P, 'field:changes', false), has: (P) => !!textOf(P, 'changes') },
  /* an administrator's judgement: the grade, and the branch */
  { key: 'status', label: 'how sure the record is', form: 'status', editable: (P, w) => w.admin && may(P, 'field:status', false), has: () => true },
  { key: 'group', label: 'branch', form: 'group', editable: (P, w) => w.admin && may(P, 'field:group', false), has: () => true },
];
const ADDS: readonly (readonly [SectionKey, string])[] = [['homes', 'Add a home'], ['events', 'Add an event'], ['work', 'Add work']];
const TITLES: Record<SectionKey, string> = { header: 'Name, sex and picture', names: 'Other names', about: 'In your own words', born: 'Date and place of birth', homes: 'A home', events: 'A life event', work: 'Work', died: 'Date and place of death', buried: 'Burial', text: 'Text', para: 'A paragraph of the life story', status: 'How sure the record is', group: 'Branch' };
const PEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';

/** What is open: a fact's form (key), for a line its id or 'new', or a line or name being taken away. */
interface Open { key: SectionKey; item: string | null; remove: boolean; back: string; at: string }

/* the index (names, portraits) is read again once the reader leaves editing after a change */
let indexStale = false;
nav.onChange(() => { if (!indexStale || /^edit-/.test(nav.route())) return; indexStale = false; store.invalidate(); A.reloadIndex(); });
/* across a redraw after a save: the page as the editor read it, and what to say and where to put the focus */
interface Here { saidAt(at: string, words: string): void; anchorOf(key: string): HTMLElement | null }
let keep: { id: string; P: ProfileEdit; after: ((here: Here) => void) | null } | null = null;

export function mountProfileEdit(o: EditOptions): void {
  const id = o.personId, root = o.root;
  let P: ProfileEdit | null = null, open: Open | null = null, snapshot = '';
  let places: PlaceControl | null = null, srcCtl: SourceControl | null = null;

  const alive = (): boolean => A.current(o.seq) && root.isConnected;
  const first = (): string => (P ? A.firstName({ name: P.header.name.value || P.person.name }) : '');
  /* the member's own page, or someone else's (where each change is a suggestion the person, a parent or an administrator agrees to) */
  const own = (): boolean => !!P && P.mine;
  /* an administrator on someone else's page: changes apply at once, the portrait may be chosen, About stays the person's own */
  const admin = (): boolean => !!P && !P.mine && !!st.user && st.user.isAdmin;
  const who = (): Who => ({ own: own(), admin: admin() });
  /* on one's own page, and for a parent on their account-less child's, new information applies at once and a change to
     what is there waits (rule 1): the "administrator checks" lines are for those; elsewhere the bar says who agrees */
  const rule1 = (): boolean => !!P && (P.mine || (P.can.outcome === 'at-once' && !admin()));
  const yourPage = (): string => (own() ? 'your page' : 'the page');
  const src = (): string => (own() ? sourceField('pe-src') : admin() ? sourceField('pe-src', { empty: true, optional: true, hint: 'Optional for an administrator. A source makes the fact stronger: its number shows beside it.' }) : sourceField('pe-src', { empty: true, selfNote: 'Without a source, this needs to be confirmed by ' + (P ? confirmer(P.can) : 'an administrator') + '.' }));

  function refuseHere(): void { if (o.lede) o.lede.textContent = P ? approvalWords(P.can, first()) : 'Only the person themselves or an administrator can change this page.'; }

  function start(): void {
    if (!P) return;
    if (o.lede) o.lede.textContent = own() ? outcomeWords(P.can) : admin() ? 'You are an administrator: changes show straight away and are kept in the change log.' : approvalWords(P.can, first());
    root.classList.add('pe-on');
    decorate();
    root.addEventListener('click', onClick);
    const done = u.$('pe-done');
    if (done) done.addEventListener('click', (e) => { e.preventDefault(); leave('p-' + id); });
    /* "A life over time" arrives after the page: its lines get their buttons when it does (and when it is drawn again) */
    const life = u.$('p-life');
    if (life) {
      const later = u.debounce(() => { if (alive()) decorateLife(); }, 60);
      const watch = new MutationObserver(() => { if (!root.isConnected) { watch.disconnect(); return; } if (!life.querySelector('[data-pe-done]')) later(); });
      watch.observe(life, { childList: true, subtree: true });
      decorateLife();
    }
    keyboardRoom();
  }

  /* the on-screen keyboard must not hide Save: the row of buttons sticks above it (and above the bar of sections) */
  function keyboardRoom(): void {
    const vv = window.visualViewport;
    if (!vv) return;
    const fit = (): void => {
      if (!root.isConnected) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); return; }
      root.style.setProperty('--pe-kb', Math.round(Math.max(0, window.innerHeight - vv.height - vv.offsetTop)) + 'px');
    };
    vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit();
  }

  /* ---------- the pencils, beside the facts ---------- */
  const pen = (key: string, label: string): string => '<button type="button" class="pe-pen" id="pe-pen-' + esc(key) + '" data-fact-edit="' + esc(key) + '" aria-label="Edit ' + esc(label) + '" title="Edit ' + esc(label) + '">' + PEN + '</button>';
  const placeholder = (key: string, words: string): string => '<button type="button" class="pe-ph" id="pe-pen-' + esc(key) + '" data-fact-edit="' + esc(key) + '"><span aria-hidden="true">+</span> Add ' + esc(words) + '</button>';
  const checked = (): string => '<span class="pe-checked">Changes are checked by an administrator</span>';
  const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null => root.querySelector<T>(sel);

  /** Where a fact's pencil, form, chip and "Saved" go: the element after which they are put. */
  function anchorOf(key: string): HTMLElement | null {
    if (key === 'header') return q('.pe-namerow') || q('[data-fact="header"]');
    if (key === 'names') return q('[data-fact="names"]') || q('[data-ph="names"]');
    if (key === 'born') { const dt = q('dt[data-fact="born"]'); return dt ? dt.closest<HTMLElement>('dl') : q('[data-ph="born"]'); }
    if (key === 'about') return q('[data-fact="about"]');
    if (key === 'died' || key === 'buried') { const dt = q('dt[data-fact="' + key + '"]'); return dt ? dt.closest<HTMLElement>('dl') : q('[data-ph="' + key + '"]'); }
    if (key === 'text:evidence') { const dt = q('dt[data-fact="evidence"]'); return dt ? dt.closest<HTMLElement>('dl') : q('[data-ph="text:evidence"]'); }
    if (key.indexOf('text:') === 0) return q('[data-fact="' + key.slice(5) + '"]') || q('[data-ph="' + key + '"]');
    if (key === 'status' || key === 'group') return q('[data-fact="tags"]');
    if (key === 'para:new') return q('.pe-para-add');
    if (key.indexOf('para:') === 0) return q('[data-para="' + key.slice(5) + '"]');
    if (key.indexOf('life:') === 0) return q('[data-pe-line="' + cssq(key.slice(5)) + '"]');
    if (key.indexOf('add:') === 0) return q('.pe-adds');
    return q('[data-fact="' + key + '"]');
  }
  /** What is outlined while its form is open: the fact itself (for born, its row of the record). */
  function markOf(key: string): HTMLElement | null {
    if (key === 'born') return q('dd[data-fact-v="born"]') || q('[data-ph="born"]');
    if (key === 'header') return q('[data-fact="header"]');
    if (key === 'died' || key === 'buried' || key === 'text:evidence') return q('dd[data-fact-v="' + key.replace('text:', '') + '"]') || q('[data-ph="' + key + '"]');
    if (key === 'status') return q('[data-fact="tags"] .pill');
    if (key === 'group') return q('[data-fact="group"]');
    if (key.indexOf('text:') === 0 || key.indexOf('para:') === 0) return anchorOf(key);
    return null;
  }
  const cssq = (s: string): string => s.replace(/["\\]/g, '\\$&');

  function decorate(): void {
    if (!P) return;
    const w = who(), P0 = P;
    for (const f of FACTS) {
      if (!f.form || !f.editable(P0, w)) continue;
      const has = f.has(P0);
      if (f.key === 'header') {
        const h1 = q<HTMLElement>('[data-fact="header"]');
        if (!h1 || h1.closest('.pe-namerow')) continue;
        const row = document.createElement('div'); row.className = 'pe-namerow';
        h1.replaceWith(row); row.appendChild(h1);
        row.insertAdjacentHTML('beforeend', pen('header', f.label) + (rule1() && headerWaits() ? checked() : ''));
      } else if (f.key === 'names' || (f.key === 'born' && !has)) {
        const at = q('[data-fact="names"]');
        if (f.key === 'names' && at && has) at.insertAdjacentHTML('beforeend', ' ' + pen('names', f.label));
        else {
          const after = q('[data-fact="dates"]');
          if (after) (f.key === 'names' && q('[data-ph="born"]') ? q('[data-ph="born"]') as HTMLElement : after).insertAdjacentHTML('afterend', '<p class="pe-ph-row" data-ph="' + f.key + '">' + placeholder(f.key, f.empty || f.label) + '</p>');
        }
      } else if (f.key === 'born') {
        const dd = q('dd[data-fact-v="born"]');
        if (dd) dd.insertAdjacentHTML('beforeend', ' ' + pen('born', f.label) + (rule1() && bornWaits() ? ' ' + checked() : ''));
      } else if (f.key === 'died' || f.key === 'buried' || f.key === 'text:evidence') {
        const k = f.key.replace('text:', '');
        const dd = q('dd[data-fact-v="' + k + '"]');
        const living = isLiving(P0);
        if (dd) dd.insertAdjacentHTML('beforeend', ' ' + pen(f.key, f.label));
        else if (f.key === 'died' || f.key === 'buried' || w.admin) {
          /* someone living: "has died" is a report (not on their own page); a burial only for someone who has died */
          const words = f.key === 'died' && living ? 'that ' + first() + ' has died' : f.empty || f.label;
          if (f.key === 'died' && living && w.own) continue;
          const after = q('[data-ph="died"]') || q('[data-ph="born"]') || q('[data-fact="dates"]');
          if (after) after.insertAdjacentHTML('afterend', '<p class="pe-ph-row" data-ph="' + f.key + '">' + (f.key === 'died' && living ? placeholder(f.key, words).replace('</span> Add ', '</span> Report ') : placeholder(f.key, words)) + '</p>');
        }
      } else if (f.key.indexOf('text:') === 0) {
        const el = q('[data-fact="' + f.key.slice(5) + '"]');
        if (el) el.insertAdjacentHTML('beforeend', ' ' + pen(f.key, f.label));
        else if (w.admin) {
          /* an empty research text: only an administrator is offered it, quietly, where it would stand */
          const at = f.key === 'text:summary' ? q('[data-fact="about"]') || null : q('#ps-sources');
          const html = '<p class="pe-ph-row" data-ph="' + f.key + '">' + placeholder(f.key, f.empty || f.label) + '</p>';
          if (f.key === 'text:summary') { if (at) at.insertAdjacentHTML('afterend', html); else { const m = q('#p-main'); if (m) m.insertAdjacentHTML('afterbegin', html); } }
          else if (at) at.insertAdjacentHTML('beforebegin', html);
        }
      } else if (f.key === 'status' || f.key === 'group') {
        const tags = q('[data-fact="tags"]');
        if (!tags) continue;
        const at = f.key === 'status' ? tags.querySelector('.pill') : q('[data-fact="group"]');
        if (at) at.insertAdjacentHTML('afterend', pen(f.key, f.label));
        else tags.insertAdjacentHTML('beforeend', placeholder(f.key, f.label === 'branch' ? 'a branch' : f.label));
      } else if (f.key === 'about') {
        const sec = q('[data-fact="about"]');
        if (sec) sec.insertAdjacentHTML('afterbegin', '<span class="pe-pen-at">' + pen('about', f.label) + '</span>');
        else {
          const main = q('#p-main');
          if (main) main.insertAdjacentHTML('afterbegin', '<section class="p-own pe-ph-sec" data-fact="about">' + placeholder('about', f.empty || f.label) + '</section>');
        }
      }
    }
    decorateParagraphs();
    chips();
  }
  /* the narrative's paragraphs: a pencil and "Take away" at each, "Add a paragraph" after them */
  function decorateParagraphs(): void {
    if (!P || !P.paragraphs) return;
    const paras = P.paragraphs;
    root.querySelectorAll<HTMLElement>('[data-para]').forEach((el) => {
      const pv = paras.find((x) => String(x.index) === el.dataset.para);
      if (!pv || !pv.editable || el.querySelector('.pe-pen')) return;
      el.insertAdjacentHTML('beforeend', ' <span class="pe-line-b"><button type="button" class="pe-pen" id="pe-pen-para-' + pv.index + '" data-para-edit="' + pv.index + '" aria-label="Edit paragraph ' + (pv.index + 1) + ' of the life story" title="Edit">' + PEN + '</button>' +
        (pv.removable ? '<button type="button" class="pe-drop" id="pe-drop-para-' + pv.index + '" data-para-drop="' + pv.index + '">Take away<span class="sr"> paragraph ' + (pv.index + 1) + '</span></button>' : '') + '</span>');
    });
    if (P.lists && P.lists.paragraphs.canAdd && !q('.pe-para-add')) {
      const after = q('[data-fact="bio"]') || q('[data-fact="bio-none"]');
      if (after) after.insertAdjacentHTML('afterend', '<p class="pe-ph-row pe-para-add">' + placeholder('para:new', 'a paragraph to the life story') + '</p>');
    }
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

  /* the lines of "A life over time": a pencil and "Take away" beside each that may be changed; "Tell us this is wrong"
     beside the research's for a member; "Add a home / an event / work" at the end; lines the life view does not show
     (none should be) listed after it, so that every one can be reached */
  function decorateLife(): void {
    const life = u.$('p-life');
    if (!P || !life || !life.querySelector('.life-years > *, .life-list, .lf')) return;
    const w = who(), seen = new Set<string>();
    const byKey = new Map<string, LifeItem[]>();
    P.life.forEach((l) => { const k = itemKey(l); byKey.set(k, (byKey.get(k) || []).concat(l)); });
    life.querySelectorAll<HTMLElement>('li[data-lk]').forEach((li) => {
      if (li.dataset.peDone) return;
      li.dataset.peDone = '1';
      const cand = (byKey.get(li.dataset.lk || '') || []).filter((l) => !seen.has(l.id));
      const l = cand[0];
      if (!l) return;
      seen.add(l.id);
      li.dataset.peLine = l.id;
      const what = li.querySelector('.what') || li;
      what.insertAdjacentHTML('beforeend', lineButtons(l, w));
    });
    life.querySelectorAll<HTMLElement>('li[data-pe-line]').forEach((li) => { seen.add(li.dataset.peLine || ''); });
    const rest = P.life.filter((l) => l.editable && !seen.has(l.id));
    const old = life.querySelector('.pe-more'); if (old) old.remove();
    if (rest.length) life.insertAdjacentHTML('beforeend', '<div class="pe-more"><p class="pe-more-h">Also on ' + esc(yourPage()) + '</p><ul class="pe-more-list">' + rest.map((l) => '<li class="lf" data-pe-line="' + esc(l.id) + '" data-pe-done="1"><span class="what"><span class="lf-t">' + esc(lineWords(l)) + '</span>' + lineButtons(l, w) + '</span></li>').join('') + '</ul></div>');
    if (!life.querySelector('.pe-adds') && P.can.edit) life.insertAdjacentHTML('beforeend', '<div class="pe-adds" data-pe-done="1">' + ADDS.map(([k, words]) => '<button type="button" class="pe-ph" id="pe-pen-add-' + k + '" data-fact-edit="add:' + k + '"><span aria-hidden="true">+</span> ' + esc(words) + '</button>').join('') + '</div>');
    chips(true);
    lock();
    if (saidLater) { const [at, words] = saidLater; saidLater = null; if (anchorOf(at) || anchorOf('add:')) { const a = anchorOf(at) || anchorOf('add:'); if (a) a.insertAdjacentHTML(a.tagName === 'LI' ? 'beforeend' : 'afterend', '<p class="pe-saved' + (/administrator|asked|agree/i.test(words) ? ' pe-sent' : '') + '">' + esc(words) + '</p>'); } }
  }
  function lineWords(l: LifeItem): string {
    const years = l.type === 'home' ? [l.fromYear, l.toYear].filter((x) => x).join(' to ') : [l.date, l.end].filter(Boolean).join(' to ');
    return [l.type === 'home' ? l.place : l.title || l.text, years].filter(Boolean).join(', ');
  }
  function lineButtons(l: LifeItem, w: Who): string {
    const what = l.type === 'home' ? 'the home in ' + l.place : '“' + (l.title || l.text) + '”';
    if (!l.editable) return w.admin || l.origin !== 'research' ? '' : ' <a class="pe-wrong" href="#suggest-' + esc(id) + '">Tell us this is wrong</a>';
    return '<span class="pe-line-b"><button type="button" class="pe-pen" id="pe-pen-life-' + esc(l.id) + '" data-line="' + esc(l.id) + '" aria-label="Edit ' + esc(what) + '" title="Edit">' + PEN + '</button>' +
      '<button type="button" class="pe-drop" id="pe-drop-' + esc(l.id) + '" data-drop="' + esc(l.id) + '">Take away<span class="sr"> ' + esc(what) + '</span></button>' + (P && rule1() && changeWaits(l, true, P.can) ? checked() : '') + '</span>';
  }

  /* the waiting changes, each under the fact it is about */
  function chips(lifeOnly?: boolean): void {
    if (!P) return;
    const now = Date.now(), agreedBy = confirmer(P.can) !== 'an administrator' ? confirmer(P.can) : '';
    root.querySelectorAll(lifeOnly ? '#p-life .pe-wait' : '.pe-wait').forEach((x) => { x.remove(); });
    for (const c of P.pending) {
      const k = sectionOf(c.op, P.life), t = targetOf(c.op);
      const life = k === 'homes' || k === 'events' || k === 'work';
      if (lifeOnly !== undefined && lifeOnly !== life) continue;
      const at = life ? (t && anchorOf('life:' + t)) || anchorOf('add:') : anchorOf(chipAt(c.op, k)) || anchorOf('header');
      if (!at) continue;
      const html = '<div class="pe-wait"><span>' + esc(waitingWords(c, P.life, now, c.agreed ? agreedBy : '')) + '</span>' + (c.canWithdraw ? ' <button type="button" class="btn quiet small" data-withdraw="' + esc(c.id) + '">Take it back</button>' : '') + '</div>';
      if (at.tagName === 'LI') at.insertAdjacentHTML('beforeend', html); else at.insertAdjacentHTML('afterend', html);
    }
  }
  /** The fact a waiting change is shown under (a change of several fields: under the first). */
  function chipAt(op: ProfileOp, k: SectionKey): string {
    if (op.op === 'paragraph-add') return 'para:new';
    if (op.op === 'paragraph-edit' || op.op === 'paragraph-remove') return 'para:' + op.index;
    if (op.op === 'fields' && k === 'text') { const t = TEXT_FIELDS.find((x) => x in op.fields); return 'text:' + (t || 'summary'); }
    return k;
  }
  /* while a form is open, every other button that opens one waits */
  function lock(): void {
    root.querySelectorAll<HTMLButtonElement>('[data-fact-edit], [data-line], [data-drop], [data-withdraw], [data-para-edit], [data-para-drop]').forEach((b) => { b.disabled = !!open && !b.closest('#pe-form'); });
  }

  /* ---------- the forms ---------- */
  function lineOf(item: string | null): LifeItem | null { return P && item && item !== 'new' ? P.life.find((l) => l.id === item) || null : null; }
  function actions(save: string, danger?: boolean): string {
    return '<div class="pe-actions"><button type="submit" class="btn' + (danger ? ' danger' : '') + '" id="pe-save">' + esc(save) + '</button><button type="button" class="btn quiet" id="pe-cancel">Cancel</button></div>';
  }
  const formOpen = (inner: string): string => '<form class="form pe-form" id="pe-form" novalidate>' + u.formTop() + inner + '</form>';
  function yearBox(fid: string, label: string, v: number | null | undefined): string { return field({ id: fid, label, optional: true, value: v ? String(v) : '', cls: 'pe-year', attrs: YEAR_ATTRS }); }

  function form(k: SectionKey): string {
    if (!P || !open) return '';
    const h = P.header;
    if (open.remove) {
      const pw = k === 'para' ? paraOf(open.item) : null;
      const what = k === 'names' ? (h.names.find((n) => n.id === open!.item) || { full: '' }).full : pw ? '“' + (pw.text.replace(/<[^>]*>/g, '').slice(0, 80)) + (pw.text.length > 80 ? '…' : '') + '”' : lineOf(open.item)?.place || lineOf(open.item)?.title || '';
      return formOpen('<p class="pe-q">Take away <b>' + esc(what) + '</b> from ' + yourPage() + '?</p>' +
        field({ id: 'pe-why', label: 'Why?', textarea: true, rows: 2, hint: 'A few words for the record, such as “It was a mistake” or “I never lived there”.', attrs: ' maxlength="300"' }) + actions('Take it away', true));
    }
    if (k === 'header') {
      const pics = h.pictures.filter((x) => x.canBePortrait);
      const choose = !own() && !admin() ? '<p class="note">Only ' + esc(first()) + ' or an administrator chooses the profile picture.</p>' : pics.length
        ? '<fieldset class="group pe-pics"><legend>Profile picture</legend><p class="hint" id="pe-pic-hint">Choose one of your pictures. The square cut from it shows beside your name.</p><div class="pe-pic-row">' +
          pics.map((x, i) => '<label class="pe-pic"><input type="radio" name="pe-pic" value="' + esc(x.mediaId) + '"' + (x.chosen ? ' checked' : '') + ' aria-describedby="pe-pic-hint"><img src="' + esc(x.url || pictureUrl(x.photo)) + '" alt=""><span>' + esc(x.caption || 'Picture ' + (i + 1)) + '</span></label>').join('') + '</div></fieldset>'
        : '<p class="note">To choose a profile picture, first add a picture of yourself on <a href="#my-story-pictures">My story</a>.</p>';
      return formOpen(field({ id: 'pe-name', label: 'Name on ' + yourPage(), value: h.name.value, required: true, hint: own() ? 'As the family knows you, for example “Kit Alder”.' : 'As the family knows them, for example “Kit Alder”.', attrs: ' maxlength="200" autocomplete="name"' }) +
        field({ id: 'pe-bs', label: 'Surname at birth', optional: true, value: h.birthSurname.value || '', hint: 'If it was different, for example before marriage.', attrs: ' maxlength="200" autocomplete="off"' }) +
        '<fieldset class="group pe-sex"><legend>Sex</legend><div class="pe-radios">' + ([['F', 'Female'], ['M', 'Male'], ['U', 'Not recorded']] as const).map((x) => '<label class="pe-radio"><input type="radio" name="pe-sex" value="' + x[0] + '"' + (h.sex.value === x[0] ? ' checked' : '') + '> ' + x[1] + '</label>').join('') + '</div></fieldset>' +
        choose + src() + actions('Save'));
    }
    if (k === 'names') {
      /* the names there are, each with "Take away" where it may be, then a new one */
      const rows = h.names.map((n) => '<li><span><b>' + esc(n.full) + '</b> <span class="pe-nk">' + esc(NAME_KIND_WORDS[n.kind] || n.kind) + (n.fromYear ? ', from ' + n.fromYear : '') + '</span></span>' + (n.editable ? '<button type="button" class="pe-drop" data-drop="' + esc(n.id) + '">Take away<span class="sr"> the name ' + esc(n.full) + '</span></button>' : '') + '</li>').join('');
      return formOpen((rows ? '<ul class="pe-names">' + rows + '</ul><p class="pe-sub">Add another</p>' : '') + field({ id: 'pe-nk', label: 'What kind of name', options: NAME_KINDS.map((x) => [x, NAME_KIND_WORDS[x]] as const), value: 'married' }) +
        field({ id: 'pe-nf', label: 'The name in full', required: true, hint: 'For example “Kit Rowan”.', attrs: ' maxlength="200" autocomplete="off"' }) +
        yearBox('pe-ny', 'From the year', null) + src() + actions('Add the name'));
    }
    if (k === 'about' && !own()) {
      /* an administrator may only take someone's own words away, saying why */
      return formOpen('<p class="pe-q">Take ' + esc(first()) + '’s own words away from the page? Only ' + esc(first()) + ' writes them; you can empty them, and the reason is kept.</p>' +
        field({ id: 'pe-why', label: 'Why?', textarea: true, rows: 2, attrs: ' maxlength="300"' }) + actions('Take the words away', true));
    }
    const P0 = P;
    if (k === 'died') {
      const d = P0.died.value || {}, report = !!P0.died.report || (isLiving(P0) && !admin());
      return formOpen((report ? '<p class="pe-report">This goes to the administrators only. ' + esc(first()) + ' is not told.</p>' : '') +
        dateField('pe-dd', 'Date of death', false, d.d || '', { sure: true }) +
        placeField('pe-dp', 'Place of death', { value: d.p || '', cc: d.cc, rg: d.rg }) + src() + actions(report ? 'Send the report' : 'Save'));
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
      return formOpen(field({ id: 'pe-status', label: 'How sure the record is', options: GRADES, value: P0.status ? P0.status.value : 'unknown', hint: 'Your judgement as an administrator: it shows as the mark beside the name.' }) + src() + actions('Save'));
    }
    if (k === 'group') {
      const opts: (readonly [string, string])[] = [['', 'No branch'] as const, ...(st.meta.branches || []).map((x): readonly [string, string] => [String(x.id), String(x.label)])];
      return formOpen(field({ id: 'pe-group', label: 'Branch', options: opts, value: P0.group && P0.group.value ? P0.group.value : '' }) + src() + actions('Save'));
    }
    if (k === 'about') {
      const t = P.about.value || '';
      return formOpen(field({ id: 'pe-about', label: 'In your own words', textarea: true, rows: 7, value: t, hint: 'Plain text: what you do, where you grew up, what you would like the family to know. It shows on your page above the family research.', attrs: ' maxlength="' + (ABOUT_MAX + 200) + '"' }) +
        '<p class="pe-count" id="pe-about-n">' + esc(countWords(t.length, ABOUT_MAX)) + '</p>' + actions('Save'));
    }
    if (k === 'born') {
      const b = P.born.value || {};
      return formOpen(dateField('pe-bd', 'Date of birth', false, b.d || '', { sure: true, hint: 'The year is enough. Add the month and the day if you like.' }) +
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
        dateField('pe-date', 'When', false, l ? l.date : '', { sure: true }) +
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
  function yearOfText(s: string): number | null { const m = /\b(\d{4})\b/.exec(s || ''); return m ? Number(m[1]) : null; }

  function wireForm(k: SectionKey): void {
    const f = u.el('pe-form', HTMLFormElement);
    places = u.$('pe-place-box') ? placeWire('pe-place') : u.$('pe-bp-box') ? placeWire('pe-bp') : u.$('pe-dp-box') ? placeWire('pe-dp') : u.$('pe-bup-box') ? placeWire('pe-bup') : null;
    if (u.$('pe-dd-box')) dateWire('pe-dd');
    srcCtl = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    if (u.$('pe-bd-box')) { dateWire('pe-bd'); dateSureLock('pe-bd', true); }
    if (u.$('pe-date-box')) dateWire('pe-date');
    const about = u.$('pe-about', HTMLTextAreaElement);
    if (about) {
      const n = u.el('pe-about-n');
      about.addEventListener('input', () => { const len = about.value.length; n.textContent = countWords(len, ABOUT_MAX); n.classList.toggle('over', len > ABOUT_MAX); n.setAttribute('aria-live', len > ABOUT_MAX - 100 ? 'polite' : 'off'); });
    }
    const nk = u.$('pe-nk', HTMLSelectElement);
    if (nk) { const yr = u.el('pe-ny').closest<HTMLElement>('.field'); const fit = (): void => { if (yr) yr.hidden = nk.value !== 'married'; }; nk.addEventListener('change', fit); fit(); }
    u.el('pe-cancel').addEventListener('click', () => { close(); });
    f.addEventListener('submit', (e) => { e.preventDefault(); save(k, f); });
    f.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !(e.target instanceof HTMLSelectElement)) { e.preventDefault(); close(); } });
    snapshot = formState(f);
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
    if (b.dataset.withdraw) { withdraw(b); return; }
    /* inside the names form: "Take away" beside a name turns the form into the question why */
    if (open && open.key === 'names' && b.dataset.drop && b.closest('#pe-form')) { begin({ key: 'names', item: b.dataset.drop, remove: true, back: open.back, at: 'names' }); return; }
    if (open) return;
    const fk = b.dataset.factEdit;
    if (fk && fk.indexOf('add:') === 0) begin({ key: fk.slice(4) as SectionKey, item: 'new', remove: false, back: b.id, at: 'add:' });
    else if (fk === 'para:new') begin({ key: 'para', item: 'new', remove: false, back: b.id, at: 'para:new' });
    else if (fk) { const f = FACTS.find((x) => x.key === fk); if (f && f.form) begin({ key: f.form, item: f.form === 'names' ? 'new' : f.form === 'text' ? fk.slice(5) : null, remove: false, back: b.id, at: fk }); }
    else if (b.dataset.paraEdit) begin({ key: 'para', item: b.dataset.paraEdit, remove: false, back: b.id, at: 'para:' + b.dataset.paraEdit });
    else if (b.dataset.paraDrop) begin({ key: 'para', item: b.dataset.paraDrop, remove: true, back: 'pe-pen-para-new', at: 'para:' + b.dataset.paraDrop });
    else if (b.dataset.line) { const l = lineOf2(b.dataset.line); if (l) begin({ key: sectionKeyOf(l), item: l.id, remove: false, back: b.id, at: 'life:' + l.id }); }
    else if (b.dataset.drop) { const l = lineOf2(b.dataset.drop); if (l) begin({ key: sectionKeyOf(l), item: l.id, remove: true, back: b.id, at: 'life:' + l.id }); }
  }
  function begin(to: Open): void {
    shut();
    open = to;
    const at = anchorOf(to.at) || anchorOf('header');
    if (!at) { open = null; return; }
    const title = to.remove ? 'Take it away?' : to.key === 'about' && !own() ? 'In ' + first() + '’s own words' : to.key === 'text' ? cap(TEXT_WORDS[(to.item || 'summary') as TextField]) : TITLES[to.key];
    const box = '<div class="pe-inline" id="pe-in" role="group" aria-labelledby="pe-in-h"><h2 class="pe-in-h" id="pe-in-h" tabindex="-1">' + esc(title) + '</h2>' + form(to.key) + '</div>';
    if (at.tagName === 'LI') at.insertAdjacentHTML('afterend', '<li class="pe-li">' + box + '</li>'); else at.insertAdjacentHTML('afterend', box);
    (markOf(to.at) || at).classList.add('pe-editing');
    wireForm(to.key);
    lock();
    const h = u.$('pe-in-h');
    if (h) { h.focus({ preventScroll: true }); h.scrollIntoView({ block: 'nearest', behavior: u.reduced() ? 'auto' : 'smooth' }); }
  }
  /* takes the open form away (nothing is redrawn) */
  function shut(): void {
    const box = u.$('pe-in');
    if (box) { const li = box.closest('.pe-li'); (li || box).remove(); }
    root.querySelectorAll('.pe-editing').forEach((x) => { x.classList.remove('pe-editing'); });
    open = null; places = null; srcCtl = null;
  }
  let stalePage = false;
  function close(said?: string): void {
    const back = open ? open.back : '', at = open ? open.at : '';
    if (stalePage) { stalePage = false; shut(); redrawThen(back, at, said || ''); return; }
    shut(); lock();
    const b = (back && u.$(back)) || u.$('pe-pen-' + at);
    if (b) b.focus({ preventScroll: true });
    if (said) saidAt(at, said);
  }
  /* "Saved" (or what became of it) beside the fact, and said politely */
  let saidLater: [string, string] | null = null;
  function saidAt(at: string, words: string): void {
    /* a line of the life: said once "A life over time" has arrived (it is drawn after the page) */
    if ((at.indexOf('life:') === 0 || at.indexOf('add:') === 0) && !anchorOf(at)) {
      saidLater = [at, words];
      const live0 = u.$('pe-live'); if (live0) { live0.textContent = ''; setTimeout(() => { live0.textContent = words; }, 60); }
      return;
    }
    const a = anchorOf(at) || anchorOf('add:') || anchorOf('header');
    root.querySelectorAll('.pe-saved').forEach((x) => { x.remove(); });
    if (a) {
      const html = '<p class="pe-saved' + (/administrator|asked|agree/i.test(words) ? ' pe-sent' : '') + '">' + esc(words) + '</p>';
      if (a.tagName === 'LI') a.insertAdjacentHTML('beforeend', html); else a.insertAdjacentHTML('afterend', html);
      setTimeout(() => { root.querySelectorAll('.pe-saved').forEach((x) => { x.remove(); }); }, 9000);
    }
    const live = u.$('pe-live');
    if (live) { live.textContent = ''; setTimeout(() => { live.textContent = words; }, 60); }
  }
  /** after a change: the page drawn again where it stands; then the focus back on the fact's button and the words beside it */
  function redrawThen(back: string, at: string, words: string, alert?: string): void {
    if (!P) return;
    keep = { id, P, after: (here) => {
      const b = u.$(back) || u.$('pe-pen-' + at) || u.$('pe-pen-add-' + at.replace(/^add:/, ''));
      if (b) b.focus({ preventScroll: true });
      if (words) here.saidAt(at, words);
      if (alert) { const a = here.anchorOf(at); if (a) a.insertAdjacentHTML(a.tagName === 'LI' ? 'beforeend' : 'afterend', '<p class="pe-moved" role="alert">' + esc(alert) + '</p>'); }
    } };
    o.redraw().then(() => { if (keep) { keep = null; decorate(); } }, () => { keep = null; shut(); decorate(); });
  }
  const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
  const paraOf = (i: string | null): { index: number; text: string } | null => { const pv = P && P.paragraphs ? P.paragraphs.find((x) => String(x.index) === i) : undefined; return pv ? { index: pv.index, text: pv.text } : null; };
  /** Leaving editing with a form open and changed: asked first. */
  function leave(to: string): void {
    if (!dirty()) { o.leave(to); return; }
    u.ask({ title: 'Leave without saving?', body: '<p>What you typed under “' + esc(open ? TITLES[open.key] : '') + '” has not been saved.</p>', ok: 'Leave without saving', cancel: 'Stay' }).then((yes) => { if (yes) o.leave(to); });
  }

  /* ---------- saving ---------- */
  function save(k: SectionKey, f: HTMLFormElement): void {
    if (!P || !open) return;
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
      if (w.length < 3 || w.length > 300) errs.push({ id: 'pe-why', msg: 'Say in a few words why (3 to 300 characters).' });
      else if (/[<>]/.test(w)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
      return w;
    };
    if (open.remove) {
      const w = why();
      if (k === 'names') ops.push({ op: 'name-remove', id: open.item || '', reason: w });
      else if (k === 'para') { const pw = paraOf(open.item); if (pw) ops.push({ op: 'paragraph-remove', index: pw.index, reason: w, was: pw.text }); }
      else ops.push({ op: 'life-remove', id: open.item || '', reason: w });
    } else if (k === 'about' && !own()) {
      note = why();
      ops.push({ op: 'fields', fields: { about: null }, was: { about: P.about.value } });
    } else if (k === 'died') {
      const now = P.died.value || {};
      const d = dateValueCheck('pe-dd', errs, { what: 'the date of death', maxLen: 120, original: now.d || '' });
      const pl = places ? places.check(errs, { what: 'the place of death', maxLen: 200, original: now.p || '' }) : { text: '', cc: '', rg: '' };
      srcs = sources();
      const died: Record<string, unknown> = {};
      if ((now.d || '') !== d) died.d = d || null;
      if ((now.p || '') !== pl.text) { died.p = pl.text || null; if (pl.text && pl.cc) { died.cc = pl.cc; if (pl.rg) died.rg = pl.rg; } }
      if (Object.keys(died).length) {
        const living = isLiving(P) && (!!d || !!pl.text);
        ops.push({ op: 'fields', fields: { died, ...(living ? { living: false } : {}) }, was: { died: { d: now.d ?? null, p: now.p ?? null }, ...(living ? { living: true } : {}) } } as ProfileOp);
      }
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
      if (!t) errs.push({ id: 'pe-pv', msg: pw ? 'To take the paragraph away, use “Take away” beside it.' : 'Write the paragraph.' });
      srcs = sources();
      if (t && pw && pw.text.replace(/<[^>]*>/g, '') !== t) ops.push({ op: 'paragraph-edit', index: pw.index, text: t, was: pw.text });
      else if (t && !pw) ops.push({ op: 'paragraph-add', text: t });
    } else if (k === 'status') {
      const v = val('pe-status'); srcs = sources();
      if (P.status && v !== P.status.value) ops.push({ op: 'fields', fields: { status: v }, was: { status: P.status.value } });
    } else if (k === 'group') {
      const v = val('pe-group') || null, old = P.group ? P.group.value : null; srcs = sources();
      if (v !== old) ops.push({ op: 'fields', fields: { group: v }, was: { group: old } });
    } else if (k === 'header') {
      const name = val('pe-name'), bs = val('pe-bs');
      if (!name) errs.push({ id: 'pe-name', msg: 'Your name is needed.' });
      [['pe-name', name, 'The name'], ['pe-bs', bs, 'The surname']].forEach(([fid, v, what]) => { if (/[<>]/.test(v)) errs.push({ id: fid, msg: what + ' must be plain text: leave out < and >.' }); });
      const sexIn = f.querySelector<HTMLInputElement>('input[name="pe-sex"]:checked'), sex = (sexIn ? sexIn.value : P.header.sex.value) as Sex;
      const fields = headerChange({ name: P.header.name.value, birthSurname: P.header.birthSurname.value, sex: P.header.sex.value }, { name, birthSurname: bs, sex });
      srcs = sources();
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
      const d = dateValueCheck('pe-bd', errs, { what: 'the date of birth', maxLen: 120, original: P.born.value.d || '' });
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
    const btn = u.el('pe-save', HTMLButtonElement);
    u.busy(btn, true, 'Saving…');
    run(ops, srcs, k, f, btn, later, note);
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
    const date = dateValueCheck('pe-date', errs, { what: 'the date', maxLen: 80, original: l ? l.date : '' });
    const kindSel = u.$('pe-kind', HTMLSelectElement), kind = kindSel ? kindSel.value : l && isEventKind(l.kind) ? l.kind : 'other';
    const story = !!l && isStoryLine(l);
    return errs.length > n0 ? null : { type: 'event', kind, title, ...(date ? { date } : {}), ...(place ? { place } : {}), ...(!story && org ? { organization: org } : {}), ...(!story && text ? { text } : {}) };
  }

  /* one save may be two changes (the header's fields, then its picture): one after the other, stopping at a refusal */
  /* A save may be several changes (each field of the header, the date and the place of birth, the picture): one
     request each, one after the other, so that one which waits for an administrator never holds up one that applies
     at once. It stops at the first refusal; what went before it stays done, and the line says so. */
  function run(ops: ProfileOp[], sources: SourceRef[], k: SectionKey, f: HTMLFormElement, btn: HTMLButtonElement, later: (() => ProfileOp | null) | null, note = ''): void {
    const saved: string[] = [], sent: string[] = [];
    const send = (op: ProfileOp): Promise<void> => {
      const change: ProfileChange = { op, sources: op.op === 'portrait' || op.op === 'name-remove' || op.op === 'life-remove' || op.op === 'paragraph-remove' || (op.op === 'fields' && 'about' in op.fields) ? [] : sources, ...(note ? { note } : {}) };
      return profileApi.send(id, change).then((r) => {
        indexStale = true;
        if (r.applied && r.profile) P = r.profile;
        /* the server may split a save itself: the new part applied (`change`), the critical part waiting (`waiting`) */
        (r.applied ? saved : sent).push(opNoun(r.change && r.change.op ? r.change.op : op));
        if (r.applied && Array.isArray(r.waiting)) r.waiting.forEach((w) => { sent.push(opNoun(w.op)); });
      });
    };
    const step = (i: number): Promise<void> => {
      if (i < ops.length) return send(ops[i]).then(() => step(i + 1));
      const last = later ? later() : null; later = null;
      return last ? send(last) : Promise.resolve();
    };
    const removal = ops.length === 1 && (ops[0].op === 'name-remove' || ops[0].op === 'life-remove' || ops[0].op === 'paragraph-remove');
    const said = (): string => (!own() && sent.length && !saved.length ? (P ? sentWords(P.can, sent.length) : 'Sent.') : sent.length && !saved.length && sent.length === 1 ? 'Sent. An administrator will check it.' : removal && saved.length ? 'Taken away.' : own() ? resultWords(saved, sent) : resultWords(saved, sent).replace(/\byour\b/g, 'the').replace(/\bYour\b/g, 'The'));
    const settle = (): Promise<void> => (sent.length ? profileApi.get(id).then((p) => { P = p; }, () => undefined) : Promise.resolve());
    const back = open ? open.back : '', at = open ? open.at : '';
    step(0).then(settle).then(() => {
      if (!alive()) return;
      redrawThen(back, at, said());
    }, (e: StoreError) => {
      if (!alive()) return;
      u.busy(btn, false);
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
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (e.code === 'changed_since') {
      const back = open ? open.back : '', at = open ? open.at : '';
      profileApi.get(id).then((p) => {
        if (!alive()) return;
        P = p;
        redrawThen(back, at, '', 'This was changed somewhere else while you had it open, so your change was not saved. The page now shows what is saved. Make your change again if it is still needed.');
      }, () => { u.showErrors(f, [{ id: '', msg: e.message }]); });
      return;
    }
    let at = '';
    if (e.code === 'street_address') at = places ? places.focusId() : '';
    else if (e.code === 'source_required' || e.code === 'invalid_source') { if (srcCtl) { srcCtl.open(); at = srcCtl.focusId(); } }
    else if (e.code === 'reason_required') at = u.$('pe-why') ? 'pe-why' : '';
    const msg = (before ? before + ' But: ' : '') + (e.code === 'street_address' ? TOWN_ONLY : e.message || 'That could not be saved. Try again.');
    u.showErrors(f, [{ id: at, msg }]);
    void k;
  }

  function withdraw(b: HTMLButtonElement): void {
    const cid = b.dataset.withdraw || '';
    const c = P ? P.pending.find((x) => x.id === cid) : null;
    const k: SectionKey = c && P ? sectionOf(c.op, P.life) : 'header';
    const t = c ? targetOf(c.op) : null;
    const at = k === 'homes' || k === 'events' || k === 'work' ? (t ? 'life:' + t : 'add:') : k;
    u.busy(b, true, 'Taking it back…');
    profileApi.withdraw(cid).then(() => profileApi.get(id)).then((p) => {
      if (!alive()) return;
      P = p;
      redrawThen('pe-pen-' + at, at, 'Taken back. Nothing was changed.');
    }, (e: StoreError) => {
      u.busy(b, false);
      b.insertAdjacentHTML('afterend', '<span class="field-err">' + esc(e.code === 'already_decided' ? 'An administrator has decided it already.' : e.message) + '</span>');
    });
  }

  /* ---------- starting (last: every function and constant above is ready, even when it runs at once) ---------- */
  /* after a redraw: the words and the focus are put on this page, by this mount's own helpers */
  if (keep && keep.id === id) { const k = keep; keep = null; P = k.P; start(); if (k.after) k.after({ saidAt, anchorOf }); }
  else {
    keep = null;
    profileApi.get(id).then((p) => { if (!alive()) return; P = p; if (!p.can.edit) { refuseHere(); return; } start(); }, (e: StoreError) => {
      if (!alive()) return;
      if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
      if (o.lede) o.lede.textContent = 'The page could not be opened for editing. ' + (e.message || '');
    });
  }
}
