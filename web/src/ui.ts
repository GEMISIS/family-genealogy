/* Shared state and small helpers. Everything hangs off the registry in core.ts: st = state, u = helpers,
   v = views. This module fills in st and u; every module that reads a helper at load imports it first. */
import { A, FH, st, u } from './core.ts';
import { store } from './store.ts';
import { knownYears } from './year.ts';
import { LONG_WORDS, announce, indicatorHtml, wait as waitIn, whileLoading as whileIn } from './loading.ts';
import type { WaitOptions, WaitShape } from './loading.ts';
import type { Born, Branch, LightPerson, Media, Meta, PersonLine, Story, StoreError, User } from './types.ts';

/** A constructor of one kind of element (`HTMLInputElement`, `HTMLButtonElement`, …). */
export type ElementKind<T extends HTMLElement> = abstract new () => T;

/** What `u.ask` shows. `body` is HTML. */
export interface AskOptions {
  title?: string;
  body?: string;
  ok?: string;
  cancel?: string;
  /** The confirming button is drawn as a dangerous one. */
  danger?: boolean;
}

/** What `u.field` draws: one labelled control with room for its hint and its error. */
export interface FieldOptions {
  id: string;
  label: string;
  /** The control's name (default: its id). */
  name?: string;
  /** An input's type (default text). "password" adds the "Show password" button. */
  type?: string;
  value?: string | number | null;
  /** A select: [value, label] pairs. */
  options?: readonly (readonly [string | number, string])[];
  textarea?: boolean;
  rows?: number;
  /** HTML, shown under the label. */
  hint?: string;
  required?: boolean;
  /** Marks the label "(optional)". */
  optional?: boolean;
  autocomplete?: string;
  /** Further attributes, as HTML (starting with a space). */
  attrs?: string;
  /** A further class on the wrapper. */
  cls?: string;
}

/** What a lifespan is read from: the built years ("1907 – 1970", "b. 1961"), whether the person is living, and their birth when there are no years. */
export interface Lifespan {
  years?: string;
  living?: number | boolean;
  born?: Born;
}

/** One problem with a form: the id of the control it is about ('' for a form-wide problem) and what to say. */
export interface FormError {
  id: string;
  msg: string;
}

export interface PickerOptions {
  id: string;
  label: string;
  optional?: boolean;
  hint?: string;
  placeholder?: string;
  /** The person chosen to begin with. */
  value?: PersonLine | null;
  /** Whose view the matches are worded and ordered in, on a page that looks from someone other than the member (the Tree). */
  as?: string | null;
  /** Called when the person chooses someone, or clears the choice (not by `set`). */
  onChange?: (p: PersonLine | null) => void;
}

export interface Picker {
  get(): PersonLine | null;
  /** Sets the choice without calling onChange. */
  set(p: PersonLine | null): void;
  input: HTMLInputElement;
}

/* The short name of the site (one surname, or whatever the family calls itself): `shortName` of the record's
   meta (`GET /api/meta` online, `data/meta.json` in the read-only build, written from the family config), and
   before the record is read `shortName` of `window.FH` (the generated js/config.js), so the header reads the
   same before and after sign-in. */
declare module './types.ts' {
  interface Meta {
    /** what the header calls the site: "Rowan", "The Rowans" */
    shortName?: string;
    /** one line for the foot of the signed-in pages, from the deployment's configuration */
    credit?: string;
  }
}
declare module './core.ts' {
  interface SiteConfig {
    /** what the header calls the site before the record is loaded (and when its meta has none) */
    shortName?: string;
  }
  interface State {
    /** api mode (the online site) rather than the static build */
    api: boolean;
    /** The people held, by id (people-cache.ts keeps `P`, `KIDS`, `index`, `media` and `M`). Someone who is not here
        has not been asked for, unless everyone is held or `A.absent` says otherwise: `A.need` them first. */
    readonly P: Record<string, LightPerson>;
    /** the children of each person held, by id: some may still have to be asked for */
    readonly KIDS: Record<string, string[]>;
    /** the people at the centre of the record */
    ROOTS: string[];
    /** branches by id */
    GROUP: Record<string, Branch>;
    /** media by id (with `media`: only once everyone is held) */
    readonly M: Record<string, Media>;
    meta: Meta;
    /** the chapters without their bodies, in order */
    stories: Story[];
    readonly media: Media[];
    /** everyone, in the record's order: only where everyone is held (`A.hasEveryone`) */
    readonly index: LightPerson[];
    /** the signed-in person (api mode) */
    user: User | null;
    /** a message for the next page to show once */
    flash: string | null;
    /** unproven leads are drawn (the viewer's choice, kept in localStorage) */
    showLeads: boolean;
  }

