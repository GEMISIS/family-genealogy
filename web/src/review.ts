/* Reviewing what waits on a page: one dialog that shows every suggested change at once, before and after, under the
   page's own headings, a block for each person who sent some. Each piece is marked Keep or Don't keep (a member:
   Agree or Not right) without anything being sent; the foot of the dialog, always in view, says what will happen and
   sends all of it in one go, the pieces not looked at included or left for later (review-core.ts has its words and
   what is sent, tested without a page). What became of each piece is then said in its place.

   Opened from a person's page (profile-edit.ts), the administrators' queue (admin.ts) and the member's inbox
   (approvals.ts). The caller says where the pieces come from (`load`) and draws its own page again (`done`).
   The dialog asks for the people its pieces name before it opens (admin-names.ts), so nothing in it fills in
   afterwards.

   Nothing moves when something is chosen: a piece's buttons, its reason and its outcome share one row. */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { hold } from './hold.ts';
import { nav } from './nav.ts';
import { profileApi } from './profile-api.ts';
import type { DecisionResult } from './profile-api.ts';
import { api, enc, store } from './store.ts';
import { familyLinesReady, linked, namesOnCards } from './admin-names.ts';
import { placesReady } from './placefield.ts';
import { changeDetails, nowWords, rowsHtml, sourcesHtml } from './change-card.ts';
import { citedHtml, howList } from './source-check.ts';
import type { Cited } from './source-check.ts';
import { linksChanged } from './story-card.ts';
import { DECLINE_REASONS, reasonProblem, sentWhen } from './profile-core.ts';
import type { ProfileChangeItem } from './profile-core.ts';
import { decisionOf, decisionsOf, footOf, groupsOf, isPageItem, namesakesOf, needsOwnAnswer, pieceTitle, savedWords, sectionsOf, standsAlone } from './review-core.ts';
import type { Decision, FootAction, OtherItem, Piece, ReviewGroup, ReviewItem, ReviewSet } from './review-core.ts';
import type { StoreError, Suggestion } from './types.ts';
import { storyCardBody, storyReviews } from './story-review.ts';

declare module './core.ts' {
  interface App {
    /** The full form of a suggestion that is not a change to a page (admin.ts): edit it before it is kept, change the
        record with it, or remove it for good. `after` is told what was done. */
    suggestionForm?(box: HTMLElement, s: Suggestion, after: (what: 'kept' | 'dropped' | 'removed' | 'changed') => void): void;
    /** What the button that opens it says ("Edit the journey before keeping"). */
    suggestionFormWord?(s: Suggestion): string;
  }
}

const esc = u.esc;

/* ---------- where the pieces come from ---------- */
type Answer = { set: ReviewSet | null; items: ReviewItem[]; otherPage?: string };
/** Something that was there a moment ago may have been decided since: then there is nothing of it to show. */
const oneSet = (ref: string, read: (ref: string) => Promise<Answer> = profileApi.reviewSet): Promise<Answer | null> => read(ref).then((r): Answer => r, (e: StoreError) => { if (e.status === 404 || e.code === 'not_found') return null; throw e; });
/* the same set by the administrators' own route: one who is linked to nobody has no member route */
const adminSet = (ref: string): Promise<Answer | null> => oneSet(ref, (r) => api<Answer>('GET', '/api/admin/review/sets/' + enc(r)));
const found = (x: (Answer | null)[]): ReviewGroup[] => groupsOf(x.filter((a): a is Answer => !!a));

/** One entry of the administrators' queue. */
export const loadRef = (ref: string): Promise<ReviewGroup[]> => adminSet(ref).then((a) => found([a]));
/** What the reader's own assistant sent, by the member's route. */
export const loadOwn = (ref: string): Promise<ReviewGroup[]> => oneSet(ref).then((a) => found([a]));
/** Everything that waits on a person's page (an administrator). `review`: the page's own list, which also has the links sent for another page. */
export function loadPage(personId: string, review: readonly ProfileChangeItem[]): Promise<ReviewGroup[]> {
  return profileApi.reviewSets().then((sets) => {
    const here = sets.filter((s) => s.target.kind === 'person' && s.target.id === personId);
    return Promise.all(here.map((s) => adminSet(s.ref))).then((answers) => {
      const elsewhere = review.filter((x) => !!x.setId && !here.some((s) => s.id === x.setId)).map((x): Answer => {
        const set = sets.find((s) => s.id === x.setId) || null;
        return { set, items: [{ ...x, kind: 'profile' }], ...(set && set.target.name ? { otherPage: set.target.name } : {}) };
      });
      return found([...answers, ...elsewhere]);
    });
  });
}
/** What waits for the member's own answer: `items` as their page or their inbox has them. */
export function loadMine(items: readonly ProfileChangeItem[]): Promise<ReviewGroup[]> {
  const refs = items.map((x) => x.setId || '').filter((x, i, l) => x && l.indexOf(x) === i), ids = new Set(items.map((x) => x.id));
  return Promise.all(refs.map((r) => oneSet(r))).then((answers) => found([
    ...answers.map((a) => a && { ...a, items: a.items.filter((x) => ids.has(x.id)) }),
    { set: null, items: items.filter((x) => !x.setId).map((x) => ({ ...x, kind: 'profile' as const })) },
  ]));
}

