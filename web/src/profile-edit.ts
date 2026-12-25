/* "Edit my profile" (api mode, the member's own page): `/people/<slug>/edit`. Loaded on demand by views.ts, as
   tree3d.ts is, and drawn into the profile's main column (`#p-main`); the header and the family rail stay.

   The page is in sections, each edited in place, one at a time: its content is replaced by its form, in one
   column, with Save and Cancel; the other sections' buttons wait until it is closed. Focus goes to the section's
   heading when it opens and back to the button that opened it when it closes; "Saved" is said politely.

     Name and picture   display name, surname at birth, sex, the profile picture among the person's pictures
     Other names        married name, nickname, another spelling… (add one; take away one added on the site)
     In your own words  a short text (1,200 characters, plain), shown on the page above the research summary
     Born               the date (no "How sure" on one's own birthday) and the place (with its country and region)
     Homes, Life events, Work   lines added on the site are changed or taken away; the research's lines are
                        greyed, with "Tell us this is wrong" (Suggest a change, about this person)

   Every save is one change of `POST /api/people/{id}/profile/changes` (profile-api.ts). Applied at once (200), the
   section is drawn again from the page the answer carries, with "Saved". Waiting for an administrator (202: a
   member whose link is only self-confirmed), the page is read again and a quiet chip under the value says so,
   with "Take it back". `409 changed_since`: the section is drawn again with what is saved now, and says so. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { dateField, dateSureLock, dateValueCheck, dateWire } from './datefield.ts';
import { placeField, placeWire } from './placefield.ts';
import { sourceField, sourceWire } from './sourcefield.ts';
import { profileApi } from './profile-api.ts';
import { EVENT_KINDS, NAME_KINDS, NAME_KIND_WORDS, aboutChange, approvalWords, confirmer, sentWords, bornChange, changeWaits, countWords, eventWord, headerChange, isEventKind, isStoryLine, lineChanged, lineWas, opNoun, outcomeWords, pictureUrl, resultWords, sectionOf, sexWord, splitFields, statementOnly, targetOf, waitingWords } from './profile-core.ts';
import type { ChangeView, LifeItem, LifeItemIn, ProfileChange, ProfileEdit, ProfileOp, SectionKey, Sex, SourceRef } from './profile-core.ts';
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
  /** the profile's main column: the sections are drawn into it */
  main: HTMLElement;
  /** the line under the name that says what will happen to a change */
  lede: HTMLElement | null;
  /** the page being drawn (A.current) */
  seq: number;
}

const TITLES: Record<SectionKey, string> = { header: 'Name and picture', names: 'Other names', about: 'In your own words', born: 'Born', homes: 'Homes', events: 'Life events', work: 'Work' };
const ADD: Partial<Record<SectionKey, string>> = { names: 'Add a name', homes: 'Add a home', events: 'Add an event', work: 'Add work' };
const ORDER: SectionKey[] = ['header', 'names', 'about', 'born', 'homes', 'events', 'work'];
const LIFE_TYPE: Partial<Record<SectionKey, LifeItem['type']>> = { homes: 'home', events: 'event', work: 'work' };

/** What is open: a section's form; for a list, a line (by id), a new line ('new'), or a line being taken away. */
interface Open { key: SectionKey; item: string | null; remove: boolean; back: string }

/* the index (names, portraits) is read again once the reader leaves edit mode after a change */
let indexStale = false;
nav.onChange(() => { if (!indexStale || /^edit-/.test(nav.route())) return; indexStale = false; store.invalidate(); A.reloadIndex(); });