  interface Helpers {
    /** the page's <main> */
    main: HTMLElement;
    /** The element with that id, or null. With a kind, null also when it is another kind of element. */
    $<T extends HTMLElement = HTMLElement>(id: string, kind?: ElementKind<T>): T | null;
    /** The element with that id, which the page must have: throws when it is missing (or, with a kind, is another kind of element). */
    el<T extends HTMLElement = HTMLElement>(id: string, kind?: ElementKind<T>): T;
    /** The nearest element matching the selector, from where the event happened up; null when there is none. */
    hit<T extends HTMLElement = HTMLElement>(e: Event, selector: string): T | null;
    esc(s: unknown): string;
    h(html: string): DocumentFragment;
    show(html: string): void;
    /** The whole page waits (nothing of it can be drawn yet): the indicator alone, appearing after 150 ms. Prefer
        `whileLoading` on the one box that waits, so the page's frame stays put. */
    loading(text?: string, shape?: WaitShape): void;
    /** Shows the loading indicator in `box` if the wait lasts more than 150 ms (loading.ts has the rules). → stop:
        call it when the data is here or failed; it resolves when the box may be drawn. */
    wait(box: HTMLElement, words: string, o?: WaitOptions): () => Promise<void>;
    /** The answer of `p`, handed on once the indicator in `box` is gone:
        `u.whileLoading(box, 'Finding the people…', store.search(…), { shape: 'rows', count: 8 }).then(draw, fail)` */
    whileLoading<T>(box: HTMLElement, words: string, p: Promise<T>, o?: WaitOptions): Promise<T>;
    /** A page whose body is all data (a list page): its heading is drawn at once, and the indicator waits under it.
        → the answer, as `whileLoading` hands it on; the page then draws itself whole (with the same heading). */
    /** The indicator as HTML, for a box whose own code takes it away when it is ready (a globe's "Drawing the
        globe…"): it shows itself after 150 ms. Not a live region: the box's own words say what it is. */
    waitHtml(words: string, shape?: WaitShape): string;
    pageWhile<T>(title: string, words: string, p: Promise<T>, o?: WaitOptions & { narrow?: boolean }): Promise<T>;
    problem(title: string, e?: { message?: string } | null, retry?: (() => void) | null): void;
    /** only http(s) links from contributed text become live links ('' otherwise) */
    safeUrl(s: unknown): string;
    debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void;
    /** A day, as "5 Mar 2026". Seconds since the epoch, milliseconds, an ISO string or a Date; '' for nothing. */
    date(s: string | number | Date | null | undefined): string;
    reduced(): boolean;