/* ---------- a piece that is not a change to a page ---------- */
/** The suggestion as the queue and "My suggestions" show one: the whole of it when it could be read, else what the piece carries. */
function suggestionOf(i: OtherItem, s: Suggestion | undefined): Suggestion {
  return s || { id: i.id, personId: null, personName: null, kind: i.kind as Suggestion['kind'], summary: i.summary, details: i.details, ...(i.after ? { proposed: i.after } : {}), sources: i.sources as Suggestion['sources'], status: 'pending', created: i.created, via: i.via };
}
/** What such a piece says, as HTML: the one place that draws it. (A proper before and after for a story goes here;
    `drawnOther` is called once it is on the page.) */
function otherBody(i: OtherItem, s: Suggestion): string {
  const story = storyCardBody(s), cited = citedHtml(i.after && typeof i.after.cited === 'object' ? (i.after.cited as Cited) : undefined);
  return cited + (story ? story + howList(i.sources as Suggestion['sources']) : A.suggestionBody(s));
}
function drawnOther(el: HTMLElement, s: Suggestion): void {
  if (typeof v.storyDrafts === 'function') v.storyDrafts(el, [s]);
  if (s.status === 'pending') storyReviews(el, [s]);
}

/* ---------- the dialog ---------- */
export interface ReviewOptions {
  title: string;
  /** an administrator keeps or does not keep; a member agrees, or says why not */
  admin: boolean;
  /** a member looks at what their own assistant sent: they keep it or do not, as an administrator would */
  own?: boolean;
  load(): Promise<ReviewGroup[]>;
  /** the piece to show first */
  at?: string;
  /** where the focus goes back to (the first that is still on the page) */
  back: () => (HTMLElement | null)[];
  /** something was decided: the caller reads its page again, once, before the dialog closes. */
  done(r: { words: string; kept: number }): Promise<unknown> | void;
}
const STEP = { rvDlg: 1 };
const REASONS: readonly string[] = ['Not correct', 'No source for it', 'Already on the page', 'Not about this person'];
const idOf = (id: string): string => 'rv-' + id.replace(/[^A-Za-z0-9_-]/g, '_');
let showing = false;

/** Reads what waits, then opens on it. Resolves once it is open: false when nothing waits (any more). */
export function openReview(o: ReviewOptions): Promise<boolean> {
  if (showing) return Promise.resolve(true);
  showing = true;
  return Promise.all([o.load(), nav.here()]).then(([groups, here]) => withSuggestions(groups, !!o.own).then((known) => namesToDraw(groups, known).then(() => {
    if (!groups.length || nav.here() !== here) { showing = false; return groups.length > 0; }
    show(o, groups, known);
    return true;
  }))).catch((e: unknown) => { showing = false; throw e; });
}
/* what the pieces are drawn with: whom they name, and, for a suggestion that can be edited, what its form lists */
function namesToDraw(groups: readonly ReviewGroup[], known: ReadonlyMap<string, Suggestion>): Promise<unknown> {
  const items = groups.flatMap((g) => g.items), forms = known.size > 0;
  return Promise.all([namesOnCards([...items, ...items.flatMap((i) => known.get(i.id) || [])]), forms ? familyLinesReady() : null, forms && linked() ? placesReady()?.catch(() => undefined) : null]);
}
/* the pieces of other kinds are drawn from the whole suggestion (its files, a report's answers) */
function withSuggestions(groups: readonly ReviewGroup[], own: boolean): Promise<Map<string, Suggestion>> {
  if (!groups.some((g) => g.items.some((i) => !isPageItem(i)))) return Promise.resolve(new Map());
  return (own ? store.mySuggestions() : store.admin.suggestions('pending')).then((l) => new Map(l.map((s) => [s.id, s])), () => new Map<string, Suggestion>());
}