export function mountProfileEdit(o: EditOptions): void {
  const id = o.personId, main = o.main;
  let P: ProfileEdit | null = null, open: Open | null = null, snapshot = '';
  let places: PlaceControl | null = null, srcCtl: SourceControl | null = null;

  const alive = (): boolean => A.current(o.seq) && main.isConnected;
  const first = (): string => (P ? A.firstName({ name: P.header.name.value || P.person.name }) : '');
  /* the member's own page, or someone else's (where each change is a suggestion the person, a parent or an administrator agrees to) */
  const own = (): boolean => !!P && P.mine;
  /* on one's own page, and for a parent on their account-less child's, new information applies at once and a change to
     what is there waits (rule 1): the "administrator checks" lines are for those; elsewhere the top line says who agrees */
  const rule1 = (): boolean => !!P && (P.mine || P.can.outcome === 'at-once');
  const yourPage = (): string => (own() ? 'your page' : 'the page');
  const src = (): string => (own() ? sourceField('pe-src') : sourceField('pe-src', { empty: true, selfNote: 'Without a source, this needs to be confirmed by ' + (P ? confirmer(P.can) : 'an administrator') + '.' }));

  /* ---------- the frame ---------- */
  u.whileLoading(main, 'Opening the page for editing…', profileApi.get(id), { shape: 'cards', count: 4 }).then((p) => {
    if (!alive()) return;
    P = p;
    if (!p.can.edit) { refuseHere(); return; }
    frame();
  }, (e: StoreError) => {
    if (!alive()) return;
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    main.innerHTML = '<div class="pe-problem"><p>The page could not be opened for editing. ' + esc(e.message || '') + '</p><p><a class="btn quiet" href="#p-' + esc(id) + '">Back to your page</a></p></div>';
  });

  function refuseHere(): void {
    if (o.lede) o.lede.textContent = '';
    main.innerHTML = '<div class="pe-problem"><p>' + esc(P ? approvalWords(P.can, first()) : 'Only the person themselves or an administrator can change this page.') + '</p><p><a class="btn quiet" href="#p-' + esc(id) + '">Back to the page</a></p></div>';
  }

  function frame(): void {
    if (!P) return;
    if (o.lede) o.lede.textContent = own() ? outcomeWords(P.can) : approvalWords(P.can, first());
    main.innerHTML = '<p class="sr" id="pe-live" aria-live="polite"></p>' +
      ORDER.map((k) => '<section class="pe-sec" id="pe-s-' + k + '" aria-labelledby="pe-h-' + k + '"></section>').join('') +
      '<section class="pe-sec pe-srcs" id="pe-s-sources" aria-labelledby="pe-h-sources"></section>';
    ORDER.forEach(draw);
    drawSources();
    main.addEventListener('click', onClick);
    keyboardRoom();
  }

  /* the on-screen keyboard must not hide Save: the row of buttons sticks above it (and above the bar of sections) */
  function keyboardRoom(): void {
    const vv = window.visualViewport;
    if (!vv) return;
    const fit = (): void => {
      if (!main.isConnected) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); return; }
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      main.style.setProperty('--pe-kb', Math.round(kb) + 'px');
    };
    vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit();
  }

  /* ---------- drawing a section ---------- */
  function sec(k: SectionKey): HTMLElement { return u.el('pe-s-' + k); }
  function head(k: SectionKey): string {
    if (!P) return '';
    const fixedBtn = k === 'header' || k === 'about' || k === 'born';
    const locked = fixedBtn && fieldHidden(k);
    const btn = locked || (open && open.key === k) ? '' : fixedBtn ? '<button type="button" class="btn quiet small pe-edit" id="pe-e-' + k + '" data-edit="' + k + '"><span aria-hidden="true">Edit</span><span class="sr">Edit ' + esc(TITLES[k].toLowerCase()) + '</span></button>' : '';
    const title = k === 'about' ? (own() ? 'In your own words' : 'In ' + first() + '’s own words') : TITLES[k];
    return '<div class="pe-sec-h"><h2 class="h3" id="pe-h-' + k + '" tabindex="-1">' + esc(title) + '</h2>' + btn + '</div>' + (fixedBtn && !locked && rule1() && sectionWaits(k) ? checked() : '') + '<p class="pe-saved" id="pe-ok-' + k + '" hidden></p>';
  }
  const checked = (): string => '<p class="pe-checked">An administrator checks changes to this.</p>';
  /** a fixed section whose change (of a value it has now) waits for an administrator */
  function sectionWaits(k: SectionKey): boolean {
    if (!P) return false;
    const h = P.header, can = P.can;
    if (k === 'header') return changeWaits(h.name, !!h.name.value, can) || changeWaits(h.birthSurname, !!h.birthSurname.value, can) || changeWaits(h.sex, h.sex.value !== 'U', can);
    if (k === 'born') {
      const b = P.born.value || {}, parts = P.born.parts;
      if (parts) return (!!b.d && parts.d === 'admin') || (!!b.p && parts.p === 'admin');
      return changeWaits(P.born, !!(b.d || b.p), can);
    }
    if (k === 'about') return changeWaits(P.about, !!P.about.value, can);
    return false;
  }
  function fieldHidden(k: SectionKey): boolean {
    if (!P) return true;
    if (k === 'about') return !!P.about.hidden || !P.about.editable;
    if (k === 'born') return !!P.born.hidden || !P.born.editable;
    if (k === 'header') return !P.header.name.editable;
    return false;
  }
  function draw(k: SectionKey): void {
    if (!P) return;
    const box = sec(k);
    const isOpen = !!open && open.key === k;
    box.classList.toggle('pe-open', isOpen);
    box.innerHTML = head(k) + '<div class="pe-b" id="pe-b-' + k + '">' + (isOpen ? form(k) : view(k)) + '</div>' + (ADD[k] && !(isOpen && open && open.item === 'new') ? '<p class="pe-add-row"><button type="button" class="btn quiet pe-add" id="pe-a-' + k + '" data-add="' + k + '">+ ' + esc(ADD[k] || '') + '</button></p>' : '');
    if (isOpen) wireForm(k);
    lock();
  }
  /* while a form is open, every other button that opens one waits */
  function lock(): void {
    main.querySelectorAll<HTMLButtonElement>('[data-edit], [data-add], [data-line], [data-drop], [data-withdraw]').forEach((b) => { b.disabled = !!open && !b.closest('#pe-form'); });
  }

  function cites(list: readonly number[] | undefined): string {
    return (list || []).map((n) => '<a class="cite" href="#src-' + esc(n) + '" data-src="' + esc(n) + '" aria-label="Source ' + esc(n) + '">' + esc(n) + '</a>').join('');
  }
  function mark(list: readonly number[] | undefined): string { return P && list && statementOnly(list, P.sources) ? ' <span class="pe-fs" title="Known from what a member of the family said">Family statement</span>' : ''; }
  function chips(k: SectionKey, target: string | null): string {
    if (!P) return '';
    const life = P.life, now = Date.now();
    return P.pending.filter((c) => sectionOf(c.op, life) === k && (target === null ? !targetOf(c.op) || !onPage(targetOf(c.op)) : targetOf(c.op) === target)).map((c) => chip(c, life, now)).join('');
  }
  function onPage(t: string | null): boolean { return !!P && !!t && (P.life.some((l) => l.id === t) || P.header.names.some((n) => n.id === t)); }
  function chip(c: ChangeView, life: LifeItem[], now: number): string {
    return '<p class="pe-wait"><span>' + esc(waitingWords(c, life, now, c.agreed && P && confirmer(P.can) !== 'an administrator' ? confirmer(P.can) : '')) + '</span>' + (c.canWithdraw ? ' <button type="button" class="btn quiet small" data-withdraw="' + esc(c.id) + '">Take it back</button>' : '') + '</p>';
  }
  const none = (s: string): string => '<span class="pe-none">' + esc(s) + '</span>';
  const research = (): string => '<span class="pe-from">From the family research.</span> <a class="pe-wrong" href="#suggest-' + esc(id) + '">Tell us this is wrong</a>';

  function view(k: SectionKey): string {
    if (!P) return '';
    const h = P.header;
    if (k === 'header') {
      const pic = h.portrait ? '<img class="pe-thumb" src="' + esc(pictureUrl(h.portrait)) + '" alt="' + (own() ? 'Your' : 'The') + ' profile picture">' : none('None chosen');
      return '<dl class="pe-dl"><dt>Name on ' + yourPage() + '</dt><dd>' + esc(h.name.value) + cites(h.name.sources) + mark(h.name.sources) + '</dd>' +
        '<dt>Surname at birth</dt><dd>' + (h.birthSurname.value ? esc(h.birthSurname.value) : none('Not given')) + '</dd>' +
        '<dt>Sex</dt><dd>' + esc(sexWord(h.sex.value).replace(/^./, (c) => c.toUpperCase())) + cites(h.sex.sources) + mark(h.sex.sources) + '</dd>' +
        '<dt>Profile picture</dt><dd>' + pic + '</dd></dl>' + chips(k, null);
    }
    if (k === 'names') {
      const rows = h.names.map((n) => '<li class="pe-line' + (n.origin === 'record' || !n.editable ? ' pe-research' : '') + '"><div class="pe-line-t"><b>' + esc(n.full) + '</b><span>' + esc([NAME_KIND_WORDS[n.kind] || n.kind, n.fromYear ? 'from ' + n.fromYear : ''].filter(Boolean).join(', ')) + cites(n.sources) + mark(n.sources) + '</span>' +
        (n.origin === 'record' || !n.editable ? '<span class="pe-line-r">' + (n.editable ? '<span class="pe-from">From the family research.</span>' : research()) + '</span>' : '') + '</div>' +
        (n.editable ? '<div class="pe-line-b"><button type="button" class="btn quiet small" id="pe-ld-' + esc(n.id) + '" data-drop="' + esc(n.id) + '">Take away<span class="sr"> the name ' + esc(n.full) + '</span></button>' + (rule1() && changeWaits(n, true, P!.can) ? checked() : '') + '</div>' : '') + chips(k, n.id) + '</li>').join('');
      return (rows ? '<ul class="pe-lines">' + rows + '</ul>' : '<p class="pe-empty">No other names yet: a married name, a nickname, another spelling of ' + (own() ? 'your name' : 'the name') + '.</p>') + chips(k, null);
    }
    if (k === 'about') {
      if (P.about.hidden) return '<p class="pe-empty">An administrator has hidden this part of the page.</p>';
      const t = P.about.value;
      const empty = own() ? 'Nothing yet. A few lines in your own words: what you do, where you grew up, what you would like the family to know.' : 'Nothing yet.';
      return (t ? '<div class="pe-about">' + t.split(/\n{2,}/).map((x) => '<p>' + esc(x).replace(/\n/g, '<br>') + '</p>').join('') + '</div>' : '<p class="pe-empty">' + esc(empty) + '</p>') + (own() ? '' : '<p class="pe-checked">Only ' + esc(first()) + ' writes this part of the page.</p>') + chips(k, null);
    }
    if (k === 'born') {
      if (P.born.hidden) return '<p class="pe-empty">An administrator has hidden this part of the page.</p>';
      const b = P.born.value || {}, said = [b.d, b.p].filter(Boolean).join(', ');
      return '<p class="pe-val">' + (said ? esc(said) + cites(P.born.sources) + mark(P.born.sources) : none('Not given')) + '</p>' + chips(k, null);
    }
    const type = LIFE_TYPE[k] as LifeItem['type'];
    const lines = P.life.filter((l) => l.type === type);
    const empty: Record<string, string> = own() ? { home: 'No homes yet. Add the towns you have lived in, with the years.', event: 'No life events yet: school, service, a move abroad, an award…', work: 'No work yet: the jobs you have had, with the years.' } : { home: 'No homes on the page yet.', event: 'No life events on the page yet.', work: 'No work on the page yet.' };
    return (lines.length ? '<ul class="pe-lines">' + lines.map(lineHtml).join('') + '</ul>' : '<p class="pe-empty">' + esc(empty[type]) + '</p>') + chips(k, null);
  }
  function lineHtml(l: LifeItem): string {
    const k = LIFE_TYPE.homes === l.type ? 'homes' : l.type === 'work' ? 'work' : 'events';
    const years = l.type === 'home' ? [l.fromYear, l.toYear].filter((x) => x).join(' to ') : [l.date, l.end].filter(Boolean).join(' to ');
    const main1 = l.type === 'home' ? l.place : l.title || l.text;
    const sub = l.type === 'home' ? [years, l.text] : l.type === 'work' ? [l.organization, l.place, years] : [l.type === 'event' && l.kind ? eventWord(l.kind) : '', l.organization, l.place, years];
    const what = l.type === 'home' ? 'the home in ' + l.place : '“' + (main1 || '') + '”';
    const fromResearch = l.origin === 'research';
    return '<li class="pe-line' + (fromResearch ? ' pe-research' : '') + '"><div class="pe-line-t"><b>' + esc(main1 || '(no words)') + '</b><span>' + esc(sub.filter(Boolean).join(' · ')) + cites(l.sources) + mark(l.sources) + '</span>' +
      (l.type !== 'home' && l.text && l.text !== main1 ? '<span class="pe-line-s">' + esc(l.text) + '</span>' : '') +
      (l.pending ? '<span class="pe-line-p">Sent from My story: waiting for an administrator.</span>' : '') +
      (fromResearch ? '<span class="pe-line-r">' + (l.editable ? '<span class="pe-from">From the family research.</span>' : research()) + '</span>' : '') + '</div>' +
      (l.editable ? '<div class="pe-line-b"><button type="button" class="btn quiet small" id="pe-le-' + esc(l.id) + '" data-line="' + esc(l.id) + '">Edit<span class="sr"> ' + esc(what) + '</span></button><button type="button" class="btn quiet small" id="pe-ld-' + esc(l.id) + '" data-drop="' + esc(l.id) + '">Take away<span class="sr"> ' + esc(what) + '</span></button>' + (P && rule1() && changeWaits(l, true, P.can) ? checked() : '') + '</div>' : '') +
      chips(k as SectionKey, l.id) + '</li>';
  }

  function drawSources(): void {
    if (!P) return;
    const box = u.$('pe-s-sources');
    if (!box) return;
    const list = Object.keys(P.sources).map((n) => P!.sources[n]).sort((a, b) => a.n - b.n);
    box.hidden = !list.length;
    box.innerHTML = list.length ? '<h2 class="h3" id="pe-h-sources">Sources on this page (' + list.length + ')</h2><ol class="srclist">' + list.map((s) => {
      const url = u.safeUrl(s.url), stmt = s.kind === 'family-statement' || s.checked === 'statement';
      return '<li id="src-' + esc(s.n) + '"><span class="n">' + esc(s.n) + '</span><div><span class="t">' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(s.title) + '</a>' : esc(s.title)) + '</span>' + (stmt ? '<span class="badge statement">In their own words</span>' : '') + '</div></li>';
    }).join('') + '</ol>' : '';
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
      const what = k === 'names' ? (h.names.find((n) => n.id === open!.item) || { full: '' }).full : lineOf(open.item)?.place || lineOf(open.item)?.title || '';
      return formOpen('<p class="pe-q">Take away <b>' + esc(what) + '</b> from ' + yourPage() + '?</p>' +
        field({ id: 'pe-why', label: 'Why?', textarea: true, rows: 2, hint: 'A few words for the record, such as “It was a mistake” or “I never lived there”.', attrs: ' maxlength="300"' }) + actions('Take it away', true));
    }
    if (k === 'header') {
      const pics = h.pictures.filter((x) => x.canBePortrait);
      const choose = !own() ? '<p class="note">Only ' + esc(first()) + ' or an administrator chooses the profile picture.</p>' : pics.length
        ? '<fieldset class="group pe-pics"><legend>Profile picture</legend><p class="hint" id="pe-pic-hint">Choose one of your pictures. The square cut from it shows beside your name.</p><div class="pe-pic-row">' +
          pics.map((x, i) => '<label class="pe-pic"><input type="radio" name="pe-pic" value="' + esc(x.mediaId) + '"' + (x.chosen ? ' checked' : '') + ' aria-describedby="pe-pic-hint"><img src="' + esc(x.url || pictureUrl(x.photo)) + '" alt=""><span>' + esc(x.caption || 'Picture ' + (i + 1)) + '</span></label>').join('') + '</div></fieldset>'
        : '<p class="note">To choose a profile picture, first add a picture of yourself on <a href="#my-story-pictures">My story</a>.</p>';
      return formOpen(field({ id: 'pe-name', label: 'Name on ' + yourPage(), value: h.name.value, required: true, hint: own() ? 'As the family knows you, for example “Kit Alder”.' : 'As the family knows them, for example “Kit Alder”.', attrs: ' maxlength="200" autocomplete="name"' }) +
        field({ id: 'pe-bs', label: 'Surname at birth', optional: true, value: h.birthSurname.value || '', hint: 'If it was different, for example before marriage.', attrs: ' maxlength="200" autocomplete="off"' }) +
        '<fieldset class="group pe-sex"><legend>Sex</legend><div class="pe-radios">' + ([['F', 'Female'], ['M', 'Male'], ['U', 'Not recorded']] as const).map((x) => '<label class="pe-radio"><input type="radio" name="pe-sex" value="' + x[0] + '"' + (h.sex.value === x[0] ? ' checked' : '') + '> ' + x[1] + '</label>').join('') + '</div></fieldset>' +
        choose + src() + actions('Save'));
    }
    if (k === 'names') {
      return formOpen(field({ id: 'pe-nk', label: 'What kind of name', options: NAME_KINDS.map((x) => [x, NAME_KIND_WORDS[x]] as const), value: 'married' }) +
        field({ id: 'pe-nf', label: 'The name in full', required: true, hint: 'For example “Kit Rowan”.', attrs: ' maxlength="200" autocomplete="off"' }) +
        yearBox('pe-ny', 'From the year', null) + src() + actions('Add the name'));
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
    places = u.$('pe-place-box') ? placeWire('pe-place') : u.$('pe-bp-box') ? placeWire('pe-bp') : null;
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
    u.el('pe-cancel').addEventListener('click', () => { close(k); });
    f.addEventListener('submit', (e) => { e.preventDefault(); save(k, f); });
    f.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !(e.target instanceof HTMLSelectElement)) { e.preventDefault(); close(k); } });
    snapshot = formState(f);
  }
  function formState(f: HTMLFormElement): string {
    return JSON.stringify(Array.from(f.querySelectorAll<HTMLInputElement>('input, select, textarea')).map((x) => (x.type === 'radio' || x.type === 'checkbox' ? x.checked : x.value)));
  }
  /** a form with something typed into it that is not saved */
  function dirty(): boolean { const f = u.$('pe-form', HTMLFormElement); return !!f && formState(f) !== snapshot; }

  /* ---------- opening and closing ---------- */
  function onClick(e: Event): void {
    const b = u.hit<HTMLButtonElement>(e, 'button');
    if (!b || b.disabled || open) { if (b && b.dataset.withdraw && !b.disabled) withdraw(b); return; }
    if (b.dataset.edit) begin({ key: b.dataset.edit as SectionKey, item: null, remove: false, back: b.id });
    else if (b.dataset.add) begin({ key: b.dataset.add as SectionKey, item: 'new', remove: false, back: b.id });
    else if (b.dataset.line) { const l = lineOf(b.dataset.line); if (l) begin({ key: sectionKeyOf(l), item: l.id, remove: false, back: b.id }); }
    else if (b.dataset.drop) { const l = lineOf(b.dataset.drop); begin({ key: l ? sectionKeyOf(l) : 'names', item: b.dataset.drop, remove: true, back: 'pe-a-' + (l ? sectionKeyOf(l) : 'names') }); }
    else if (b.dataset.withdraw) withdraw(b);
  }
  function sectionKeyOf(l: LifeItem): SectionKey { return l.type === 'home' ? 'homes' : l.type === 'work' ? 'work' : 'events'; }
  function begin(to: Open): void {
    open = to;
    draw(to.key);
    const h = u.$('pe-h-' + to.key);
    if (h) { h.focus({ preventScroll: true }); sec(to.key).scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); }
  }
  function close(k: SectionKey, said?: string): void {
    const back = open ? open.back : '';
    open = null; places = null; srcCtl = null;
    draw(k);
    lock();
    const b = (back && u.$(back)) || u.$('pe-e-' + k) || u.$('pe-a-' + k) || u.$('pe-h-' + k);
    if (b) b.focus({ preventScroll: false });
    if (said) saidHere(k, said);
  }
  function saidHere(k: SectionKey, words: string): void {
    const ok = u.$('pe-ok-' + k), live = u.$('pe-live');
    if (ok) { ok.textContent = words; ok.hidden = false; ok.classList.toggle('pe-sent', /administrator/.test(words)); setTimeout(() => { ok.hidden = true; }, 8000); }
    if (live) { live.textContent = ''; setTimeout(() => { live.textContent = words; }, 60); }
  }
  /** Leaving edit mode with a form open and changed: asked first. */
  function leave(to: string): void {
    if (!dirty()) { nav.go(to); return; }
    u.ask({ title: 'Leave without saving?', body: '<p>What you typed under “' + esc(open ? TITLES[open.key] : '') + '” has not been saved.</p>', ok: 'Leave without saving', cancel: 'Stay' }).then((yes) => { if (yes) nav.go(to); });
  }
  const done = u.$('pe-done');
  if (done) done.addEventListener('click', (e) => { e.preventDefault(); leave('p-' + id); });

  /* ---------- saving ---------- */
  function save(k: SectionKey, f: HTMLFormElement): void {
    if (!P || !open) return;
    const errs: FormError[] = [];
    const sources = (): SourceRef[] => (srcCtl ? srcCtl.check(errs) : []);
    const ops: ProfileOp[] = [];
    let srcs: SourceRef[] = [], later: (() => ProfileOp | null) | null = null;
    if (open.remove) {
      const why = val('pe-why');
      if (why.length < 3 || why.length > 300) errs.push({ id: 'pe-why', msg: 'Say in a few words why (3 to 300 characters).' });
      else if (/[<>]/.test(why)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
      if (k === 'names') ops.push({ op: 'name-remove', id: open.item || '', reason: why });
      else ops.push({ op: 'life-remove', id: open.item || '', reason: why });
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
    if (!ops.length) { close(k, 'Nothing had changed.'); return; }
    const btn = u.el('pe-save', HTMLButtonElement);
    u.busy(btn, true, 'Saving…');
    run(ops, srcs, k, f, btn, later);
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
  function run(ops: ProfileOp[], sources: SourceRef[], k: SectionKey, f: HTMLFormElement, btn: HTMLButtonElement, later: (() => ProfileOp | null) | null): void {
    const saved: string[] = [], sent: string[] = [];
    const send = (op: ProfileOp): Promise<void> => {
      const change: ProfileChange = { op, sources: op.op === 'portrait' || op.op === 'name-remove' || op.op === 'life-remove' || (op.op === 'fields' && 'about' in op.fields) ? [] : sources };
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
    const removal = ops.length === 1 && (ops[0].op === 'name-remove' || ops[0].op === 'life-remove');
    const said = (): string => (!own() && sent.length && !saved.length ? (P ? sentWords(P.can, sent.length) : 'Sent.') : sent.length && !saved.length && sent.length === 1 ? 'Sent. An administrator will check it.' : removal && saved.length ? 'Taken away.' : own() ? resultWords(saved, sent) : resultWords(saved, sent).replace(/\byour\b/g, 'the').replace(/\bYour\b/g, 'The'));
    const settle = (): Promise<void> => (sent.length ? profileApi.get(id).then((p) => { P = p; }, () => undefined) : Promise.resolve());
    step(0).then(settle).then(() => {
      if (!alive()) return;
      afterChange();
      close(k, said());
    }, (e: StoreError) => {
      if (!alive()) return;
      u.busy(btn, false);
      if (saved.length || sent.length) {
        /* part of the save went through: the section shows it, and the form stays open for the rest */
        settle().then(() => { if (!alive()) return; afterChange(); refused(e, k, f, said()); });
        return;
      }
      refused(e, k, f);
    });
  }
  /* the parts of the page outside the sections that show what was saved: the name and portrait in the header, the sources */
  function afterChange(): void {
    if (!P) return;
    const h1 = u.$('p-name');
    if (h1) h1.textContent = P.header.name.value;
    const av = document.querySelector<HTMLElement>('.p-head .avatar');
    const url = P.header.portrait ? pictureUrl(P.header.portrait) : '';
    if (av && url) av.innerHTML = '<img src="' + esc(url) + '" alt="">';
    u.title(P.header.name.value);
    ORDER.forEach((x) => { if (!open || x !== open.key) draw(x); });
    drawSources();
  }
  function refused(e: StoreError, k: SectionKey, f: HTMLFormElement, before?: string): void {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (e.code === 'changed_since') {
      profileApi.get(id).then((p) => {
        if (!alive()) return;
        P = p; afterChange(); close(k);
        const b = u.$('pe-b-' + k);
        if (b) b.insertAdjacentHTML('afterbegin', '<p class="pe-moved" role="alert">This part of your page was changed somewhere else while you had it open, so your change was not saved. It now shows what is saved. Make your change again if it is still needed.</p>');
      }, () => { u.showErrors(f, [{ id: '', msg: e.message }]); });
      return;
    }
    let at = '';
    if (e.code === 'street_address') at = places ? places.focusId() : '';
    else if (e.code === 'source_required' || e.code === 'invalid_source') { if (srcCtl) { srcCtl.open(); at = srcCtl.focusId(); } }
    else if (e.code === 'reason_required') at = u.$('pe-why') ? 'pe-why' : '';
    const msg = (before ? before + ' But: ' : '') + (e.code === 'street_address' ? TOWN_ONLY : e.message || 'That could not be saved. Try again.');
    u.showErrors(f, [{ id: at, msg }]);
    if (e.code === 'not_found') profileApi.get(id).then((p) => { if (alive()) { P = p; afterChange(); } }, () => undefined);
  }

  function withdraw(b: HTMLButtonElement): void {
    const cid = b.dataset.withdraw || '';
    const c = P ? P.pending.find((x) => x.id === cid) : null;
    const k: SectionKey = c && P ? sectionOf(c.op, P.life) : 'header';
    u.busy(b, true, 'Taking it back…');
    profileApi.withdraw(cid).then(() => profileApi.get(id)).then((p) => {
      if (!alive()) return;
      P = p; afterChange(); draw(k);
      const h = u.$('pe-h-' + k); if (h) h.focus();
      const live = u.$('pe-live'); if (live) live.textContent = 'Taken back. Nothing was changed.';
    }, (e: StoreError) => {
      u.busy(b, false);
      b.insertAdjacentHTML('afterend', '<span class="field-err">' + esc(e.code === 'already_decided' ? 'An administrator has decided it already.' : e.message) + '</span>');
    });
  }
}