    initials(p: { name?: string }): string;
    sideClass(p: { id?: string; side?: string }): string;
    avatar(p: { name?: string; side?: string; photo?: string }, extra?: string): string;
    statusWord(s: string): string;
    pill(p: { status?: string; unconfirmed?: 'self' | 'named'; id?: string }): string;
    /** A lifespan for a list, a chip, a card or a heading: "1907 – 1970"; a living person "1961 – now";
        "Living" only when a living person has no year on record. */
    when(p: Lifespan): string;
    /** the same as `when` */
    years(p: Lifespan): string;
    /** A lifespan for a sentence: "born 1961" for a living person, the years on record for anyone else. */
    whenWords(p: Lifespan): string;
    /** The lifespan of someone a page knows by id, with the years its own data came with: the index's
        person when they are in it (so a living person reads "1961 – now"), else those years as written. */
    whenOf(id: string | null | undefined, years?: string | null): string;
    /** What the person is to the starting person, bare and with a capital ("Great-grandfather"); '' when
        no link is on record. For the line under a name in a list. */
    relOf(p: { id: string; rel?: string }): string;
    chip(p: PersonLine, sub?: string | null): string;
    yearOf(p: { born?: Born; years?: string }): number;
    byBirth(a: { born?: Born; years?: string }, b: { born?: Born; years?: string }): number;
    /** parents to draw: proven and probable ones, plus unproven leads when the viewer has them switched on */
    par(p: { parents: string[]; leadParents?: string[] } | null | undefined): string[];
    /** image addresses: the API hands out url; the static build has files beside the page */
    img(m: Media): string | undefined;
    full(m: Media): string | undefined;

    siteTitle(): string;
    /** What the header and Home call the site: the short name the data gives, else the title without a
        closing "family history". One name or several: nothing is assumed about its shape. */
    shortName(): string;
    title(part?: string): void;
    rootNames(): string[];
    rootsAnd(): string;
    /** the two family names, by side */
    sideNames(): { p?: string; m?: string; [side: string]: string | undefined };

    ask(o: AskOptions): Promise<boolean>;
    copy(input: HTMLInputElement | HTMLTextAreaElement, btn: HTMLElement): void;

    field(o: FieldOptions): string;
    wireForm(form: ParentNode): void;
    val(id: string): string;
    clearErrors(form: ParentNode): void;
    showErrors(form: ParentNode, errs: FormError[]): boolean;
    okMsg(form: ParentNode, text: string): void;
    busy(btn: HTMLElement, on: boolean, label?: string): void;
    formTop(): string;
    emailOk(s: string): boolean;
    PW_RULE: string;
    pwProblem(pw: string): string;

    picker(box: HTMLElement, o: PickerOptions): Picker;
  }
}

st.api = store.mode === 'api';
st.ROOTS = []; st.GROUP = {};
st.meta = {}; st.stories = []; st.user = null; st.flash = null;
/* "Show unproven leads": off until the viewer switches it on, and remembered for each member (by account in api
   mode; the read-only build has no accounts, so one key). The value is read when it is first asked for under a
   key, so a sign-in or a change of account picks up that member's own choice. */
{
  let kept = '', on = false;
  const key = (): string => 'fh-leads' + (st.api && st.user ? ':' + st.user.sub : '');
  const read = (): void => { const k = key(); if (k === kept) return; kept = k; on = false; try { on = localStorage.getItem(k) === '1'; } catch (e) { /* off */ } };
  Object.defineProperty(st, 'showLeads', {
    enumerable: true, configurable: true,
    get: (): boolean => { read(); return on; },
    set: (to: boolean): void => { read(); on = !!to; try { localStorage.setItem(kept, on ? '1' : '0'); } catch (e) { /* the choice lasts for this visit */ } },
  });
}