function show(o: ReviewOptions, groups: ReviewGroup[], known: Map<string, Suggestion>): void {
  /* the words and the buttons of whoever keeps things */
  const adm = o.admin || !!o.own;
  const pieces: Piece[] = groups.flatMap((g) => sectionsOf(g.items).flatMap((s) => s.items)).map((item) => ({ item, choice: null, fate: null, note: '' }));
  const pieceOf = (id: string | undefined): Piece | undefined => pieces.find((p) => p.item.id === id);
  const lone = pieces.length === 1, narrow = window.matchMedia('(max-width: 700px)').matches;

  document.body.insertAdjacentHTML('beforeend', '<dialog class="pd-dlg rv-dlg' + (lone ? ' rv-lone' : '') + '" id="rv-dlg" aria-labelledby="rv-t"><div class="pd-head"><h2 id="rv-t" tabindex="-1">' + esc(o.title) + '</h2><button type="button" class="btn quiet small pd-x" data-rv="x">Close</button></div>' +
    '<div class="pd-body rv-body" id="rv-body">' + groups.map(groupHtml).join('') + '</div>' +
    '<div class="pd-foot rv-foot"><p class="rv-line" id="rv-line" role="status" aria-live="polite"></p><div class="rv-btns" id="rv-btns"></div></div></dialog>');
  const d = u.el('rv-dlg') as HTMLDialogElement, body = u.el('rv-body'), line = u.el('rv-line'), btns = u.el('rv-btns');
  let busy = false, pushed = false, gone = false, asking = false, changed = false, inner: HTMLDialogElement | null = null;

  /* ---------- drawing ---------- */
  function groupHtml(g: ReviewGroup, n: number): string {
    const secs = sectionsOf(g.items), heads = pieces.length > 1 && (secs.length > 1 || secs[0].items.length > 1);
    const when = g.created ? sentWhen(g.created, Date.now()) : '';
    return '<section class="rv-g" aria-labelledby="rv-g' + n + '"><header class="rv-gh"><h3 id="rv-g' + n + '">' + (g.mine ? 'From you' : 'From ' + esc(g.from)) + (when ? '<span class="rv-when">, sent ' + esc(when) + '</span>' : '') + '</h3>' +
      (g.assistant ? '<span class="pr-mark">Sent through an AI assistant</span>' : '') +
      (g.summary ? '<p class="rv-sum">“' + esc(g.summary) + '”</p>' : '') +
      (g.otherPage ? '<p class="note">Sent with changes to ' + esc(g.otherPage) + '’s page.</p>' : '') + '</header>' +
      secs.map((s) => (heads ? '<h4 class="rv-sec">' + esc(s.title) + '</h4>' : '') + s.items.map(pieceHtml).join('')).join('') + '</section>';
  }
  function pieceHtml(i: ReviewItem): string {
    const id = idOf(i.id);
    return '<article class="rv-p" id="' + id + '" data-id="' + esc(i.id) + '" aria-labelledby="' + id + '-t"><div class="rv-in">' + insideHtml(i) + '</div>' +
      '<div class="rv-moved" id="' + id + '-m" hidden></div>' +
      /* a single change is answered at the foot of the dialog, unless it needs more than a yes */
      '<div class="rv-act"><div class="rv-pick"' + (lone && !needsOwnAnswer(i) ? ' data-foot-only' : '') + ' role="group" aria-labelledby="' + id + '-t">' +
        '<button type="button" class="rv-b rv-yes" data-rv="keep" aria-pressed="false">' + (adm ? 'Keep' : 'Agree') + '</button><button type="button" class="rv-b rv-no" data-rv="drop" aria-pressed="false">' + (adm ? 'Don’t keep' : 'Not right') + '</button></div>' +
        '<input class="rv-why" id="' + id + '-w" type="text" maxlength="300" autocomplete="off" list="rv-reasons" placeholder="' + (narrow ? 'Why?' : adm ? 'Why? (optional)' : 'Why? They are told') + '" aria-label="' + (adm ? 'Why not? (optional): ' : 'Why is it not right? ') + esc(pieceTitle(i)) + '" hidden>' +
        '<p class="rv-fate" id="' + id + '-f" hidden></p></div>' +
      '<p class="field-err rv-err" id="' + id + '-e" role="alert" hidden></p></article>';
  }
  /* what is suggested: everything of a piece but its buttons */
  function insideHtml(i: ReviewItem): string {
    const id = idOf(i.id), t = pieceTitle(i);
    const head = '<div class="rv-ph"><h5 class="rv-t" id="' + id + '-t">' + esc(t) + '</h5>' + (i.removal ? '<span class="pr-mark pr-death">Takes this away</span>' : '') + '</div>';
    if (isPageItem(i)) {
      const rows = rowsHtml(i), links = linksChanged(i);
      return head + (links ? '<p class="lk-sum">' + esc(links) + '.</p>' : '') + '<div class="rv-rows' + (rows.split('<dt>').length === 2 ? ' rv-one' : '') + (i.removal ? ' rv-off' : i.before === null && !!rows ? ' rv-add' : '') + '">' + (rows || (t === i.summary ? '' : '<p>' + esc(i.summary) + '</p>')) + '</div>' + (adm && i.hiddenLink && i.hiddenLink.length ? '<p class="sd-warn"><b>This is in the record already, and hidden.</b> ' + esc(i.hiddenLink.join(' ')) + ' Whoever sent this was not told. It cannot be kept as it is: show the link again (<a href="#admin-hidden">what is hidden</a>), or choose Don’t keep.</p>' : '') + whoHtml(i) + changeDetails(i, adm ? 'admin' : 'inbox') + sourcesHtml(i, true);
    }
    const s = suggestionOf(i, known.get(i.id));
    return head + '<p class="note rv-kind">' + esc(A.kindWord(i.kind)) + (s.personId ? ' · about ' + A.personLink(s) : '') + '</p><div class="rv-other">' + otherBody(i, s) + '</div>' +
      (o.admin && A.suggestionForm && known.has(i.id) ? '<p class="rv-more"><button type="button" class="linkish" data-rv="form">' + esc(A.suggestionFormWord ? A.suggestionFormWord(s) : 'Edit before keeping') + '</button></p>' : '');
  }
  /* someone new whose name is in the tree already: which it is has to be said before they are added */
  function whoHtml(i: ReviewItem): string {
    const same = namesakesOf(i), id = idOf(i.id);
    if (!adm || !same.length) return '';
    const opt = (val: string, words: string): string => '<label class="rv-o"><input type="radio" name="' + id + '-who" value="' + esc(val) + '" data-who><span>' + words + '</span></label>';
    return '<fieldset class="rv-who"><legend>Someone of that name is in the tree already. Is this the same person?</legend>' + same.map((c) => opt(c.personId, (standsAlone(i) ? 'The same person, so don’t add them again: ' : 'The same person: ') + '<a href="#p-' + esc(c.personId) + '">' + esc(c.name || c.personId) + '</a>' +
      (c.born || c.died ? ' <small>' + esc([c.born || '?', c.died || ''].join(' – ')) + '</small>' : '') + (c.parents && c.parents.length ? ' <small>child of ' + esc(c.parents.join(' and ')) + '</small>' : ''))).join('') + opt('new', 'No, someone new') + '</fieldset>';
  }
  /* once markup is on the page: links open beside the review, never in place of it */
  function settle(el: HTMLElement): void {
    el.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
  }
  function paint(p: Piece): void {
    const id = idOf(p.item.id), el = u.el(id), q = (s: string): HTMLElement => el.querySelector(s) as HTMLElement;
    el.classList.toggle('is-keep', !p.fate && p.choice === 'keep');
    el.classList.toggle('is-drop', !p.fate && p.choice === 'drop');
    el.classList.toggle('is-done', !!p.fate && p.fate !== 'moved');
    q('.rv-yes').setAttribute('aria-pressed', String(p.choice === 'keep'));
    q('.rv-no').setAttribute('aria-pressed', String(p.choice === 'drop'));
    q('.rv-pick').hidden = !!p.fate;
    const why = u.el(id + '-w', HTMLInputElement);
    why.hidden = !!p.fate || p.choice !== 'drop';
    if (why.value !== p.note) why.value = p.note;
    if (p.choice !== 'drop') why.removeAttribute('aria-invalid');
    const words = fateWords(p), f = u.el(id + '-f');
    f.hidden = !words; f.textContent = words; f.className = 'rv-fate' + (p.fate === 'kept' || p.fate === 'agreed' ? ' rv-good' : '');
    el.querySelectorAll<HTMLInputElement>('[data-who]').forEach((r) => { r.checked = r.value === (p.who || ''); r.disabled = !!p.fate; });
    if (p.who) q('.rv-who').classList.remove('rv-need');
    if (p.fate !== 'moved') u.el(id + '-m').hidden = true;
    q('.rv-act').hidden = p.fate === 'moved';
    const more = el.querySelector<HTMLElement>('.rv-more'); if (more && p.fate) more.hidden = true;
  }
  function fateWords(p: Piece): string {
    const now = !isPageItem(p.item) ? '' : standsAlone(p.item) ? ' They are in the tree now.' : ' It is on the page now.';
    return p.fate === 'kept' ? (adm ? 'Kept.' : 'Agreed.') + now
      : p.fate === 'agreed' ? (o.own ? 'Kept. It waits for the person whose page the picture is for.' : 'Agreed. Someone else checks it too.') : p.fate === 'dropped' ? (adm ? 'Not kept.' : 'Turned down. They are told why.')
      : p.fate === 'gone' ? 'This had been decided or taken back meanwhile.' : p.fate === 'left' ? 'Left as it is. It is still waiting.' : '';
  }
  let shown = '';
  function foot(): void {
    const f = footOf(pieces, adm), key = JSON.stringify(f.buttons);
    line.classList.remove('rv-bad');
    if (line.textContent !== f.line) line.textContent = f.line;
    if (key === shown) return;
    shown = key;
    const had = btns.contains(document.activeElement);
    btns.innerHTML = f.buttons.map((b, i) => '<button type="button" class="btn' + (i ? ' quiet' : '') + '" data-foot="' + b.act + '">' + esc(b.label) + '</button>').join('');
    if (had) { const b = btns.querySelector('button'); if (b) b.focus({ preventScroll: true }); }
  }
  /* what stops the saving, in the foot's own line: nothing moves */
  function bad(words: string): void { line.textContent = words; line.classList.add('rv-bad'); }
  function errAt(p: Piece, words: string): void { const e = u.el(idOf(p.item.id) + '-e'); e.textContent = words; e.hidden = !words; }

  body.insertAdjacentHTML('beforeend', '<datalist id="rv-reasons">' + (adm ? REASONS : DECLINE_REASONS).map((r) => '<option value="' + esc(r) + '"></option>').join('') + '</datalist>');
  settle(body);
  pieces.forEach((p) => { if (!isPageItem(p.item)) drawnOther(u.el(idOf(p.item.id)), suggestionOf(p.item, known.get(p.item.id))); });
  foot();

  /* ---------- opening and leaving ---------- */
  d.showModal();
  document.documentElement.classList.add('pd-lock');
  nav.set(nav.route(), { push: true, state: STEP }); pushed = true;
  u.el('rv-t').focus({ preventScroll: true });
  if (o.at && !lone) { const at = u.$(idOf(o.at)); if (at) { at.scrollIntoView({ block: 'start' }); at.classList.add('rv-at'); } }
  const stopNav = nav.onChange(() => { hide(true); });
  const dirty = (): boolean => pieces.some((p) => !p.fate && !!p.choice);
  /* Back on a phone closes what is on top: a small dialog first, then this one */
  function onPop(): void {
    if (!pushed || gone) return;
    const at: unknown = history.state;
    if (at && typeof at === 'object' && 'rvDlg' in at) return;
    pushed = false;
    if (busy || asking || inner || dirty() || changed) { nav.set(nav.route(), { push: true, state: STEP }); pushed = true; if (inner && !busy) inner.close(); else leave(); } else hide();
  }
  window.addEventListener('popstate', onPop);
  function fitKeyboard(): void {
    const vp = window.visualViewport;
    if (vp && narrow && window.innerHeight - vp.height > 80) { d.style.height = d.style.maxHeight = vp.height + 'px'; d.style.top = vp.offsetTop + 'px'; } else d.style.height = d.style.maxHeight = d.style.top = '';
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fitKeyboard);
  /* `away`: the page is going elsewhere, so there is no step to take back and no focus to return */
  function hide(away?: boolean): void {
    if (gone) return;
    gone = true; showing = false;
    stopNav();
    window.removeEventListener('popstate', onPop);
    if (window.visualViewport) window.visualViewport.removeEventListener('resize', fitKeyboard);
    if (inner) { inner.remove(); inner = null; }
    if (d.open) d.close();
    d.remove();
    document.documentElement.classList.remove('pd-lock');
    if (away) return;
    if (pushed) { nav.skipNext(600); history.back(); }
    const b = o.back().find((x) => !!x && x.isConnected && x.getClientRects().length > 0);
    if (b) b.focus({ preventScroll: true });
  }
  /* what was decided is on the page before the dialog goes; the page is read again once, whatever was saved here */
  function finish(): void {
    if (gone || busy) return;
    if (!changed) { hide(); return; }
    const n = (f: string[]): number => pieces.filter((p) => !!p.fate && f.indexOf(p.fate) >= 0).length;
    const words = savedWords(n(['kept', 'agreed']), n(['dropped']), adm) || 'Those had been decided or taken back meanwhile.';
    busy = true;
    const release = hold(d, null, ''), end = (): void => { busy = false; release(); hide(); };
    Promise.resolve(o.done({ words, kept: n(['kept', 'agreed']) })).then(end, end);
  }
  function leave(): void {
    if (busy || gone || asking) return;
    if (!dirty()) { finish(); return; }
    asking = true;
    const at = document.activeElement;
    u.ask({ title: 'Leave without saving?', body: '<p>What you have marked has not been saved. It all stays waiting.</p>', ok: 'Leave without saving', cancel: 'Go on reviewing' }).then((yes) => {
      asking = false;
      if (yes) { pieces.forEach((p) => { if (!p.fate) p.choice = null; }); finish(); } else if (at instanceof HTMLElement && at.isConnected) at.focus({ preventScroll: true });
    });
  }
  d.addEventListener('cancel', (e) => { if (e.target === d) { e.preventDefault(); leave(); } });
  d.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !inner) { e.preventDefault(); leave(); } });
  /* a second Escape closes a dialog whatever it is told */
  d.addEventListener('close', (e) => { if (e.target !== d || gone || busy) return; d.showModal(); leave(); });
  let out = false;
  d.addEventListener('pointerdown', (e) => { out = e.target === d; });
  d.addEventListener('click', (e) => { if (e.target === d && out) leave(); });

  /* ---------- a small dialog over it: the reason for several at once, or a suggestion's own form ---------- */
  function over(title: string, html: string, cls: string): HTMLDialogElement {
    d.insertAdjacentHTML('beforeend', '<dialog class="pd-dlg ' + cls + '" aria-labelledby="rv2-t"><div class="pd-head"><h2 id="rv2-t" tabindex="-1">' + esc(title) + '</h2><button type="button" class="btn quiet small pd-x" data-over="x">Close</button></div><div class="pd-body">' + html + '</div></dialog>');
    const n = d.lastElementChild as HTMLDialogElement, back = document.activeElement;
    inner = n;
    n.addEventListener('close', () => { if (inner === n) inner = null; n.remove(); if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true }); });
    n.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '[data-over="x"]'); if (b) n.close(); });
    n.showModal();
    u.el('rv2-t').focus({ preventScroll: true });
    return n;
  }
  function askWhy(label: string, n: number, go: (note: string) => void): void {
    const names = groups.filter((g) => !g.mine).map((g) => A.firstName({ name: g.from })).filter((x, i, l) => l.indexOf(x) === i);
    const told = names.length ? (names.length === 1 ? names[0] + ' is' : 'Those who sent them are') + ' told, in these words.' : '';
    const box = over(label + '?', '<p class="pr-about">' + (n === 1 ? '1 change' : n + ' changes') + ' will ' + (adm ? 'not be kept' : 'be turned down') + '. Nothing on the page changes.</p>' +
      '<div class="pr-why"><label for="rv-all">' + (adm ? 'Why? <span class="opt">(optional)</span>' : 'Why?') + '</label>' + (told ? '<p class="hint" id="rv-all-h">' + esc(told) + '</p>' : '') +
      '<div class="pv-chips pr-chips" role="group" aria-label="Reasons to choose from">' + (adm ? REASONS : DECLINE_REASONS).map((w) => '<button type="button" class="pv-chip" data-why="' + esc(w) + '">' + esc(w) + '</button>').join('') + '</div>' +
      '<textarea id="rv-all" rows="2" maxlength="300"' + (told ? ' aria-describedby="rv-all-h"' : '') + '></textarea><p class="field-err rv-room" id="rv-all-e" role="alert"></p></div>' +
      '<div class="cc-acts"><button type="button" class="btn" data-over="go">' + esc(label) + '</button><button type="button" class="btn quiet" data-over="x">Go back</button></div>', 'pr-dlg');
    const t = u.el('rv-all', HTMLTextAreaElement);
    box.addEventListener('click', (e) => {
      const b = u.hit<HTMLElement>(e, 'button'); if (!b) return;
      if (b.dataset.why) { t.value = b.dataset.why; u.el('rv-all-e').textContent = ''; return; }
      if (b.dataset.over !== 'go') return;
      const note = t.value.trim(), wrong = note || !adm ? reasonProblem(note) : '';
      if (wrong) { u.el('rv-all-e').textContent = wrong; t.setAttribute('aria-invalid', 'true'); t.focus(); return; }
      box.close(); go(note);
    });
  }
  function openForm(p: Piece): void {
    const s = known.get(p.item.id); if (!s || !A.suggestionForm) return;
    const box = over(p.item.summary, '<div class="rv-form"></div>', 'rv-dlg2'), at = box.querySelector('.rv-form') as HTMLElement;
    A.suggestionForm(at, s, (what) => {
      box.close();
      changed = true;
      if (what !== 'changed') { p.choice = null; p.fate = what === 'kept' ? 'kept' : what === 'dropped' ? 'dropped' : 'gone'; }
      paint(p); foot(); ifDone();
    });
  }

  /* ---------- choosing ---------- */
  function choose(p: Piece, to: 'keep' | 'drop'): void {
    errAt(p, '');
    if (to === 'keep' && p.choice !== 'keep' && namesakesOf(p.item).length && adm && (!p.who || standsAlone(p.item) && p.who !== 'new')) {
      const box = u.el(idOf(p.item.id)).querySelector('.rv-who');
      p.who = undefined; if (p.choice) p.choice = null;
      paint(p); foot();
      if (box) { box.classList.add('rv-need'); const r = box.querySelector('input'); if (r) r.focus({ preventScroll: true }); box.scrollIntoView({ block: 'nearest' }); }
      bad('First say whether this is the same person.');
      return;
    }
    p.choice = p.choice === to ? null : to;
    if (p.choice !== 'keep') p.who = undefined;
    if (p.choice !== 'drop') p.note = '';
    paint(p); foot();
    if (p.choice === 'drop' && window.matchMedia('(pointer: fine)').matches) u.el(idOf(p.item.id) + '-w').focus({ preventScroll: true });
  }
  body.addEventListener('click', (e) => {
    const b = u.hit<HTMLElement>(e, 'button'), card = b && b.closest<HTMLElement>('.rv-p'), p = card ? pieceOf(card.dataset.id) : undefined;
    if (!b || !p || busy) return;
    const act = b.dataset.rv;
    if (act === 'keep' || act === 'drop') choose(p, act);
    else if (act === 'form') openForm(p);
    else if (act === 'anyway') send([{ ...decisionOf({ ...p, choice: 'keep' }), acceptCurrent: true }], b, 'Saving…');
    else if (act === 'leave') { p.fate = 'left'; paint(p); foot(); ifDone(); focusHead(); }
  });
  body.addEventListener('change', (e) => {
    const r = e.target; if (!(r instanceof HTMLInputElement) || !r.hasAttribute('data-who')) return;
    const card = r.closest<HTMLElement>('.rv-p'), p = card ? pieceOf(card.dataset.id) : undefined; if (!p) return;
    p.who = r.value;
    /* the same person, on no page: there is nothing to link, so they are not added a second time */
    if (r.value !== 'new' && standsAlone(p.item)) { const c = namesakesOf(p.item).find((x) => x.personId === r.value); p.choice = 'drop'; p.note = ('Already in the tree: ' + ((c && c.name) || r.value)).slice(0, 300); } else { p.choice = 'keep'; p.note = ''; }
    paint(p); foot();
  });
  body.addEventListener('input', (e) => {
    const t = e.target; if (!(t instanceof HTMLInputElement) || !t.classList.contains('rv-why')) return;
    const card = t.closest<HTMLElement>('.rv-p'), p = card ? pieceOf(card.dataset.id) : undefined;
    if (p) { p.note = t.value; t.removeAttribute('aria-invalid'); if (line.classList.contains('rv-bad')) foot(); }
  });
  d.addEventListener('click', (e) => { if (u.hit<HTMLElement>(e, '[data-rv="x"]')) leave(); });
  btns.addEventListener('click', (e) => {
    const b = u.hit<HTMLElement>(e, 'button'); if (!b || busy) return;
    const act = b.dataset.foot as FootAction;
    if (act === 'close') { leave(); return; }
    /* a reason a member owes, or one that cannot be sent as it is */
    const short = pieces.find((p) => !p.fate && p.choice === 'drop' && (!adm || !!p.note.trim()) && !!reasonProblem(p.note));
    if (short) {
      const w = u.el(idOf(short.item.id) + '-w');
      w.setAttribute('aria-invalid', 'true'); w.focus({ preventScroll: true }); u.el(idOf(short.item.id)).scrollIntoView({ block: 'nearest' });
      bad(reasonProblem(short.note)); return;
    }
    if (act === 'drop-all' || act === 'save-drop') { askWhy(b.textContent || '', pieces.filter((p) => !p.fate && !p.choice).length, (note) => { send(decisionsOf(pieces, act, note), b, 'Saving…'); }); return; }
    send(decisionsOf(pieces, act), b, 'Saving…');
  });

  /* ---------- sending ---------- */
  const focusHead = (): void => { u.el('rv-t').focus({ preventScroll: true }); };
  function send(ds: Decision[], btn: HTMLElement, words: string): void {
    if (!ds.length || busy) return;
    busy = true;
    pieces.forEach((p) => { errAt(p, ''); });
    btn.style.minWidth = btn.offsetWidth + 'px';
    line.classList.remove('rv-bad');
    const release = hold(d, btn, words);
    const post = (some: Decision[]): Promise<DecisionResult[]> => (o.admin ? profileApi.decide(some) : profileApi.decideMine(some));
    /* the server takes a hundred at a time */
    const all = (from: number, got: DecisionResult[]): Promise<DecisionResult[]> => (from >= ds.length ? Promise.resolve(got) : post(ds.slice(from, from + 100)).then((r) => { outcomes(r); return all(from + 100, got.concat(r)); }));
    all(0, []).then(refresh).then(() => { unlock(); foot(); ifDone(); }, (e: StoreError) => {
      unlock(); foot();
      bad((e.message || 'That could not be saved.') + ' What you marked is still here.');
    });
    /* (the lock gives every control back: what is decided is shut again) */
    function unlock(): void { busy = false; release(); btn.style.minWidth = ''; pieces.forEach(paint); }
  }
  function outcomes(rs: readonly DecisionResult[]): void {
    for (const r of rs) {
      const p = pieceOf(r.id); if (!p) continue;
      const was = p.choice;
      p.choice = null;
      if (r.outcome === 'refused') {
        /* its answer is still to be given; what was marked stays marked, with what is wrong */
        p.choice = was;
        errAt(p, r.code === 'namesake_exists' ? 'Someone of that name is in the tree by now. Say whether this is the same person.' : r.code === 'too_many_parents' ? 'They have two birth parents on record already, so this cannot be added as a birth parent here. Choose Don’t keep; it can be sent again as an adoptive, step or foster tie.' : r.message || 'That could not be decided.');
        if (r.code === 'namesake_exists') { p.choice = null; p.who = undefined; }
      } else {
        changed = true;
        p.fate = r.outcome === 'applied' ? 'kept' : r.outcome === 'waiting' ? 'agreed' : r.outcome === 'declined' ? 'dropped' : r.outcome === 'already_decided' ? 'gone' : 'moved';
        if (p.fate === 'moved') moved(p, nowWords(r.now));
      }
      paint(p);
    }
  }
  /* the page says something else by now: what, and the choice */
  function moved(p: Piece, now: string): void {
    const m = u.el(idOf(p.item.id) + '-m');
    const story = !isPageItem(p.item) && p.item.kind === 'story';
    m.innerHTML = (story
      ? '<p>This story has been changed since this was suggested.</p><p>Applying it anyway replaces the whole story with the suggested text, so what was changed in the meantime is lost. Or leave it, and nothing changes.</p>'
      : '<p>This part of the page has changed since it was suggested.' + (now ? ' The page now says <b>' + esc(now) + '</b>.' : '') + '</p><p>Apply the suggestion anyway, in place of what is there now? Or leave it, and nothing changes.</p>') + '<div class="cc-acts"><button type="button" class="btn" data-rv="anyway">Apply anyway</button><button type="button" class="btn quiet" data-rv="leave">Leave it</button></div>';
    m.hidden = false;
  }
  /* what is still to be looked at is shown as the page is by now */
  function refresh(): Promise<void> {
    if (!pieces.some((p) => !p.fate)) return Promise.resolve();
    return o.load().then((gs) => namesOnCards(gs.flatMap((g) => g.items)).then(() => gs)).then((gs) => {
      const now = new Map(gs.flatMap((g) => g.items).map((i) => [i.id, i]));
      for (const p of pieces) {
        if (p.fate) continue;
        const i = now.get(p.item.id);
        if (!i) { p.fate = 'gone'; p.choice = null; paint(p); continue; }
        if (!isPageItem(i)) continue;
        const el = u.el(idOf(i.id)).querySelector('.rv-in') as HTMLElement, was = insideHtml(p.item), next = insideHtml(i);
        p.item = i;
        if (next !== was) { el.innerHTML = next; settle(el); paint(p); }
      }
    }, () => undefined);
  }
  /* nothing left to answer: what came of it is seen for a moment, then the page is there again */
  function ifDone(): void {
    if (pieces.some((p) => !p.fate || p.fate === 'moved')) {
      const m = pieces.find((p) => p.fate === 'moved'), e = m ? u.el(idOf(m.item.id)) : body.querySelector<HTMLElement>('.rv-err:not([hidden])');
      if (e) e.scrollIntoView({ block: 'nearest' });
      return;
    }
    focusHead();
    setTimeout(finish, 1100);
  }
}