u.$ = <T extends HTMLElement = HTMLElement>(id: string, kind?: ElementKind<T>): T | null => {
  const e = document.getElementById(id);
  if (!e) return null;
  /* without a kind the caller says what the element is: the page is ours, and its ids say what they are */
  if (!kind) return e as T;
  return e instanceof kind ? e : null;
};
u.el = <T extends HTMLElement = HTMLElement>(id: string, kind?: ElementKind<T>): T => {
  const e = u.$(id, kind);
  if (!e) throw new TypeError('The page has no ' + (kind ? kind.name + ' ' : 'element ') + '#' + id);
  return e;
};
u.hit = <T extends HTMLElement = HTMLElement>(e: Event, selector: string): T | null => (e.target instanceof Element ? e.target.closest<T>(selector) : null);
const main = u.main = u.el('main');
u.esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const esc = u.esc;
u.h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content; };
u.show = (html) => { main.innerHTML = ''; main.appendChild(u.h(html)); };
u.loading = (text, shape) => {
  u.show(indicatorHtml(text || 'Opening the family record…', shape || 'panel', undefined, true, esc));
  const ind = main.querySelector<HTMLElement>('[data-ld]');
  if (!ind) return;
  announce(ind);
  main.setAttribute('aria-busy', 'true');
  /* the page replaces it when it is drawn; until then, after a long wait, the honest words */
  const gone = new MutationObserver(() => { if (ind.isConnected) return; gone.disconnect(); clearTimeout(slow); if (!main.querySelector(':scope > [data-ld]')) main.removeAttribute('aria-busy'); });
  gone.observe(main, { childList: true });
  const slow = setTimeout(() => { if (!ind.isConnected) return; const w = ind.querySelector<HTMLElement>('.ld-words'); if (w) { w.removeAttribute('data-words'); w.textContent = LONG_WORDS; } ind.classList.add('ld-slow'); }, 8000);
};
u.wait = waitIn;
u.whileLoading = whileIn;
u.waitHtml = (words, shape) => indicatorHtml(words, shape || 'panel', undefined, true, esc, false, true);
u.pageWhile = (title, words, p, o) => {
  u.show('<div class="wrap' + (o && o.narrow ? ' narrow' : '') + '"><div class="page-h"><h1>' + esc(title) + '</h1></div><div id="page-wait"></div></div>');
  return whileIn(u.el('page-wait'), words, p, o);
};
u.problem = (title, e, retry) => {
  u.show('<div class="wrap"><div class="page-h"><h1>' + esc(title) + '</h1><p>' + esc((e && e.message) || 'Something went wrong.') + '</p></div>' +
    (retry ? '<p><button class="btn" type="button" id="retry">Try again</button></p>' : '<p><a class="btn quiet" href="#home">Back to Home</a></p>') + '</div>');
  if (retry) u.el('retry').addEventListener('click', retry);
};
/* only http(s) links from contributed text become live links */
u.safeUrl = (s) => { const t = String(s || '').trim(); return /^https?:\/\/[^\s]+$/i.test(t) ? t : ''; };
u.debounce = <A extends unknown[]>(fn: (...args: A) => void, ms: number) => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return function (this: unknown, ...a: A): void { clearTimeout(t); t = setTimeout(() => { fn.apply(this, a); }, ms); };
};
u.date = (s) => { if (!s) return ''; const d = new Date(typeof s === 'number' && s < 1e12 ? s * 1000 : s); return isNaN(d.getTime()) ? String(s) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
u.reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- people bits ---------- */
u.initials = (p) => { const n = String(p.name || '?').replace(/[“"(][^”")]*[”")]/g, '').replace(/^(Dr\.|Rev\.|Capt\.|Judge|Gov\.)\s+/i, '').trim().split(/\s+/); return ((n[0] || '?')[0] + (n.length > 1 ? n[n.length - 1][0] : '')).toUpperCase(); };
/* the side is the starting person's (start.ts A.side), so a cousin sees their own father's side; someone who is
   not in the index keeps the side the record files them under */
u.sideClass = (p) => 'side-' + ((p.id && typeof A.side === 'function' && A.side(p.id)) || SIDE[p.side === null ? 's' : p.side || ''] || p.side || 'p');
/* what the server says of someone on both sides, and of a husband's or wife's family (start-local.ts `shadeOf`) */
const SIDE: Record<string, string> = { b: 'r', s: 'n' };
u.avatar = (p, extra) => '<span class="avatar ' + u.sideClass(p) + (extra ? ' ' + extra : '') + '" aria-hidden="true">' + (p.photo ? '<img src="' + esc(p.photo) + '" alt="" loading="lazy">' : esc(u.initials(p))) + '</span>';
const STATUS_WORD: Record<string, string> = { confirmed: 'Confirmed', probable: 'Probable', lead: 'Lead only', unknown: 'Name not yet found', rejected: 'Rejected' };
u.statusWord = (s) => STATUS_WORD[s] || s;
/* somebody nobody has confirmed yet is marked with that, in place of how sure the record is of them */
const UNCONFIRMED = { self: 'Added themselves · not yet confirmed', named: 'Named by a new member · not yet confirmed' };
u.pill = (p) => (p.unconfirmed ? '<span class="pill unconfirmed">' + (p.unconfirmed === 'self' && st.user && p.id && st.user.personId === p.id ? 'You added yourself · not yet confirmed' : UNCONFIRMED[p.unconfirmed]) + '</span>' : p.status ? '<span class="pill ' + esc(p.status) + '">' + esc(u.statusWord(p.status)) + '</span>' : '');
/* The lifespan under a name. The record's years read "1907 – 1970", "c. 1850 – aft. 1900", "d. 1890", and
   "b. 1961" for someone whose death is not on record. A living person has a lifespan like everyone else:
   "1961 – now"; "Living" alone only when no year is known. living/minor are only labels: nobody's details
   are held back because of them. */
function bornYear(p: Lifespan): string {
  const y = String(p.years || '').trim(), m = /^b\.\s*(.+)$/i.exec(y) || /^(.+?)\s*[–-]\s*now$/i.exec(y);
  if (m) return m[1];
  if (/^((c|bef|aft|bp)\.\s*)*\d{3,4}$/i.test(y)) return y;
  if (y) return '';
  const d = /\b(\d{4})\b/.exec(knownYears(p.born && p.born.d));
  return d ? d[1] : '';
}
u.when = (p) => {
  const y = String(p.years || '').trim();
  if (!p.living) return y;
  const b = bornYear(p);
  return b ? b + ' – now' : y || 'Living';
};
u.years = u.when;
u.whenWords = (p) => {
  const y = String(p.years || '').trim();
  if (!p.living) return y;
  const b = bornYear(p);
  return b ? 'born ' + b : y || 'living';
};
u.whenOf = (id, years) => { const p = id ? st.P[id] : undefined; return (p ? u.when(p) : '') || String(years || '').trim(); };
/* start.ts words relationships to the starting person; someone who is not in the index keeps the label they came with */
u.relOf = (p) => (typeof A.rel === 'function' && st.P[p.id] ? A.rel(p.id, { short: true }) : p.rel || '');
u.chip = (p, sub) => '<a class="chip ' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + u.avatar(p) + '<span class="chip-t"><span class="chip-n">' + esc(p.name) + '</span><span class="chip-y">' + esc(sub != null ? sub : (u.when(p) || u.relOf(p))) + '</span>' + (p.unconfirmed ? '<span class="chip-y">Not yet confirmed</span>' : '') + '</span></a>';
u.yearOf = (p) => { const m = knownYears((p.born && p.born.d) || p.years).match(/\b(1[4-9]\d\d|20\d\d)\b/); return m ? +m[1] : 0; };
u.byBirth = (a, b) => (u.yearOf(a) || 9999) - (u.yearOf(b) || 9999);
/* parents to draw: proven and probable ones, plus unproven leads when the viewer has them switched on */
u.par = (p) => { if (!p) return []; const l = st.showLeads && p.leadParents ? p.parents.concat(p.leadParents).slice(0, 2) : p.parents; return (l || []).filter((id) => st.P[id]); };
/* image addresses: the API hands out url; the static build has files beside the page */
u.img = (m) => (st.api ? m.url : (m.thumb || m.file));
u.full = (m) => (st.api ? m.url : m.file);

/* ---------- names from meta (the shell carries none) ---------- */
u.siteTitle = () => st.meta.title || FH.title || 'Family history';
u.shortName = () => {
  const given = st.meta.shortName || FH.shortName;
  if (given) return given;
  /* neither the record nor the deployment gives one: the title, without "family history" */
  const t = u.siteTitle(), cut = t.replace(/\s+(family\s+(history|tree|record|archive)|genealogy)\s*$/i, '').trim();
  return cut || t;
};
u.title = (part) => { document.title = (part ? part + ' · ' : '') + u.siteTitle(); };
u.rootNames = () => { const r = st.meta.rootNames; return r && r.length ? r : st.ROOTS.map((id) => String((st.P[id] || {}).name || '').split(' ')[0]).filter(Boolean); };
u.rootsAnd = () => { const r = u.rootNames(); return r.length < 2 ? (r[0] || 'the children') : r.slice(0, -1).join(', ') + ' and ' + r[r.length - 1]; };
/* the two family names: from "<A> and <B> family history", else from the first branch label on each side */
u.sideNames = () => {
  const m = /^(.+?)\s+(?:and|&)\s+(.+?)\s+family history$/i.exec(st.meta.title || ''), out: ReturnType<typeof u.sideNames> = {};
  if (m) { out.p = m[1]; out.m = m[2]; return out; }
  (st.meta.branches || []).forEach((b) => { const side = String(b.side); if (!out[side]) out[side] = String(b.label || '').split(/[\s,&]+/)[0]; });
  return out;
};

/* ---------- in-page dialog (no alert/confirm/prompt) ---------- */
u.ask = (o) => {
  /* named by type only: a browser without <dialog> has no HTMLDialogElement to test against */
  const d = u.el<HTMLDialogElement>('dlg');
  u.el('dlg-t').textContent = o.title || 'Are you sure?';
  u.el('dlg-b').innerHTML = o.body || '';
  u.el('dlg-ok').textContent = o.ok || 'Continue';
  u.el('dlg-ok').className = 'btn' + (o.danger ? ' danger' : '');
  u.el('dlg-no').textContent = o.cancel || 'Cancel';
  return new Promise((resolve) => {
    function done(): void { d.removeEventListener('close', done); resolve(d.returnValue === 'ok'); }
    d.returnValue = '';
    d.addEventListener('close', done);
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
    u.el('dlg-no').focus();
  });
};

/* ---------- copy to clipboard (falls back to selecting the text) ---------- */
u.copy = (input, btn) => {
  const text = input.value, label = btn.textContent;
  function said(t: string): void { btn.textContent = t; setTimeout(() => { btn.textContent = label; }, 2000); }
  function fallback(): void { input.focus(); input.select(); said('Selected — press Ctrl+C or ⌘C'); }
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(() => { said('Copied'); }, fallback); else fallback();
};

/* ---------- forms ---------- */
u.field = (o) => {
  const id = o.id, desc = [o.hint ? id + '-hint' : '', id + '-err'].filter(Boolean).join(' ');
  const attrs = ' id="' + id + '" name="' + (o.name || id) + '" aria-describedby="' + desc + '"' + (o.required ? ' required aria-required="true"' : '') + (o.autocomplete ? ' autocomplete="' + o.autocomplete + '"' : '') + (o.attrs || '');
  let ctl: string;
  if (o.options) ctl = '<select' + attrs + '>' + o.options.map((x) => '<option value="' + esc(x[0]) + '"' + (String(o.value || '') === String(x[0]) ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('') + '</select>';
  else if (o.textarea) ctl = '<textarea' + attrs + ' rows="' + (o.rows || 4) + '">' + esc(o.value || '') + '</textarea>';
  else ctl = '<input type="' + (o.type || 'text') + '"' + attrs + ' value="' + esc(o.value || '') + '">';
  if (o.type === 'password') ctl = '<span class="pw">' + ctl + '<button type="button" class="btn quiet small" data-reveal="' + id + '" aria-controls="' + id + '" aria-pressed="false">Show password</button></span>';
  return '<div class="field' + (o.cls ? ' ' + o.cls : '') + '"><label for="' + id + '">' + esc(o.label) + (o.optional ? ' <span class="opt">(optional)</span>' : '') + '</label>' +
    (o.hint ? '<p class="hint" id="' + id + '-hint">' + o.hint + '</p>' : '') + ctl + '<p class="field-err" id="' + id + '-err" hidden></p></div>';
};
u.wireForm = (form) => {
  form.querySelectorAll<HTMLElement>('[data-reveal]').forEach((b) => {
    b.addEventListener('click', () => {
      const i = u.el(b.dataset.reveal || '', HTMLInputElement), on = i.type === 'password';
      i.type = on ? 'text' : 'password'; b.textContent = on ? 'Hide password' : 'Show password'; b.setAttribute('aria-pressed', String(on));
    });
  });
};
u.val = (id) => { const e = u.$(id); return e ? String('value' in e ? e.value : undefined).trim() : ''; };
u.clearErrors = (form) => {
  form.querySelectorAll('[aria-invalid]').forEach((e) => { e.removeAttribute('aria-invalid'); });
  form.querySelectorAll<HTMLElement>('.field-err').forEach((e) => { e.hidden = true; e.textContent = ''; });
  const box = form.querySelector<HTMLElement>('.form-err'); if (box) { box.hidden = true; box.innerHTML = ''; }
  const ok = form.querySelector<HTMLElement>('.form-ok'); if (ok) { ok.hidden = true; ok.textContent = ''; }
};
/* errs: [{id, msg}] (id may be empty for a form-wide problem). Inputs are left exactly as typed. */
u.showErrors = (form, errs) => {
  u.clearErrors(form);
  if (!errs.length) return false;
  const box = form.querySelector<HTMLElement>('.form-err');
  errs.forEach((e) => {
    if (!e.id) return;
    const el = u.$(e.id), m = u.$(e.id + '-err');
    if (el) el.setAttribute('aria-invalid', 'true');
    if (m) { m.textContent = e.msg; m.hidden = false; }
  });
  if (box) {
    box.innerHTML = '<p><b>' + (errs.length === 1 ? 'There is a problem' : 'There are ' + errs.length + ' problems') + '</b></p><ul>' + errs.map((e) => '<li>' + (e.id && u.$(e.id) ? '<a href="#' + e.id + '" data-focus="' + e.id + '">' + esc(e.msg) + '</a>' : esc(e.msg)) + '</li>').join('') + '</ul>';
    box.hidden = false;
    box.querySelectorAll<HTMLElement>('[data-focus]').forEach((a) => { a.addEventListener('click', (ev) => { ev.preventDefault(); u.el(a.dataset.focus || '').focus(); }); });
    box.focus();
  }
  return true;
};
u.okMsg = (form, text) => { const ok = form.querySelector<HTMLElement>('.form-ok'); if (ok) { ok.textContent = text; ok.hidden = false; } };
u.busy = (btn, on, label) => {
  const control = btn instanceof HTMLButtonElement || btn instanceof HTMLInputElement ? btn : null;
  if (on) { btn.dataset.label = btn.textContent || ''; btn.textContent = label || 'Working…'; if (control) control.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  else { btn.textContent = btn.dataset.label || btn.textContent; if (control) control.disabled = false; btn.removeAttribute('aria-busy'); }
};
u.formTop = () => '<div class="form-err" role="alert" tabindex="-1" hidden></div><p class="form-ok" role="status" hidden></p>';
u.emailOk = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
u.PW_RULE = 'At least 10 characters, with an upper-case letter, a lower-case letter and a digit.';
u.pwProblem = (pw) => {
  if (pw.length < 10) return 'The password needs at least 10 characters (it has ' + pw.length + ').';
  if (!/[a-z]/.test(pw)) return 'The password needs a lower-case letter.';
  if (!/[A-Z]/.test(pw)) return 'The password needs an upper-case letter.';
  if (!/\d/.test(pw)) return 'The password needs a digit.';
  return '';
};

/* ---------- person search picker (used by People "within", Account "this is me", suggestions, patches) ---------- */
u.picker = (box, o) => {
  const id = o.id, listId = id + '-list';
  let sel: PersonLine | null = o.value || null, hits: LightPerson[] = [], cur = -1, seq = 0;
  box.innerHTML = '<label for="' + id + '">' + esc(o.label) + (o.optional ? ' <span class="opt">(optional)</span>' : '') + '</label>' + (o.hint ? '<p class="hint" id="' + id + '-hint">' + esc(o.hint) + '</p>' : '') +
    '<div class="picker"><div class="picked" id="' + id + '-picked" hidden></div>' +
    '<input id="' + id + '" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + listId + '" aria-describedby="' + (o.hint ? id + '-hint ' : '') + id + '-err" autocomplete="off" spellcheck="false" placeholder="' + esc(o.placeholder || 'Type a name') + '">' +
    '<div class="find-results" id="' + listId + '" role="listbox" aria-label="Matching people" hidden></div></div><p class="field-err" id="' + id + '-err" hidden></p>';
  const input = u.el(id, HTMLInputElement), list = u.el(listId), picked = u.el(id + '-picked');
  function close(): void { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function drawPicked(): void {
    if (sel) {
      picked.innerHTML = '<span class="chip ' + u.sideClass(sel) + '">' + u.avatar(sel) + '<span class="chip-t"><span class="chip-n">' + esc(sel.name) + '</span><span class="chip-y">' + esc(u.when(sel) || u.relOf(sel)) + '</span></span></span><button type="button" class="btn quiet small" id="' + id + '-clear">Choose someone else</button>';
      picked.hidden = false; input.hidden = true;
      u.el(id + '-clear').addEventListener('click', () => { set(null); input.focus(); });
    } else { picked.hidden = true; picked.innerHTML = ''; input.hidden = false; }
  }
  function set(p: PersonLine | null, quiet?: boolean): void { sel = p; input.value = ''; close(); drawPicked(); if (!quiet && o.onChange) o.onChange(p); }
  function mark(): void { list.querySelectorAll('[role=option]').forEach((n, i) => { n.classList.toggle('on', i === cur); n.setAttribute('aria-selected', String(i === cur)); }); if (cur >= 0) input.setAttribute('aria-activedescendant', listId + '-' + cur); }
  const run = u.debounce(() => {
    const q = input.value.trim(), n = ++seq;
    if (!q) { close(); return; }
    store.search({ q, limit: 8, order: 'gen', as: o.as }).then((r) => {
      if (n !== seq) return;
      hits = r.people; cur = hits.length ? 0 : -1;
      list.innerHTML = hits.length ? hits.map((p, i) => '<div role="option" id="' + listId + '-' + i + '" class="opt-row ' + u.sideClass(p) + '" data-i="' + i + '">' + u.avatar(p) + '<span class="chip-t"><span class="chip-n">' + esc(p.name) + '</span><span class="chip-y">' + esc([u.when(p), u.relOf(p)].filter(Boolean).join(' · ')) + '</span></span></div>').join('') : '<div class="none">No one by that name in the record.</div>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true'); mark();
    }, (e: StoreError) => { if (n === seq) { list.innerHTML = '<div class="none">' + esc(e.message) + '</div>'; list.hidden = false; } });
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); }
    else if (e.key === 'Enter') { if (!list.hidden && hits[cur]) { e.preventDefault(); set(hits[cur]); } }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; mark(); }
  });
  input.addEventListener('blur', () => { setTimeout(close, 150); });
  list.addEventListener('mousedown', (e) => { e.preventDefault(); });
  list.addEventListener('click', (e) => { const t = u.hit(e, '[data-i]'); if (t) set(hits[+(t.dataset.i || 0)]); });
  drawPicked();
  return { get: () => sel, set: (p) => { set(p, true); }, input };
};
