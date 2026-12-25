/* Pictures: the Photos page, a person's pictures on their profile, the viewer every picture opens in,
   and tagging by selection.

   - `#photos` (and `#photos-of-<person id>`): a calm grid in justified rows, with the filters a reader
     needs. `#photo-<media id>` is one picture's own address: it opens the viewer over the Photos page, so a
     picture can be linked inside the family. The old `#gallery` leads here.
   - The viewer replaces the lightbox (`v.lightbox`, `v.closeLightbox` keep their signatures): a full-screen
     dialog with the picture, what is known about it, the people in it as links, and "who is who" from the
     regions people have marked. Left and right move through the set it was opened with; pinch, double-tap,
     the wheel and two buttons zoom.
   - Tagging (the online site only): a member taps a face or drags a box, says who it is and saves. An
     administrator's tag shows at once; a member's waits for an administrator, and until then the member can
     withdraw it. Nothing here, or anywhere else, detects or matches a face: a tag is always a person choosing
     a person. A tag has no kind: on a headstone, a document, a newspaper page or an object (the picture's own
     kind) the marks are names, on every other picture faces.
   - The marks of every picture (`GET /api/media/tags`) and the tags that wait are read once each time the
     viewer is opened, not picture by picture.

   A region is stored as fractions of the picture (photos-api.ts), and the outlines are positioned in per
   cent inside a box that has exactly the picture's size, so they stay on the same face at any width and
   at any zoom. */
import './ui.ts';
import './start.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { enc, store } from './store.ts';
import { photosApi, tagsIn } from './photos-api.ts';
import type { PendingTag, PhotoTag, PhotoView, Region, TagAnswer, TagBody } from './photos-api.ts';
import { placeCard, placeTabs, readingRows, toPicture, toScreen, whereWords } from './photo-geometry.ts';
import type { TabPlace } from './photo-geometry.ts';
import type { Media, PersonLine, StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** the Photos page; `of`: only the pictures of this person */
    photos(of?: string | null): void;
    /** Draws a person's pictures into `box` (their profile picture first, then by year), each opening the
        viewer. Leaves `box` empty when there are none. Both modes. */
    personPictures(personId: string, box: HTMLElement): void;
    /** Opens the viewer on `list[i]`; left and right move through `list`. */
    lightbox(list: Media[], i: number): void;
    /** Shuts the viewer without touching the address (the router calls it before every page). */
    closeLightbox(): void;
  }
}

const esc = u.esc;
function known<T>(x: T | null | undefined): x is T { return x != null; }
function clamp(x: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, x)); }
function yearNum(m: Media): number { const y = /\b(1[0-9]\d\d|20\d\d)\b/.exec(String(m.year == null ? '' : m.year)); return y ? +y[1] : 0; }
function namesOf(m: Media): string[] { return (m.people || []).map((id) => st.P[id]).filter(known).map((p) => p.name); }
function listed(names: string[]): string { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]; }
/* the words that stand for a picture where it cannot be seen: its caption, else who is in it */
function altOf(m: Media): string { const n = namesOf(m); return m.caption || (n.length ? 'A picture of ' + listed(n) : 'A picture without a caption'); }
function ratio(m: Media): number { return m.w && m.h ? m.w / m.h : 1; }
/* headstones, documents, newspaper pages, objects: what is marked on them is a name, not a face */
function isPaper(m: Media): boolean { const k = m.kind || ''; return k === 'headstone' || k === 'document' || k === 'newspaper' || k === 'object'; }
type Bucket = 'portrait' | 'group' | 'paper' | 'other';
function bucket(m: Media): Bucket {
  if (isPaper(m)) return 'paper';
  if (m.kind === 'group' || (m.kind === 'portrait' && (m.people || []).length > 1)) return 'group';
  return m.kind === 'portrait' ? 'portrait' : 'other';
}

/* ================= the grid ================= */
/* Justified rows without measuring: a tile grows and is sized in proportion to its picture's shape, so
   every tile of a row comes out the same height. Very wide and very tall pictures are cropped to a
   moderate shape in the grid (the viewer shows them whole). */
function tile(m: Media): string {
  const ar = clamp(ratio(m), 0.66, 2.2);
  return '<button type="button" class="ph-tile" data-media="' + esc(m.id) + '" style="--ar:' + ar.toFixed(3) + '"><img src="' + esc(u.img(m)) + '"' + (m.w && m.h ? ' width="' + esc(m.w) + '" height="' + esc(m.h) + '"' : '') + ' alt="' + esc(altOf(m)) + '" loading="lazy" decoding="async"></button>';
}
/* a click on a tile opens the viewer on that picture, within the pictures the grid shows */
function wireGrid(grid: HTMLElement, list: () => Media[]): void {
  grid.addEventListener('click', (e) => {
    const b = u.hit(e, '[data-media]');
    if (!b) return;
    const l = list(), i = l.findIndex((m) => m.id === b.dataset.media);
    if (i >= 0) openViewer(l, i);
  });
}

/* ================= the Photos page ================= */
const PAGE = 60;
const KINDS: [string, string][] = [['', 'Everything'], ['portrait', 'Portraits'], ['group', 'Groups and families'], ['paper', 'Headstones and documents']];
/* kept while the record is open, so the page comes back as it was left */
const F: { kind: string; anc: boolean; shown: number } = { kind: '', anc: false, shown: PAGE };
function whoseAncestors(): string { return A.startIsMe() ? 'My ancestors' : A.firstName(A.start() || {}) + '’s ancestors'; }

function photosPage(of?: string | null): void {
  const who = of && st.P[of] ? st.P[of] : null, start = A.start();
  if (who) F.anc = false;
  let shownList: Media[] = [];
  u.show('<div class="wrap photos"><div class="page-h"><h1>Photos</h1><p>The family’s pictures: portraits, groups, headstones and documents. Open a picture to see who is in it.</p></div>' +
    '<div class="ph-filters"><div class="seg ph-seg" role="group" aria-label="Kind of picture">' + KINDS.map((k) => '<button type="button" data-kind="' + k[0] + '" aria-pressed="' + (k[0] === F.kind) + '">' + k[1] + '</button>').join('') + '</div>' +
    '<div class="ph-who">' + (start ? '<div class="seg ph-seg" role="group" aria-label="Whose pictures"><button type="button" data-anc="0">Everyone</button><button type="button" data-anc="1">' + esc(whoseAncestors()) + '</button></div>' : '') +
    '<div class="field ph-pick" id="ph-pick"></div></div>' +
    '<div class="ph-start" id="ph-start" hidden>' + A.startSwitcher() + '</div></div>' +
    '<p class="note ph-n" id="ph-n" role="status"></p><div class="ph-grid" id="ph-grid"></div><p class="ph-more" id="ph-more"></p></div>');
  const grid = u.el('ph-grid'), note = u.el('ph-n');
  function draw(): void {
    const anc = F.anc && !who ? new Set(A.ancestors().map((a) => a.id)) : null;
    const list = st.media.filter((m) => {
      if (who) return (m.people || []).indexOf(who.id) >= 0 || m.avatarFor === who.id;
      if (m.hidden) return false;
      if (anc && !(m.people || []).some((id) => anc.has(id))) return false;
      return true;
    }).filter((m) => !F.kind || bucket(m) === F.kind);
    shownList = list;
    const part = list.slice(0, F.shown), n = list.length;
    const what = (n === 1 ? '1 picture' : n + ' pictures') + (who ? ' of ' + who.name : anc ? ' of ' + (A.startIsMe() ? 'your ancestors' : A.firstName(start || {}) + '’s ancestors') : F.kind ? '' : ' in the whole record');
    note.textContent = n ? what : '';
    grid.innerHTML = part.length ? part.map(tile).join('')
      : '<p class="note ph-none">' + (st.media.length ? 'No pictures match this yet.' + (F.kind || anc || who ? ' <button type="button" class="btn quiet" id="ph-all">Show every picture</button>' : '') : 'No pictures have been added to the record yet.') + '</p>';
    u.el('ph-more').innerHTML = n > F.shown ? '<button type="button" class="btn quiet" id="ph-more-btn">Show more pictures (' + (n - F.shown) + ' left)</button>' : '';
    const more = u.$('ph-more-btn'); if (more) more.addEventListener('click', () => { F.shown += PAGE; draw(); const next = grid.querySelectorAll<HTMLElement>('[data-media]')[F.shown - PAGE]; if (next) next.focus(); });
    const all = u.$('ph-all'); if (all) all.addEventListener('click', () => { F.kind = ''; F.anc = false; F.shown = PAGE; if (who) nav.go('photos'); else photosPage(); });
    u.main.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.kind || '') === F.kind)); });
    u.main.querySelectorAll<HTMLElement>('[data-anc]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.anc === '1') === (!!anc))); });
    u.el('ph-start').hidden = !anc;
  }
  u.picker(u.el('ph-pick'), {
    id: 'ph-of', label: 'Pictures of one person', placeholder: 'Type a name', value: who,
    onChange: (p) => { F.shown = PAGE; nav.go(p ? 'photos-of-' + enc(p.id) : 'photos'); },
  });
  u.main.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.addEventListener('click', () => { F.kind = b.dataset.kind || ''; F.shown = PAGE; draw(); }); });
  u.main.querySelectorAll<HTMLElement>('[data-anc]').forEach((b) => {
    b.addEventListener('click', () => { F.anc = b.dataset.anc === '1'; F.shown = PAGE; if (who) nav.go('photos'); else draw(); });
  });
  wireGrid(grid, () => shownList);
  A.bindStartSwitcher(u.main);
  draw();
  u.title(who ? 'Photos of ' + who.name : 'Photos');
}
v.photos = photosPage;

/* ================= a person's pictures, on their profile ================= */
const PROFILE_MAX = 12;
/* their profile picture first, then by year (undated ones last, in the record's order) */
function picturesOf(personId: string): Media[] {
  const list = st.media.filter((m) => (m.people || []).indexOf(personId) >= 0 || m.avatarFor === personId);
  const at = new Map(list.map((m, i) => [m.id, i]));
  return list.sort((a, b) => Number(b.avatarFor === personId) - Number(a.avatarFor === personId) || (yearNum(a) || 9999) - (yearNum(b) || 9999) || (at.get(a.id) || 0) - (at.get(b.id) || 0));
}
v.personPictures = (personId, box) => {
  const list = picturesOf(personId), who = st.P[personId];
  if (!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<section class="pp"><h2 class="h3">Pictures</h2><div class="ph-grid pp-grid">' + list.slice(0, PROFILE_MAX).map(tile).join('') + '</div>' +
    (list.length > PROFILE_MAX ? '<p class="pp-more"><a class="btn quiet" href="#photos-of-' + esc(enc(personId)) + '">All ' + list.length + ' pictures' + (who ? ' of ' + esc(who.name) : '') + '</a></p>' : '') + '</section>';
  const grid = box.querySelector<HTMLElement>('.pp-grid');
  if (grid) wireGrid(grid, () => list);
};

/* ================= the viewer ================= */
const DLG = document.createElement('dialog');
DLG.id = 'pv'; DLG.className = 'pv'; DLG.setAttribute('aria-label', 'Picture viewer');
DLG.innerHTML = '<div class="pv-bar"><button type="button" class="pv-b pv-step" data-step="-1" aria-label="Previous picture">‹</button><span class="pv-count" id="pv-count"></span><button type="button" class="pv-b pv-step" data-step="1" aria-label="Next picture">›</button>' +
  '<span class="pv-zoom"><button type="button" class="pv-b" id="pv-zout" aria-label="Zoom out">−</button><button type="button" class="pv-b" id="pv-zin" aria-label="Zoom in">+</button></span>' +
  '<button type="button" class="pv-b pv-names" id="pv-names" aria-pressed="false" hidden>Show names</button>' +
  '<button type="button" class="pv-b pv-x" id="pv-close">Close</button></div>' +
  '<div class="pv-stage" id="pv-stage"><div class="pv-canvas" id="pv-canvas"><img id="pv-img" alt="" draggable="false"><div class="pv-tags" id="pv-tags"></div></div>' +
  '<div class="pv-card" id="pv-card" role="group" hidden></div>' +
  '<button type="button" class="pv-b pv-nav pv-prev" data-step="-1" aria-label="Previous picture">‹</button><button type="button" class="pv-b pv-nav pv-next" data-step="1" aria-label="Next picture">›</button></div>' +
  '<div class="pv-side" id="pv-side"><div class="pv-info" id="pv-info"></div><div class="pv-sheet" id="pv-sheet" hidden></div></div>' +
  '<p class="sr" id="pv-live" role="status"></p>';
document.body.appendChild(DLG);
const STAGE = u.el('pv-stage'), CANVAS = u.el('pv-canvas'), IMG = u.el('pv-img', HTMLImageElement), TAGS = u.el('pv-tags'), INFO = u.el('pv-info'), SHEET = u.el('pv-sheet'), CARD = u.el('pv-card'), NAMES = u.el('pv-names', HTMLButtonElement);

/** A tag being made or moved. */
interface Draft {
  /** where the box is; null until the member has tapped or dragged */
  box: Region | null;
  person: PersonLine | null;
  /** moving or resizing this person's box: the person is fixed */
  moving: string | null;
  /** "This is someone else": the box of this person is said to be another person's */
  replacing: string | null;
  /** what the box and the person were before each change, newest last */
  undo: { box: Region | null; person: PersonLine | null }[];
}
/** What was last saved, so it can be undone. */
interface Done {
  mediaId: string;
  personId: string;
  /** the tag as it was before (null: the person was not on the picture) */
  before: PhotoTag | null;
  /** the member's request, when it waits for an administrator */
  suggestionId: string | null;
  removed: boolean;
}
const V: {
  list: Media[]; i: number; open: boolean; back: Element | null;
  /** the address was pushed when the viewer opened (Back closes it) or the page was opened at a picture's own address */
  pushed: boolean; routed: boolean;
  /** the address of the page the viewer was opened over, while `pushed` (where the browser's Back returns to) */
  under: string;
  z: number; tx: number; ty: number; fw: number; fh: number; left: number; top: number;
  /** "Show names" stays on from picture to picture */
  show: boolean;
  /** the box that is chosen (its card is open), and the box lit while the pointer or the focus is on it or on its
      line in the list: a mark's key (`markKey`) */
  hot: string | null; lit: string | null;
  /** the online site: the marks of every picture and the tags that wait, by picture (null until they are read) */
  marked: Record<string, PhotoTag[]> | null; waiting: Record<string, PendingTag[]> | null;
  /** the people of a picture as the answer to a change gave them */
  changed: Map<string, PhotoTag[]>;
  /** goes up each time the viewer opens: what was asked for an earlier opening is dropped */
  read: number;
  draft: Draft | null; done: Done | null; msg: string; err: string;
} = { list: [], i: 0, open: false, back: null, pushed: false, routed: false, under: '', z: 1, tx: 0, ty: 0, fw: 0, fh: 0, left: 0, top: 0, show: false, hot: null, lit: null, marked: null, waiting: null, changed: new Map(), read: 0, draft: null, done: null, msg: '', err: '' };
try { V.show = localStorage.getItem('fh-who') === '1'; } catch (e) { }

function cur(): Media { return V.list[V.i]; }
/* an ordinary picture of the record (it has an address and can be tagged), not one that only a page holds */
function inRecord(m: Media): boolean { return st.M[m.id] !== undefined; }
function say(text: string): void { u.el('pv-live').textContent = text; }

/* ---------- the people of the picture ---------- */
function tagsOf(m: Media): PhotoTag[] {
  const own = V.changed.get(m.id);
  /* the static build's listing carries its own tags; online the marks of all pictures are read at once */
  return (own || tagsIn(st.M[m.id] || m, st.api && V.marked ? V.marked[m.id] || [] : undefined)).filter((t) => st.P[t.person]);
}
function pendingOf(m: Media): PendingTag[] { return (V.waiting && V.waiting[m.id]) || []; }
/** Someone marked or named on a picture: a person's tag, or a tag with a box that waits for an administrator. */
interface Mark {
  /** the person's id for a tag; "w:" and the request's id for a box that waits */
  key: string;
  person: string;
  region: Region | null;
  label: string | null;
  order: number | null;
  /** the request, for a box that waits */
  wait: PendingTag | null;
  /** a request that waits to take this tag off the picture */
  off: PendingTag | null;
}
function marksOf(m: Media): Mark[] {
  const waiting = pendingOf(m);
  const out: Mark[] = tagsOf(m).map((t) => ({ key: t.person, person: t.person, region: t.region, label: t.label, order: t.order, wait: null, off: waiting.find((w) => w.op === 'remove' && w.person === t.person) || null }));
  waiting.forEach((w) => { if (w.op !== 'remove' && w.region && w.person && st.P[w.person]) out.push({ key: 'w:' + w.id, person: w.person, region: w.region, label: w.label, order: w.order, wait: w, off: null }); });
  return out;
}
/** The marks of a picture in reading order, with the words for where each one is, and the people named
    without a box. */
interface Layout {
  rows: Mark[][];
  rest: Mark[];
  where: Map<string, string>;
  all: Mark[];
}
function layout(m: Media): Layout {
  const all = marksOf(m), paper = isPaper(m), rows = readingRows(all, paper), where = new Map<string, string>();
  /* where each one is, when there is more than one to tell apart */
  if (rows.reduce((n, r) => n + r.length, 0) > 1) rows.forEach((row, r) => { row.forEach((k, i) => { where.set(k.key, whereWords(i, r, rows.length, paper)); }); });
  /* someone named without a box, unless a box for them already waits (it is in the list above, dashed) */
  const rest = all.filter((k) => !k.region && !k.wait && !all.some((x) => x.wait && x.person === k.person)).sort((a, b) => (a.order == null ? 1e6 : a.order) - (b.order == null ? 1e6 : b.order));
  return { rows, rest, where, all };
}
function rowName(i: number, n: number): string {
  if (n < 2) return 'Left to right';
  const which = i === 0 ? 'Back row' : i === n - 1 ? 'Front row' : n === 3 ? 'Middle row' : 'Row ' + (i + 1);
  return which + ', left to right';
}
function rightsWords(r: string): string { return /^[a-z0-9]+(-[a-z0-9]+)+$/.test(r) ? r.charAt(0).toUpperCase() + r.slice(1).replace(/-/g, ' ') : r; }
function isAdmin(): boolean { return !!(st.api && st.user && st.user.isAdmin); }
/* anyone signed in on the online site may add a name to a picture of the record, or ask for a box to be fixed */
function canTag(m: Media): boolean { return !!(st.api && st.user && inRecord(m)); }
/* a member has one request at a time per person and picture (the server says `already_pending` to a second) */
function askedAbout(m: Media, personId: string): PendingTag | null { return isAdmin() ? null : pendingOf(m).find((w) => w.mine && w.person === personId) || null; }
function markWords(k: Mark): string {
  return k.wait ? (k.wait.op === 'move' ? 'New place for this box: waiting to be checked' : 'Waiting to be checked') : k.off ? 'Asked to be taken off: waiting to be checked' : '';
}

/* ---------- drawing ---------- */
function drawInfo(): void {
  const m = cur(), rec = inRecord(m), paper = isPaper(m), L = layout(m), admin = isAdmin(), can = canTag(m);
  const place = (st.M[m.id] || m).place || '', page = u.safeUrl(m.page_url);
  const boxed = new Set(L.all.filter((k) => k.wait).map((k) => (k.wait ? k.wait.id : ''))), loose = pendingOf(m).filter((w) => !boxed.has(w.id));
  const mine = loose.filter((w) => w.mine), others = loose.filter((w) => !w.mine);
  const lit = (k: Mark): string => (V.hot === k.key ? ' hot' : '') + (V.lit === k.key ? ' lit' : '') + (k.wait ? ' waiting' : '');
  /* a line of "who is who": the name opens the profile; hovering or focusing it lights the box; "Show" chooses the box */
  const line = (k: Mark): string => {
    const p = st.P[k.person], when = u.when(p), state = markWords(k), where = L.where.get(k.key) || '';
    return '<li class="pv-wl' + lit(k) + '" data-who="' + esc(k.key) + '"><a class="pv-name" href="#p-' + esc(p.id) + '" data-who="' + esc(k.key) + '"><span class="pv-nm">' + esc(p.name) +
      (k.label ? '<small>Written there: ' + esc(k.label) + '</small>' : when ? '<small>' + esc(when) + '</small>' : '') + (state ? '<small class="pv-state">' + esc(state) + '</small>' : '') + '</span>' +
      (where ? '<span class="sr">, ' + esc(where) + '</span>' : '') + '</a>' +
      '<button type="button" class="pv-find" data-find="' + esc(k.key) + '" aria-pressed="' + (V.hot === k.key) + '">Show<span class="sr"> ' + esc(p.name) + ' on the picture</span></button></li>';
  };
  const restLine = (k: Mark): string => {
    const p = st.P[k.person], when = u.when(p), asked = askedAbout(m, k.person);
    return '<li class="pv-rl"><span class="pv-nm"><a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a>' + (when ? '<small>' + esc(when) + '</small>' : '') + (asked ? '<small class="pv-state">' + (asked.op === 'remove' ? 'Asked to be taken off: waiting to be checked' : 'Waiting to be checked') + '</small>' : '') + '</span>' +
      '<span class="pv-adm">' + (can && !asked ? '<button type="button" class="btn quiet small" data-point="' + esc(k.person) + '">Point them out<span class="sr">: ' + esc(p.name) + '</span></button>' : '') +
      (admin && rec ? '<button type="button" class="btn quiet small" data-remove="' + esc(k.person) + '">Remove<span class="sr"> ' + esc(p.name) + ' from this picture</span></button>' : '') + '</span></li>';
  };
  const people = L.rows.length + L.rest.length;
  const who = rec || people ? '<section class="pv-who" aria-labelledby="pv-who-h"><h3 id="pv-who-h">' + (paper ? 'The names on it' : 'Who is who') + '</h3>' +
    (can ? '<button type="button" class="btn pv-add" id="pv-tag">' + (paper ? 'Mark a name on it' : 'Add a name to this picture') + '</button>' : '') +
    L.rows.map((row, i) => '<p class="pv-row-l">' + (paper ? 'From the top' : rowName(i, L.rows.length)) + '</p><ol class="pv-who-list">' + row.map(line).join('') + '</ol>').join('') +
    (L.rest.length ? '<p class="pv-row-l">' + (paper ? 'Named, not yet marked on it' : 'In this picture, not yet pointed out') + '</p><ul class="pv-who-list pv-rest">' + L.rest.map(restLine).join('') + '</ul>' : '') +
    (!people ? '<p class="pv-nobody">Nobody is named in this picture yet.' + (can ? ' If you know who is in it, add them.' : '') + '</p>' : '') +
    (can ? '<p class="hint">' + (paper ? 'Mark each name and say whose it is. ' : 'Draw a box round a face and say who it is. ') + 'Names are added by people in the family, never guessed by a computer.</p>' : '') + '</section>' : '';
  const pend = (list: PendingTag[], own: boolean): string => list.map((w) => {
    const p = w.person ? st.P[w.person] : undefined, name = p ? p.name : 'Someone';
    const what = w.op === 'remove' ? 'Take ' + name + ' off this picture' : w.op === 'move' ? 'Move the box of ' + name : name + ' is in this picture';
    return '<li><span>' + esc(what) + '<small>' + (own ? 'Waiting to be checked' : 'A member’s request, waiting for you') + '</small></span>' +
      (own ? '<button type="button" class="btn quiet small" data-withdraw="' + esc(w.id) + '">Withdraw<span class="sr"> your request about ' + esc(name) + '</span></button>'
        : '<span class="pv-adm"><button type="button" class="btn small" data-approve="' + esc(w.id) + '">Approve<span class="sr"> the request about ' + esc(name) + '</span></button><button type="button" class="btn quiet small" data-reject="' + esc(w.id) + '">Not right<span class="sr">: the request about ' + esc(name) + '</span></button></span>') + '</li>';
  }).join('');
  INFO.innerHTML =
    (V.msg ? '<p class="flash pv-flash" id="pv-flash">' + esc(V.msg) + (V.done ? ' <button type="button" class="btn quiet small" id="pv-undo">Undo</button>' : '') + '</p>' : '') +
    (V.err ? '<div class="form-err pv-err" role="alert"><p>' + esc(V.err) + '</p></div>' : '') +
    '<h2 class="pv-cap" id="pv-cap">' + esc(m.caption || 'A picture without a caption') + '</h2>' +
    (m.year || place ? '<p class="pv-meta">' + [m.year ? esc(m.year) : '', place ? '<span class="pv-place">Taken in ' + esc(place) + '</span>' : ''].filter(Boolean).join(' · ') + '</p>' : '') +
    who +
    (mine.length ? '<section class="pv-pending"><h3>Your requests</h3><ul>' + pend(mine, true) + '</ul></section>' : '') +
    (others.length && admin ? '<section class="pv-pending"><h3>Tags to check</h3><ul>' + pend(others, false) + '</ul><p><a class="btn quiet small" href="#admin">Open the admin pages to check them</a></p></section>' : '') +
    '<dl class="pv-facts">' + (m.credit ? '<div><dt>Credit</dt><dd>' + esc(m.credit) + '</dd></div>' : '') + (m.rights ? '<div><dt>Rights</dt><dd>' + esc(rightsWords(m.rights)) + '</dd></div>' : '') + '</dl>' +
    '<p class="pv-links">' + (page ? '<a class="btn quiet" href="' + esc(page) + '" target="_blank" rel="noopener">See where it came from</a>' : '') +
    (rec ? '<button type="button" class="btn quiet" id="pv-link">Copy a link to this picture</button>' : '') + '</p>' +
    (rec ? '<p class="pv-addr" id="pv-addr" hidden><label for="pv-addr-in">The link to this picture</label><input id="pv-addr-in" type="text" readonly></p>' : '');
}
/* the boxes, each a button named with where it is; its name tab hangs under it (or over it) */
let tabSize = new Map<string, { w: number; h: number }>();
function drawTags(): void {
  const m = cur(), L = layout(m), d = V.draft, paper = isPaper(m);
  let html = '';
  L.rows.forEach((row) => {
    row.forEach((k) => {
      const r = k.region, p = st.P[k.person];
      if (!r || (d && (d.moving === k.key || d.replacing === k.key))) return;
      const where = L.where.get(k.key) || '', state = markWords(k);
      html += '<button type="button" class="pv-tag' + (paper ? ' paper' : '') + (k.wait ? ' waiting' : '') + (k.off ? ' off' : '') + (V.hot === k.key ? ' hot' : '') + (V.lit === k.key ? ' lit' : '') + '" data-tag="' + esc(k.key) + '" style="' + box(r) + '"' +
        ' aria-label="' + esc(p.name + (where ? ', ' + where : '') + (state ? '. ' + state : '')) + '" aria-pressed="' + (V.hot === k.key) + '">' +
        '<span class="pv-tag-l">' + esc(p.name) + (k.wait ? '<small>Waiting to be checked</small>' : '') + '</span></button>';
    });
  });
  if (d && d.box) html += '<div class="pv-box" id="pv-box" tabindex="0" role="group" aria-label="The box you are placing. Arrow keys move it; Shift and an arrow key make it bigger or smaller." style="' + box(d.box) + '"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i></div>';
  TAGS.innerHTML = html;
  DLG.classList.toggle('show', V.show);
  DLG.classList.toggle('tagging', !!d);
  /* the tabs keep one size on the screen at any zoom: measured once here (after the classes above, which can hide
     them), placed again at each zoom (paint) */
  tabSize = new Map();
  TAGS.querySelectorAll<HTMLElement>('[data-tag]').forEach((b) => { const l = b.querySelector<HTMLElement>('.pv-tag-l'); if (l && l.offsetWidth) tabSize.set(b.dataset.tag || '', { w: l.offsetWidth, h: l.offsetHeight }); });
  lastTabs = '';
  DLG.classList.toggle('lit-any', !!(V.lit || V.hot) && !d);
  DLG.classList.toggle('has-hot', !!V.hot && !d);
  /* names on a stone or a page are written there already: their tabs show one at a time, so there is nothing to switch */
  NAMES.hidden = !L.rows.length || !!d || paper;
  NAMES.setAttribute('aria-pressed', String(V.show));
  layoutTabs();
  drawCard();
}
function pct(x: number): string { return (x * 100).toFixed(3) + '%'; }
function box(r: Region): string { return 'left:' + pct(r.x) + ';top:' + pct(r.y) + ';width:' + pct(r.w) + ';height:' + pct(r.h); }
/* where the picture lies on the stage now */
function view(): { fw: number; fh: number; left: number; top: number; z: number; tx: number; ty: number } { return { fw: V.fw, fh: V.fh, left: V.left, top: V.top, z: V.z, tx: V.tx, ty: V.ty }; }
/* each tab under its box, or over it where there is no room or it would cover a neighbour's, kept on the picture */
let lastTabs = '';
function layoutTabs(): void {
  if (!V.open || !V.fw) return;
  const m = cur(), L = layout(m), order = L.rows.reduce<Mark[]>((a, r) => a.concat(r), []).filter((k) => k.region && tabSize.has(k.key));
  const places: TabPlace[] = placeTabs(order.map((k) => { const s = tabSize.get(k.key) || { w: 0, h: 0 }, r = k.region as Region; return { x: r.x, y: r.y, w: r.w, h: r.h, lw: s.w, lh: s.h }; }), V.fw * V.z, V.fh * V.z);
  const sig = places.map((p) => p.side + p.dx).join('|') + V.z.toFixed(3);
  if (sig === lastTabs) return;
  lastTabs = sig;
  order.forEach((k, i) => {
    const b = TAGS.querySelector<HTMLElement>('[data-tag="' + CSS.escape(k.key) + '"]');
    if (!b) return;
    b.dataset.side = places[i].side;
    b.style.setProperty('--dx', String(places[i].dx));
  });
}

/* ---------- the card of a chosen box ---------- */
function markBy(key: string | null): Mark | null { return key ? layout(cur()).all.find((k) => k.key === key) || null : null; }
function drawCard(): void {
  const k = markBy(V.hot), m = cur();
  if (!k || !k.region || V.draft || !V.open) { CARD.hidden = true; CARD.innerHTML = ''; return; }
  const p = st.P[k.person], when = u.when(p), admin = isAdmin(), can = canTag(m), asked = askedAbout(m, k.person);
  /* the request about this box, if one waits: the box itself, taking it off, a new place for it (dashed, elsewhere), or the member's own */
  const moved = k.wait ? null : layout(m).all.find((x) => x.wait && x.person === k.person) || null;
  const req = k.wait || k.off || (moved ? moved.wait : null) || asked;
  const state = k.wait || k.off ? markWords(k) : moved ? 'A new place for this box (dashed) is waiting to be checked' : asked ? 'You asked for a change here: waiting to be checked' : '';
  let acts = '<a class="btn small" href="#p-' + esc(p.id) + '">Open profile</a>';
  if (req && admin && !req.mine) acts += '<button type="button" class="btn small" data-approve="' + esc(req.id) + '">Approve</button><button type="button" class="btn quiet small" data-reject="' + esc(req.id) + '">Not right</button>';
  else if (req && req.mine) acts += '<button type="button" class="btn quiet small" data-withdraw="' + esc(req.id) + '">Withdraw<span class="sr"> your request</span></button>';
  else if (!req && can) acts += '<button type="button" class="btn quiet small" data-else="' + esc(k.person) + '">This is someone else</button><button type="button" class="btn quiet small" data-move="' + esc(k.person) + '">Move or resize the box</button>' +
    '<button type="button" class="btn quiet small" data-remove="' + esc(k.person) + '">' + (admin ? 'Not a person: remove' : 'Not a person: ask to remove') + '</button>';
  CARD.setAttribute('aria-label', p.name);
  CARD.innerHTML = '<button type="button" class="pv-card-x" data-card-x aria-label="Close this card">×</button>' +
    '<p class="pv-card-n">' + esc(p.name) + (k.label ? '' : when ? ' <span class="pv-card-y">' + esc(when) + '</span>' : '') + '</p>' + (k.label ? '<p class="pv-card-y">Written there: ' + esc(k.label) + '</p>' : '') +
    (state ? '<p class="pv-card-s">' + esc(state) + (req && req.mine && (k.wait || k.off || moved) ? ' (you asked for it)' : '') + '</p>' : '') +
    '<div class="pv-card-a">' + acts + '</div>';
  CARD.classList.toggle('waiting', !!req);
  CARD.hidden = false;
  placeCardNow();
}
function placeCardNow(): void {
  if (CARD.hidden) return;
  const k = markBy(V.hot);
  if (!k || !k.region) return;
  /* the box and its name tab together: the card covers neither */
  const r = toScreen(k.region, view()), b = TAGS.querySelector<HTMLElement>('[data-tag="' + CSS.escape(k.key) + '"] .pv-tag-l'), sr = STAGE.getBoundingClientRect();
  let x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  if (b) { const t = b.getBoundingClientRect(); x0 = Math.min(x0, t.left - sr.left); y0 = Math.min(y0, t.top - sr.top); x1 = Math.max(x1, t.right - sr.left); y1 = Math.max(y1, t.bottom - sr.top); }
  const at = placeCard({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, CARD.offsetWidth, CARD.offsetHeight, STAGE.clientWidth, STAGE.clientHeight);
  CARD.style.left = at.x + 'px'; CARD.style.top = at.y + 'px';
}

/* ---------- size, zoom and pan ---------- */
const ZMAX = 6;
/* the picture as large as the stage allows (a small one is enlarged up to three times) */
function fit(): void {
  const m = cur(); if (!m) return;
  const r = IMG.naturalWidth && IMG.naturalHeight ? IMG.naturalWidth / IMG.naturalHeight : ratio(m), natural = IMG.naturalWidth || m.w || 0;
  /* room for the arrows beside the picture where they are shown there (the wide layout) */
  const pad = window.matchMedia('(min-width: 1000px)').matches && V.list.length > 1 ? 60 : 0, aw = Math.max(40, STAGE.clientWidth - pad * 2), ah = Math.max(40, STAGE.clientHeight - 16);
  let w = Math.min(aw, ah * r);
  if (natural) w = Math.min(w, natural * 3);
  V.fw = w; V.fh = w / r; V.left = (STAGE.clientWidth - V.fw) / 2; V.top = (STAGE.clientHeight - V.fh) / 2;
  /* a phone, while the name is typed: the matches open over the lower part of the picture, so the picture is
     moved up until the box that is being named shows above them */
  const d = V.draft;
  if (d && d.box && DLG.classList.contains('searching') && !window.matchMedia('(min-width: 1000px)').matches) {
    const mid = V.top + V.ty + V.z * V.fh * (d.box.y + d.box.h / 2), want = STAGE.clientHeight * 0.3;
    if (mid > want) V.top -= mid - want;
  }
  place();
}
function place(): void {
  /* keep the picture over the stage: centred while it fits, otherwise no gap at an edge */
  const sw = STAGE.clientWidth, sh = STAGE.clientHeight, w = V.fw * V.z, h = V.fh * V.z;
  V.tx = w <= sw ? (V.fw - w) / 2 : clamp(V.tx, sw - V.left - w, -V.left);
  V.ty = h <= sh ? (V.fh - h) / 2 : clamp(V.ty, sh - V.top - h, -V.top);
  paint();
}
function paint(dx?: number): void {
  const s = CANVAS.style;
  s.left = V.left + 'px'; s.top = V.top + 'px'; s.width = V.fw + 'px'; s.height = V.fh + 'px';
  s.transform = 'translate(' + (V.tx + (dx || 0)) + 'px,' + V.ty + 'px) scale(' + V.z + ')';
  s.setProperty('--inv', String(1 / V.z));
  const zin = u.el('pv-zin', HTMLButtonElement), zout = u.el('pv-zout', HTMLButtonElement);
  zin.disabled = V.z >= ZMAX - 0.01; zout.disabled = V.z <= 1.01;
  STAGE.classList.toggle('zoomed', V.z > 1.01);
  /* the boxes move with the picture by themselves; the tabs are placed again for the new size, and the card follows its box */
  layoutTabs(); placeCardNow();
}
/* zoom to z, keeping the point (px, py) of the stage where it is */
function zoomAt(px: number, py: number, z: number): void {
  const to = clamp(z, 1, ZMAX), cx = (px - V.left - V.tx) / V.z, cy = (py - V.top - V.ty) / V.z;
  V.z = to; V.tx = px - V.left - cx * to; V.ty = py - V.top - cy * to;
  place();
}
function zoomBy(f: number): void { zoomAt(STAGE.clientWidth / 2, STAGE.clientHeight / 2, V.z * f); }
/* a point of the stage as fractions of the picture */
function at(px: number, py: number): { x: number; y: number } { return toPicture(px, py, view()); }
function stagePoint(e: { clientX: number; clientY: number }): { x: number; y: number } { const r = STAGE.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

/* ---------- one picture ---------- */
function draw(): void {
  const m = cur(), n = V.list.length;
  V.z = 1; V.tx = V.ty = 0; V.hot = null; V.lit = null; zoomBack = null;
  IMG.alt = altOf(m);
  if (IMG.getAttribute('src') !== (u.full(m) || '')) { IMG.removeAttribute('src'); IMG.src = u.full(m) || ''; }
  u.el('pv-count').textContent = n > 1 ? (V.i + 1) + ' of ' + n : '';
  DLG.querySelectorAll<HTMLElement>('[data-step]').forEach((b) => { b.hidden = n < 2; });
  drawInfo(); drawTags(); fit();
  u.el('pv-side').scrollTop = 0;
  say((n > 1 ? 'Picture ' + (V.i + 1) + ' of ' + n + '. ' : '') + altOf(m));
}
/* The online site: where the people of every picture are marked, and the tags that wait, asked once when the
   viewer opens. Until they arrive (and if they cannot be read) the listing's people stand. */
function load(): void {
  const user = st.user;
  if (!st.api || !user) return;
  const n = ++V.read, fresh = (): void => { if (V.open && V.read === n && !V.draft) redraw(); };
  V.changed.clear();
  photosApi.tags().then((marked) => { if (V.read === n) { V.marked = marked; fresh(); } }, () => { /* the listing's people stand */ });
  photosApi.waiting(user).then((waiting) => { if (V.read === n) { V.waiting = waiting; fresh(); } }, () => { /* nothing is shown as waiting */ });
}
function redraw(): void { drawInfo(); drawTags(); }
function step(d: number): void {
  if (V.list.length < 2 || V.draft) return;
  V.i = (V.i + d + V.list.length) % V.list.length; V.msg = ''; V.err = ''; V.done = null;
  address(); draw();
}

/* ---------- opening, closing and the address ---------- */
/* Opening a picture of the record puts its own address in the bar without drawing the page again, as a
   new step of history, so the phone's Back closes the viewer and the page beneath is as it was left. */
function address(): void {
  const m = cur();
  if (!inRecord(m)) return;
  const to = 'photo-' + enc(m.id);
  if (V.routed || V.pushed) nav.set(to);
  else { V.under = nav.here(); nav.set(to, { push: true, state: { fhPhoto: 1 } }); V.pushed = true; }
}
function openViewer(list: Media[], i: number, routed?: boolean): void {
  if (!list.length || i < 0 || i >= list.length) return;
  const opening = !V.open;
  if (opening) { V.back = document.activeElement; V.pushed = false; V.routed = !!routed; }
  V.list = list; V.i = i; V.draft = null; V.msg = ''; V.err = ''; V.done = null;
  SHEET.hidden = true; INFO.hidden = false;
  if (!DLG.open) { if (typeof DLG.showModal === 'function') DLG.showModal(); else DLG.setAttribute('open', ''); }
  V.open = true;
  address(); viewport(); draw();
  if (opening) load();
  u.el('pv-close').focus();
}
/* shuts the dialog; the address is the caller's business */
function shut(): void {
  if (!V.open) return;
  V.open = false; V.draft = null; V.done = null; V.msg = ''; V.err = '';
  if (DLG.open) { if (typeof DLG.close === 'function') DLG.close(); else DLG.removeAttribute('open'); }
  V.hot = V.lit = null; CARD.hidden = true; CARD.innerHTML = '';
  IMG.removeAttribute('src'); TAGS.innerHTML = ''; SHEET.innerHTML = ''; SHEET.hidden = true; INFO.hidden = false;
  DLG.style.height = DLG.style.top = '';
  const back = V.back; V.back = null;
  if (back instanceof HTMLElement && document.contains(back) && back.offsetParent !== null) back.focus({ preventScroll: true });
}
function closeViewer(): void {
  if (!V.open) return;
  const pushed = V.pushed, routed = V.routed;
  V.pushed = V.routed = false;
  shut();
  /* back to the page's own address; the page beneath is already the right one, so the router is not asked */
  if (pushed) { nav.skipNext(); history.back(); }
  else if (routed) nav.set('photos', { state: null });
}
v.lightbox = (list, i) => { openViewer(list, i); };
v.closeLightbox = () => { V.pushed = V.routed = false; shut(); };
/* The address changed while the viewer is open. Back (the phone's or the browser's) returns to the page the
   viewer was opened over: close the viewer and leave that page as it is, so the router is not asked to draw it
   again. Any other address is somewhere new (a person's name in the viewer was chosen, a link was followed):
   close the viewer and let the router go there. Browsers fire popstate for a followed #link as well as for
   Back, so the two are told apart by where the address now points; swallowing both left the old page showing
   under the new address until the page was reloaded. */
nav.first(() => {
  if (!V.open || !V.pushed || /^photo-/.test(nav.route())) return false;
  const back = nav.here() === V.under;
  V.pushed = false; shut();
  return back;
});
/* the browser closed the dialog itself (never the close this module asked for, which is over by then) */
DLG.addEventListener('close', () => { if (V.open && !DLG.open) closeViewer(); });

/* phones: when the keyboard opens the dialog follows what can be seen, so the sheet stays above the keys */
function viewport(): void {
  const vp = window.visualViewport;
  if (!V.open) return;
  const keys = !!vp && Math.abs(vp.scale - 1) < 0.01 && vp.height < window.innerHeight - 60;
  if (vp && keys) { DLG.style.height = vp.height + 'px'; DLG.style.top = vp.offsetTop + 'px'; }
  else DLG.style.height = DLG.style.top = '';
  /* what the style sheet measures the sheet against */
  DLG.style.setProperty('--pv-h', (vp && keys ? vp.height : window.innerHeight) + 'px');
  fit();
}
if (window.visualViewport) { window.visualViewport.addEventListener('resize', viewport); window.visualViewport.addEventListener('scroll', viewport); }
window.addEventListener('resize', viewport);
IMG.addEventListener('load', () => { if (V.open) fit(); });

/* ---------- who is who: the names on the picture, lighting a box, choosing one ---------- */
function setShow(on: boolean): void {
  V.show = on;
  try { localStorage.setItem('fh-who', on ? '1' : '0'); } catch (e) { }
  DLG.classList.toggle('show', on);
  NAMES.setAttribute('aria-pressed', String(on));
  say(on ? 'Names are shown on the picture.' : 'Names are hidden; each box still shows its name when you point at it.');
}
/* lights one box and its line in the list (the others dim) while the pointer or the focus is on either; nothing is redrawn */
function light(key: string | null): void {
  if (V.lit === key) return;
  V.lit = key;
  TAGS.querySelectorAll<HTMLElement>('[data-tag]').forEach((b) => { b.classList.toggle('lit', b.dataset.tag === key); });
  INFO.querySelectorAll<HTMLElement>('.pv-wl').forEach((li) => { li.classList.toggle('lit', li.dataset.who === key); });
  DLG.classList.toggle('lit-any', !!(key || V.hot) && !V.draft);
}
/* chooses a box: it is lit, its line in the list too, and its card opens beside it (null: none chosen) */
function select(key: string | null, from: 'picture' | 'list' | 'keys'): void {
  const k = markBy(key);
  V.hot = k && k.region ? k.key : null;
  TAGS.querySelectorAll<HTMLElement>('[data-tag]').forEach((b) => { const on = b.dataset.tag === V.hot; b.classList.toggle('hot', on); b.setAttribute('aria-pressed', String(on)); });
  INFO.querySelectorAll<HTMLElement>('.pv-wl').forEach((li) => { li.classList.toggle('hot', li.dataset.who === V.hot); });
  INFO.querySelectorAll<HTMLElement>('[data-find]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.find === V.hot)); });
  DLG.classList.toggle('lit-any', !!(V.lit || V.hot) && !V.draft);
  DLG.classList.toggle('has-hot', !!V.hot && !V.draft);
  if (k && k.region && V.hot) { inView(k.region); }
  drawCard();
  if (!k || !V.hot) return;
  const p = st.P[k.person], where = layout(cur()).where.get(k.key);
  say(p.name + (where ? ', ' + where : '') + (k.wait ? ', waiting to be checked' : '') + '.');
  if (from === 'picture') { const line = INFO.querySelector<HTMLElement>('.pv-wl[data-who="' + CSS.escape(k.key) + '"]'); if (line) line.scrollIntoView({ block: 'nearest' }); }
  /* from the keyboard or the list, the focus goes to the card, where the choices are */
  if (from !== 'picture') { const first = CARD.querySelector<HTMLElement>('a, button:not([data-card-x])'); if (first) first.focus({ preventScroll: true }); }
}
/* a chosen box that is off the screen (the picture is zoomed in) is brought into view */
function inView(r: Region): void {
  const s = toScreen(r, view()), sw = STAGE.clientWidth, sh = STAGE.clientHeight;
  if (s.x >= 0 && s.y >= 0 && s.x + s.w <= sw && s.y + s.h <= sh) return;
  V.tx += sw / 2 - (s.x + s.w / 2); V.ty += sh / 2 - (s.y + s.h / 2);
  place();
}
/* the smallest box under the finger (a face inside a larger mark) */
function markAt(f: { x: number; y: number }): Mark | null {
  if (f.x < 0 || f.x > 1 || f.y < 0 || f.y > 1) return null;
  const hits = layout(cur()).all.filter((k) => k.region && f.x >= k.region.x && f.x <= k.region.x + k.region.w && f.y >= k.region.y && f.y <= k.region.y + k.region.h);
  /* a box that waits over one already there (the same box said to be someone else) is the one meant */
  hits.sort((a, b) => (a.region ? a.region.w * a.region.h : 0) - (b.region ? b.region.w * b.region.h : 0) || Number(!!b.wait) - Number(!!a.wait));
  return hits[0] || null;
}
/* to a person's profile: the address changes, the viewer closes (popstate, above) and the router draws the profile */
function toProfile(personId: string): void { nav.go('p-' + personId); }

/* ---------- touch, mouse and pen on the picture ---------- */
type Gesture =
  | { t: 'pan'; x: number; y: number; tx: number; ty: number; moved: boolean }
  | { t: 'pinch'; d: number; z: number; x: number; y: number }
  | { t: 'draw'; fx: number; fy: number; moved: boolean }
  | { t: 'move'; fx: number; fy: number; from: Region }
  | { t: 'size'; h: string; from: Region };
const pts = new Map<number, { x: number; y: number }>();
let g: Gesture | null = null, lastTap = 0, tapTimer: ReturnType<typeof setTimeout> | undefined;
function spread(): { d: number; x: number; y: number } {
  const [a, b] = Array.from(pts.values());
  return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
STAGE.addEventListener('pointerdown', (e) => {
  if (u.hit(e, '.pv-nav, .pv-card') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const p = stagePoint(e), d = V.draft;
  pts.set(e.pointerId, p);
  try { STAGE.setPointerCapture(e.pointerId); } catch (x) { }
  if (pts.size === 2) { const s = spread(); g = { t: 'pinch', d: s.d, z: V.z, x: s.x, y: s.y }; return; }
  if (pts.size > 2) return;
  const f = at(p.x, p.y);
  if (d) {
    const handle = e.target instanceof HTMLElement && e.target.dataset.h ? e.target.dataset.h : '';
    if (handle && d.box) { remember(); g = { t: 'size', h: handle, from: d.box }; }
    else if (d.box && u.hit(e, '.pv-box')) { remember(); g = { t: 'move', fx: f.x, fy: f.y, from: d.box }; }
    else if (f.x >= 0 && f.x <= 1 && f.y >= 0 && f.y <= 1) g = { t: 'draw', fx: f.x, fy: f.y, moved: false };
    e.preventDefault();
    return;
  }
  g = { t: 'pan', x: p.x, y: p.y, tx: V.tx, ty: V.ty, moved: false };
});
STAGE.addEventListener('pointermove', (e) => {
  if (!pts.has(e.pointerId)) return;
  const p = stagePoint(e), d = V.draft;
  pts.set(e.pointerId, p);
  if (!g) return;
  /* two fingers zoom about the point between them and, moving together, pan (while a box is drawn too) */
  if (g.t === 'pinch') { if (pts.size === 2) { const s = spread(); V.tx += s.x - g.x; V.ty += s.y - g.y; g.x = s.x; g.y = s.y; zoomAt(s.x, s.y, g.z * s.d / g.d); } return; }
  const f = at(p.x, p.y);
  if (g.t === 'pan') {
    const dx = p.x - g.x, dy = p.y - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 8) return;
    g.moved = true;
    if (V.z > 1.01) { V.tx = g.tx + dx; V.ty = g.ty + dy; place(); }
    else if (V.list.length > 1) paint(dx); /* the picture follows the finger; letting go decides */
  } else if (g.t === 'draw' && d) {
    if (!g.moved && Math.hypot((f.x - g.fx) * V.fw * V.z, (f.y - g.fy) * V.fh * V.z) < 10) return;
    if (!g.moved) { remember(); g.moved = true; }
    const x0 = clamp(Math.min(g.fx, f.x), 0, 1), y0 = clamp(Math.min(g.fy, f.y), 0, 1), x1 = clamp(Math.max(g.fx, f.x), 0, 1), y1 = clamp(Math.max(g.fy, f.y), 0, 1);
    setBox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, true);
  } else if (g.t === 'move' && d) {
    setBox({ x: g.from.x + f.x - g.fx, y: g.from.y + f.y - g.fy, w: g.from.w, h: g.from.h }, true);
  } else if (g.t === 'size' && d) {
    const r = g.from, left = g.h.charAt(1) === 'w', up = g.h.charAt(0) === 'n';
    const x0 = left ? Math.min(f.x, r.x + r.w - MIN) : r.x, x1 = left ? r.x + r.w : Math.max(f.x, r.x + MIN);
    const y0 = up ? Math.min(f.y, r.y + r.h - MIN) : r.y, y1 = up ? r.y + r.h : Math.max(f.y, r.y + MIN);
    setBox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, true);
  }
});
function release(e: PointerEvent): void {
  if (!pts.has(e.pointerId)) return;
  const p = stagePoint(e), was = g;
  pts.delete(e.pointerId);
  try { STAGE.releasePointerCapture(e.pointerId); } catch (x) { }
  if (pts.size) { if (was && was.t === 'pinch') g = null; return; }
  g = null;
  if (!was || e.type === 'pointercancel') { paint(); return; }
  const d = V.draft;
  if (was.t === 'pan') {
    if (!was.moved) { tap(p); return; }
    const dx = p.x - was.x, dy = p.y - was.y;
    if (V.z <= 1.01) { if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1); else paint(); }
  } else if (was.t === 'draw' && d) {
    if (!was.moved) { remember(); setBox(defaultBox(was.fx, was.fy), true); }
    placed();
  } else if ((was.t === 'move' || was.t === 'size') && d) { sheetState(); }
}
STAGE.addEventListener('pointerup', release);
STAGE.addEventListener('pointercancel', release);
/* A tap or a click on the picture: twice quickly zooms. Once: on a box, chooses it (and opens its card); on the
   name tab of the chosen box, opens that person's profile; elsewhere, closes the card, or shows or hides the names. */
function tap(p: { x: number; y: number }): void {
  const now = Date.now();
  clearTimeout(tapTimer);
  if (now - lastTap < 300) { lastTap = 0; zoomAt(p.x, p.y, V.z > 1.01 ? 1 : 2.5); return; }
  lastTap = now;
  const r = STAGE.getBoundingClientRect(), hit = document.elementFromPoint(r.left + p.x, r.top + p.y);
  tapTimer = setTimeout(() => {
    if (!V.open || V.draft) return;
    const tab = hit instanceof Element ? hit.closest<HTMLElement>('.pv-tag-l') : null, on = tab ? tab.closest<HTMLElement>('[data-tag]') : null;
    if (on && on.dataset.tag && on.dataset.tag === V.hot) { const k = markBy(V.hot); if (k) toProfile(k.person); return; }
    const k = on ? markBy(on.dataset.tag || '') : markAt(at(p.x, p.y));
    if (k) select(k.key === V.hot ? null : k.key, 'picture');
    else if (V.hot) select(null, 'picture');
    else if (layout(cur()).rows.length) setShow(!V.show);
  }, 280);
}
STAGE.addEventListener('wheel', (e) => { e.preventDefault(); const p = stagePoint(e); zoomAt(p.x, p.y, V.z * Math.exp(-e.deltaY * 0.002)); }, { passive: false });
/* a box reached with the keyboard (a tap or a click is read from the picture, above) */
TAGS.addEventListener('click', (e) => { const b = u.hit(e, '[data-tag]'); if (b && e.detail === 0) select(b.dataset.tag === V.hot ? null : b.dataset.tag || null, 'keys'); });
/* a box and its line in the list light each other: the pointer on a box, the pointer or the focus on a line */
TAGS.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse' || V.draft) return; const b = u.hit(e, '[data-tag]'); light(b ? b.dataset.tag || null : null); });
TAGS.addEventListener('pointerout', (e) => { if (e.pointerType !== 'mouse') return; const to = e.relatedTarget instanceof Element ? e.relatedTarget.closest<HTMLElement>('[data-tag]') : null; light(to ? to.dataset.tag || null : null); });
TAGS.addEventListener('focusin', (e) => { const b = u.hit(e, '[data-tag]'); if (b) light(b.dataset.tag || null); });
TAGS.addEventListener('focusout', () => { light(null); });
INFO.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse') return; const li = u.hit(e, '.pv-wl'); light(li ? li.dataset.who || null : null); });
INFO.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') light(null); });
INFO.addEventListener('focusin', (e) => { const li = u.hit(e, '.pv-wl'); light(li ? li.dataset.who || null : null); });
INFO.addEventListener('focusout', (e) => { if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('.pv-wl'))) light(null); });

/* ================= tagging ================= */
const MIN = 0.02, NUDGE = 0.01;
function remember(): void { const d = V.draft; if (d) { d.undo.push({ box: d.box, person: d.person }); if (d.undo.length > 40) d.undo.shift(); } }
function tidy(r: Region): Region {
  const w = clamp(r.w, MIN, 1), h = clamp(r.h, MIN, 1), x = clamp(r.x, 0, 1 - w), y = clamp(r.y, 0, 1 - h);
  const round = (n: number): number => Math.round(n * 10000) / 10000;
  return { x: round(x), y: round(y), w: round(w), h: round(h) };
}
/* a face: a square of a fifth of the picture's shorter side; a name on a stone: a wide strip. Centred where the finger
   was, and never smaller on the screen than a finger can move and resize (96 by 96 pixels; 56 high for a name). */
function defaultBox(fx: number, fy: number): Region {
  const m = cur(), r = V.fw / (V.fh || 1) || ratio(m), sw = V.fw * V.z || 1, sh = V.fh * V.z || 1;
  const w = Math.min(1, Math.max(isPaper(m) ? 0.44 : 0.2 * Math.min(1, 1 / r), 96 / sw)), h = Math.min(1, Math.max(isPaper(m) ? 0.1 : 0.2 * Math.min(1, r), (isPaper(m) ? 56 : 96) / sh));
  return tidy({ x: fx - w / 2, y: fy - h / 2, w, h });
}
function setBox(r: Region, live?: boolean): void {
  const d = V.draft; if (!d) return;
  d.box = tidy(r);
  const el = u.$('pv-box');
  if (el && live) el.setAttribute('style', box(d.box)); else drawTags();
}
/* the box is on the picture: ask who it is */
function placed(): void {
  const d = V.draft; if (!d || !d.box) return;
  drawTags();
  drawSheet();
  const input = u.$('pv-who', HTMLInputElement);
  /* straight into the search box, so the keyboard opens with the same tap */
  if (input && !d.person && !input.hidden) input.focus({ preventScroll: true }); else sheetState();
}
/* recent picks, newest first */
function recent(): string[] { try { const j: unknown = JSON.parse(localStorage.getItem('fh-tag-recent') || '[]'); return Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : []; } catch (e) { return []; } }
function addRecent(id: string): void { try { localStorage.setItem('fh-tag-recent', JSON.stringify([id].concat(recent().filter((x) => x !== id)).slice(0, 6))); } catch (e) { } }

let picker: ReturnType<typeof u.picker> | null = null;
/* Starts drawing a box. `how.person`: "Point them out" (the person is chosen already, and can be changed);
   `how.moving`: move or resize that person's box; `how.replacing`: that box is someone else's. */
function startTagging(how: { person?: string; moving?: Mark; replacing?: Mark } = {}): void {
  const m = cur(), fixed = how.moving || how.replacing || null, who = how.moving ? how.moving.person : how.person || null;
  V.msg = ''; V.err = ''; V.done = null; V.hot = null; V.lit = null;
  V.draft = { box: fixed ? fixed.region : null, person: who ? st.P[who] || null : null, moving: how.moving ? how.moving.person : null, replacing: how.replacing ? how.replacing.person : null, undo: [] };
  INFO.hidden = true; SHEET.hidden = false;
  drawTags(); drawSheet(); fit();
  /* a box too small on the screen to take hold of (a face in a group, on a phone) is zoomed in on first */
  if (fixed && fixed.region) {
    const sb = toScreen(fixed.region, view());
    if (sb.w < 110 && V.z < ZMAX) { zoomBack = { z: V.z, tx: V.tx, ty: V.ty }; zoomAt(sb.x + sb.w / 2, sb.y + sb.h / 2, Math.min(ZMAX, V.z * 130 / Math.max(sb.w, 1))); inView(fixed.region); }
  }
  if (how.moving && how.moving.region) { const b = u.$('pv-box'); if (b) b.focus({ preventScroll: true }); }
  else if (how.replacing) { const input = u.$('pv-who', HTMLInputElement); if (input) input.focus({ preventScroll: true }); }
  else { const h = u.$('pv-sheet-h'); if (h) h.focus({ preventScroll: true }); }
  say(how.moving ? 'Move the box with the arrow keys, or drag it and its corners.' : how.replacing ? 'Say who this is.' : isPaper(m) ? 'Tap the name on the picture, or drag a box round it.' : 'Tap the face in the picture, or drag a box round it.');
}
/* the zoom before a small box was zoomed in on to move it, put back when the drawing ends */
let zoomBack: { z: number; tx: number; ty: number } | null = null;
function stopTagging(): void {
  V.draft = null; picker = null; searching(false);
  SHEET.hidden = true; SHEET.innerHTML = ''; INFO.hidden = false;
  if (zoomBack) { V.z = zoomBack.z; V.tx = zoomBack.tx; V.ty = zoomBack.ty; zoomBack = null; }
  redraw(); fit();
  const b = u.$('pv-tag'); if (b) b.focus({ preventScroll: true });
}
function drawSheet(): void {
  const d = V.draft; if (!d) return;
  const m = cur(), paper = isPaper(m), admin = isAdmin(), named = d.person && !d.moving && !d.replacing ? d.person.name : '';
  if (!d.box) {
    picker = null;
    const what = named ? (paper ? 'Tap the name of ' + named : 'Tap ' + named + '’s face') : paper ? 'Tap the name on the picture' : 'Tap the face in the picture';
    SHEET.innerHTML = '<h3 class="pv-sheet-h" id="pv-sheet-h" tabindex="-1">' + esc(what) + '</h3>' +
      '<p class="pv-say-step">' + (paper ? 'Tap one name on the stone or the page, or drag a box round it.' : 'Tap the middle of one person’s face, or drag a box round them.') + ' You can then move the box and its corners' + (named ? '.' : ', and say who it is.') + ' For a small face, zoom in first' + (window.matchMedia('(pointer: coarse)').matches ? ' with two fingers' : '') + '.</p>' +
      '<p class="hint">Names are added by people in the family, never guessed by a computer.</p>' +
      '<div class="actions pv-sheet-a"><button type="button" class="btn quiet" data-t="middle">Put a box in the middle</button><button type="button" class="btn quiet" data-t="cancel">Cancel</button></div>';
    return;
  }
  /* offered before any typing: the people already named on this picture but not marked, then recent picks */
  const tags = tagsOf(m), marked = new Set(tags.filter((t) => t.region).map((t) => t.person)), not = d.replacing;
  const unplaced = tags.filter((t) => !t.region && t.person !== not).map((t) => t.person), quick = unplaced.concat(recent().filter((id) => st.P[id] && id !== not && unplaced.indexOf(id) < 0 && !marked.has(id))).slice(0, 6);
  const was = d.replacing ? st.P[d.replacing] : null;
  SHEET.innerHTML = '<h3 class="pv-sheet-h" id="pv-sheet-h" tabindex="-1">' + (d.moving ? 'Move or resize the box' : d.replacing ? 'Who is this, then?' : paper ? 'Whose name is this?' : 'Who is this?') + '</h3>' +
    (d.moving ? '<p class="pv-say-step">The box of <b>' + esc(d.person ? d.person.name : '') + '</b>. Drag it or its corners, or use the buttons below.</p>'
      : (was ? '<p class="pv-say-step">This box says <b>' + esc(was.name) + '</b>. Choose who it really is.</p>' : '') + '<div class="field pv-pick" id="pv-pick"></div>' +
      (quick.length ? '<div class="pv-quick" id="pv-quick"><span class="pv-quick-l">' + (unplaced.length ? 'Named on this picture, and recent' : 'Recent') + '</span>' + quick.map((id) => '<button type="button" class="pv-q" data-q="' + esc(id) + '">' + esc(st.P[id].name) + (u.when(st.P[id]) ? '<small>' + esc(u.when(st.P[id])) + '</small>' : '') + '</button>').join('') + '</div>' : '') +
      '<p class="hint pv-only">Only people already in the family tree can be named here.</p>') +
    (paper ? '<div class="field pv-written"><label for="pv-label">What is written there <span class="opt">(optional)</span></label><input id="pv-label" type="text" maxlength="120" autocomplete="off"></div>' : '') +
    '<div class="pv-adjust" role="group" aria-label="Adjust the box"><button type="button" data-n="l" aria-label="Move the box left">←</button><button type="button" data-n="u" aria-label="Move the box up">↑</button><button type="button" data-n="d" aria-label="Move the box down">↓</button><button type="button" data-n="r" aria-label="Move the box right">→</button>' +
    '<button type="button" data-n="-">Smaller</button><button type="button" data-n="+">Bigger</button><button type="button" data-n="n">Narrower</button><button type="button" data-n="w">Wider</button></div>' +
    '<p class="note pv-say">' + (admin ? 'The family sees it as soon as you save it.' : 'An administrator checks it before the family sees it.') + '</p>' +
    '<div class="form-err pv-sheet-err" id="pv-sheet-err" role="alert" tabindex="-1" hidden></div>' +
    '<div class="actions pv-sheet-a"><button type="button" class="btn" data-t="save" id="pv-save">Save</button><button type="button" class="btn quiet" data-t="undo" id="pv-undo-b">Undo</button><button type="button" class="btn quiet" data-t="cancel">Cancel</button></div>';
  const pick = u.$('pv-pick');
  picker = pick ? u.picker(pick, { id: 'pv-who', label: 'Find the person', hint: 'Type part of a name; the years tell people of the same name apart.', placeholder: 'Type a name', value: d.person, onChange: (p) => { remember(); d.person = p; sheetState(); if (p) { const save = u.$('pv-save'); if (save) save.focus({ preventScroll: true }); } } }) : null;
  const label = u.$('pv-label', HTMLInputElement), had = d.moving || d.replacing ? tags.find((t) => t.person === (d.moving || d.replacing)) : undefined;
  if (label && had && had.label) label.value = had.label;
  sheetState();
}
/* what the sheet's buttons may do now */
function sheetState(): void {
  const d = V.draft; if (!d) return;
  const save = u.$('pv-save', HTMLButtonElement), undo = u.$('pv-undo-b', HTMLButtonElement), same = !!(d.person && d.replacing && d.person.id === d.replacing);
  if (save) { save.disabled = !d.box || !d.person || same; save.textContent = d.moving ? 'Save the new box' : same ? 'Choose someone else' : d.person ? 'Save: this is ' + d.person.name : 'Save'; }
  if (undo) undo.disabled = !d.undo.length;
  const quick = u.$('pv-quick'); if (quick) quick.hidden = !!d.person;
}
function nudge(how: string): void {
  const d = V.draft; if (!d || !d.box) return;
  const r = d.box, grow = (fw: number, fh: number): Region => ({ x: r.x - (r.w * (fw - 1)) / 2, y: r.y - (r.h * (fh - 1)) / 2, w: r.w * fw, h: r.h * fh });
  remember();
  if (how === 'l') setBox({ ...r, x: r.x - NUDGE });
  else if (how === 'r') setBox({ ...r, x: r.x + NUDGE });
  else if (how === 'u') setBox({ ...r, y: r.y - NUDGE });
  else if (how === 'd') setBox({ ...r, y: r.y + NUDGE });
  else if (how === '+') setBox(grow(1.15, 1.15));
  else if (how === '-') setBox(grow(1 / 1.15, 1 / 1.15));
  else if (how === 'w') setBox(grow(1.15, 1));
  else if (how === 'n') setBox(grow(1 / 1.15, 1));
  sheetState();
}
function undoDraft(): void {
  const d = V.draft; if (!d) return;
  const was = d.undo.pop(); if (!was) return;
  d.box = was.box;
  if (was.person !== d.person) { d.person = was.person; if (picker) picker.set(was.person); }
  if (!d.box) { drawTags(); drawSheet(); } else { drawTags(); sheetState(); }
  say('Undone.');
}
function sheetError(text: string): void {
  const box = u.$('pv-sheet-err');
  if (!box) { V.err = text; return; }
  box.innerHTML = '<p>' + esc(text) + '</p>'; box.hidden = false; box.focus();
}
/* what the API answered becomes what the viewer shows, and the listing follows an administrator's change */
function applied(m: Media, a: PhotoView): void {
  const rec = st.M[m.id], was = rec ? (rec.people || []).join(' ') : '';
  V.changed.set(m.id, a.tags);
  if (!V.waiting) V.waiting = {};
  V.waiting[m.id] = a.pending;
  if (!rec) return;
  rec.people = a.tags.map((t) => t.person);
  /* the record changed on the server: what is asked for next is read afresh */
  if (rec.people.join(' ') !== was) store.invalidate();
}
function save(): void {
  const d = V.draft, m = cur(), btn = u.$('pv-save');
  if (!d || !d.box || !d.person || !btn) return;
  const person = d.person, replacing = d.replacing, before = tagsOf(m).find((t) => t.person === person.id) || null, label = u.$('pv-label', HTMLInputElement);
  const body: TagBody = { region: d.box };
  if (label) { const text = label.value.trim(); if (text || (before && before.label) || replacing) body.label = text || null; }
  u.busy(btn, true, 'Saving…');
  let sent = false;
  /* "This is someone else": the right person is named in this box, then the wrong name is taken off (for a member, two requests) */
  const job: Promise<TagAnswer> = d.moving ? photosApi.move(m.id, person.id, body)
    : replacing ? photosApi.add(m.id, person.id, body).then((a) => { applied(m, a); sent = true; return photosApi.remove(m.id, replacing); })
      : photosApi.add(m.id, person.id, body);
  job.then((a: TagAnswer) => {
    applied(m, a); addRecent(person.id);
    V.done = replacing ? null : { mediaId: m.id, personId: person.id, before, suggestionId: a.applied ? null : a.suggestionId || null, removed: false };
    V.msg = !a.applied ? 'Thank you. An administrator will check ' + (replacing ? 'the change' : 'it') + ', and then the family will see it.'
      : d.moving ? 'Moved. The box of ' + person.name + ' is in its new place.' : replacing ? 'Saved. This box now names ' + person.name + '.' : 'Saved. Everyone in the family can now see that this is ' + person.name + '.';
    stopTagging();
    const flash = u.$('pv-flash'); if (flash) flash.scrollIntoView({ block: 'nearest' });
    say(V.msg);
  }, (e: StoreError) => {
    if (sent) {
      /* the right name went in; only taking the wrong one off failed */
      V.done = null; V.msg = ''; V.err = person.name + ' was named in the box, but the old name could not be taken off: ' + e.message;
      stopTagging(); say(V.err); return;
    }
    u.busy(btn, false); sheetState();
    sheetError(e.message);
  });
}
/* takes back what was just saved */
function undoDone(): void {
  const done = V.done, m = cur(), btn = u.$('pv-undo');
  if (!done || done.mediaId !== m.id || !btn) return;
  u.busy(btn, true, 'Undoing…');
  const b = done.before;
  let job: Promise<PhotoView | null>;
  if (done.suggestionId) job = withdrawn(m, done.suggestionId).then(() => null);
  else if (done.removed && b) job = photosApi.add(m.id, done.personId, { region: b.region, label: b.label, order: b.order });
  else if (b) job = photosApi.move(m.id, done.personId, { region: b.region, label: b.label });
  else job = photosApi.remove(m.id, done.personId);
  job.then((a) => {
    if (a) applied(m, a);
    V.done = null; V.msg = 'Undone.'; V.err = '';
    redraw(); say('Undone.');
  }, (e: StoreError) => { V.done = null; V.msg = ''; V.err = e.message; redraw(); });
}
/* a member takes back a tag that still waits: it is no longer listed as waiting */
function withdrawn(m: Media, suggestionId: string): Promise<void> {
  const gone = (): void => { if (V.waiting && V.waiting[m.id]) V.waiting[m.id] = V.waiting[m.id].filter((w) => w.id !== suggestionId); };
  return photosApi.withdraw(m.id, suggestionId).then(gone, (e: StoreError) => {
    /* decided, or withdrawn elsewhere, in the meantime: it does not wait any more either way */
    if (e.status === 404 || e.code === 'already_decided') { gone(); throw Object.assign(new Error('That tag is no longer waiting: an administrator has decided it, or it was withdrawn already.'), { status: e.status, code: e.code }); }
    throw e;
  });
}
function removeTag(personId: string): void {
  const m = cur(), p = st.P[personId], before = tagsOf(m).find((t) => t.person === personId) || null, admin = isAdmin();
  if (!p) return;
  /* an administrator's removal applies at once, and may say why (kept with the change); a member's is a request and takes no reason */
  const why = admin ? '<div class="field"><label for="pv-reason">Why <span class="opt">(optional)</span></label><input id="pv-reason" type="text" maxlength="500" autocomplete="off"></div>' : '';
  u.ask(admin
    ? { title: 'Remove this name?', body: '<p><b>' + esc(p.name) + '</b> will no longer be named on this picture, and the picture leaves their profile. The picture itself stays. You can name them again at any time.</p>' + why, ok: 'Remove the name', danger: true }
    : { title: 'Ask to remove this name?', body: '<p>An administrator will be asked to take <b>' + esc(p.name) + '</b> off this picture. Until then nothing changes, and you can withdraw the request.</p>', ok: 'Ask to remove it' }).then((yes) => {
    if (!yes || !V.open || cur().id !== m.id) return;
    const input = u.$('pv-reason', HTMLInputElement), reason = input ? input.value.replace(/[<>]/g, '').trim() : '';
    photosApi.remove(m.id, personId, reason).then((a) => {
      applied(m, a);
      V.hot = null;
      V.done = a.applied && before ? { mediaId: m.id, personId, before, suggestionId: null, removed: true } : null;
      V.msg = a.applied ? 'Removed. ' + p.name + ' is no longer named on this picture.' : 'Thank you. An administrator will check it before the name comes off.'; V.err = '';
      redraw(); say(V.msg);
    }, (e: StoreError) => { V.err = e.message; V.msg = ''; redraw(); });
  });
}
/* an administrator decides a request that waits, here on the picture; the picture is then read again */
/* Turning a request down needs a reason, which the person who sent it is told: the button opens a short box for it. */
function askWhy(btn: HTMLElement): void {
  const id = btn.dataset.reject || '';
  if (!id) return;
  const had = btn.parentElement ? btn.parentElement.querySelector<HTMLInputElement>('.pv-why input') : null;
  if (had) { had.focus(); return; }
  const box = document.createElement('span');
  box.className = 'pv-why';
  box.innerHTML = '<label for="pv-why-i">Why is it not right? <span class="note">They are told.</span></label><input id="pv-why-i" type="text" maxlength="300" autocomplete="off"><button type="button" class="btn small">Turn it down</button>';
  btn.after(box);
  const inp = box.querySelector('input') as HTMLInputElement, go = box.querySelector('button') as HTMLButtonElement;
  const send = (): void => {
    const why = inp.value.trim();
    if (why.length < 3) { inp.setAttribute('aria-invalid', 'true'); inp.focus(); return; }
    decide(id, 'reject', go, why);
  };
  go.addEventListener('click', (e) => { e.stopPropagation(); send(); });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  inp.focus();
}
function decide(suggestionId: string, decision: 'approve' | 'reject', btn: HTMLElement, note?: string): void {
  const m = cur();
  u.busy(btn, true, decision === 'approve' ? 'Approving…' : 'Turning down…');
  photosApi.decide(suggestionId, decision, note).then(() => photosApi.view(m.id)).then((a) => {
    applied(m, a);
    if (V.marked) V.marked[m.id] = a.tags.filter((t) => t.region || t.label || t.order != null);
    V.hot = null;
    V.msg = decision === 'approve' ? 'Approved. Everyone in the family can now see it.' : 'Turned down. Nothing on the picture changes.'; V.err = '';
    redraw(); say(V.msg);
    const flash = u.$('pv-flash'); if (flash) flash.scrollIntoView({ block: 'nearest' });
  }, (e: StoreError) => {
    if (e.code === 'already_decided' && V.waiting && V.waiting[m.id]) V.waiting[m.id] = V.waiting[m.id].filter((w) => w.id !== suggestionId);
    V.err = e.message; V.msg = ''; redraw();
  });
}

/* ---------- the viewer's buttons ---------- */
u.el('pv-close').addEventListener('click', closeViewer);
/* previous and next: beside the picture on a wide screen, in the bar on a narrow one */
DLG.addEventListener('click', (e) => { const b = u.hit(e, '[data-step]'); if (b) step(Number(b.dataset.step) || 1); });
u.el('pv-zin').addEventListener('click', () => { zoomBy(1.5); });
u.el('pv-zout').addEventListener('click', () => { zoomBy(1 / 1.5); });
NAMES.addEventListener('click', () => { setShow(!V.show); });
/* what the list beside the picture and the card of a chosen box can do; true when the click was one of them */
function act(e: Event): boolean {
  const m = cur(), find = u.hit(e, '[data-find]'), point = u.hit(e, '[data-point]'), move = u.hit(e, '[data-move]'), other = u.hit(e, '[data-else]'), remove = u.hit(e, '[data-remove]'), wd = u.hit(e, '[data-withdraw]');
  const yes = u.hit(e, '[data-approve]'), no = u.hit(e, '[data-reject]');
  const mark = (id: string | undefined): Mark | undefined => layout(m).all.find((k) => !k.wait && k.person === id);
  if (find) { const key = find.dataset.find || null; select(key === V.hot ? null : key, 'list'); }
  else if (point) startTagging({ person: point.dataset.point });
  else if (move) { const k = mark(move.dataset.move); if (k) startTagging({ moving: k }); }
  else if (other) { const k = mark(other.dataset.else); if (k) startTagging({ replacing: k }); }
  else if (remove) removeTag(remove.dataset.remove || '');
  else if (yes) decide(yes.dataset.approve || '', 'approve', yes);
  else if (no) askWhy(no);
  else if (wd) {
    u.busy(wd, true, 'Withdrawing…');
    withdrawn(m, wd.dataset.withdraw || '').then(() => { V.hot = null; V.msg = 'Withdrawn. Nobody will be asked about it now.'; V.err = ''; V.done = null; redraw(); const b = u.$('pv-tag'); if (b) b.focus({ preventScroll: true }); say(V.msg); }, (x: StoreError) => { V.hot = null; V.err = x.message; V.msg = ''; V.done = null; redraw(); });
  }
  else return false;
  return true;
}
INFO.addEventListener('click', (e) => {
  if (act(e)) return;
  if (u.hit(e, '#pv-tag')) startTagging();
  else if (u.hit(e, '#pv-undo')) undoDone();
  else if (u.hit(e, '#pv-link')) copyLink();
});
CARD.addEventListener('click', (e) => {
  if (u.hit(e, '[data-card-x]')) { const key = V.hot; select(null, 'picture'); refocus(key); return; }
  act(e);
});
/* back to the box whose card was closed */
function refocus(key: string | null): void { const b = key ? TAGS.querySelector<HTMLElement>('[data-tag="' + CSS.escape(key) + '"]') : null; if (b) b.focus({ preventScroll: true }); }
function copyLink(): void {
  const href = new URL(nav.href('photo-' + enc(cur().id)), location.href).href, btn = u.el('pv-link'), row = u.el('pv-addr'), input = u.el('pv-addr-in', HTMLInputElement);
  input.value = href;
  const shown = (): void => { row.hidden = false; input.focus(); input.select(); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(href).then(() => { btn.textContent = 'Link copied'; say('Link copied.'); }, shown); else shown();
}
SHEET.addEventListener('click', (e) => {
  const t = u.hit(e, '[data-t]'), n = u.hit(e, '[data-n]'), q = u.hit(e, '[data-q]'), d = V.draft;
  if (!d) return;
  if (n) nudge(n.dataset.n || '');
  else if (q) { const p = st.P[q.dataset.q || '']; if (p && picker) { remember(); d.person = p; picker.set(p); sheetState(); const s = u.$('pv-save'); if (s) s.focus({ preventScroll: true }); } }
  else if (t && t.dataset.t === 'cancel') stopTagging();
  else if (t && t.dataset.t === 'undo') undoDraft();
  else if (t && t.dataset.t === 'save') save();
  else if (t && t.dataset.t === 'middle') { remember(); setBox(defaultBox(0.5, 0.5)); drawSheet(); const b = u.$('pv-box'); if (b) b.focus({ preventScroll: true }); }
});
/* phones: while a name is being typed the sheet is only the search box, so the picture and the matches fit above the keys */
function searching(on: boolean): void { if (SHEET.classList.contains('searching') === on) return; SHEET.classList.toggle('searching', on); DLG.classList.toggle('searching', on); fit(); }
SHEET.addEventListener('focusin', (e) => { searching(e.target instanceof HTMLInputElement && e.target.id === 'pv-who'); });
SHEET.addEventListener('focusout', () => { setTimeout(() => { if (!(document.activeElement instanceof HTMLInputElement && document.activeElement.id === 'pv-who')) searching(false); }, 0); });
SHEET.addEventListener('input', (e) => { if (e.target instanceof HTMLInputElement && e.target.id === 'pv-who') SHEET.classList.toggle('typed', !!e.target.value.trim()); });

/* ---------- keys ---------- */
function typing(t: EventTarget | null): boolean { return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement; }
/* Escape: out of the tagging first, then the card of a chosen box, then out of the viewer */
function escape(): void { if (V.draft) stopTagging(); else if (V.hot) { const key = V.hot; select(null, 'picture'); refocus(key); } else closeViewer(); }
let escapedAt = 0;
/* what Tab can reach in the viewer now, in order */
function stops(): HTMLElement[] {
  return Array.from(DLG.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]')).filter((n) => !n.hasAttribute('disabled') && n.offsetParent !== null && getComputedStyle(n).visibility !== 'hidden');
}
/* On the document, in the capture phase: the keys work wherever the focus has got to while the viewer is open
   (but not in a question asked on top of it), and the search box's list of matches is still open when Escape is read. */
document.addEventListener('keydown', (e) => {
  if (!V.open || (e.target instanceof Node && !DLG.contains(e.target) && e.target !== document.body)) return;
  const d = V.draft, onBox = e.target instanceof HTMLElement && e.target.id === 'pv-box';
  /* Tab goes round inside the viewer */
  if (e.key === 'Tab') {
    const f = stops(), i = f.findIndex((n) => n === document.activeElement);
    if (!f.length) return;
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && (i < 0 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    return;
  }
  if (e.key === 'Escape') {
    /* handled here, so the browser's own closing of a dialog never takes two layers at once */
    e.preventDefault(); escapedAt = Date.now();
    /* in the search box Escape first closes its list of matches (the box's own doing) */
    if (!(e.target instanceof HTMLInputElement && e.target.getAttribute('aria-expanded') === 'true')) escape();
    return;
  }
  if (onBox && d && d.box && /^Arrow/.test(e.key)) {
    e.preventDefault();
    const r = d.box, dx = e.key === 'ArrowLeft' ? -NUDGE : e.key === 'ArrowRight' ? NUDGE : 0, dy = e.key === 'ArrowUp' ? -NUDGE : e.key === 'ArrowDown' ? NUDGE : 0;
    remember();
    setBox(e.shiftKey ? { x: r.x, y: r.y, w: r.w + dx, h: r.h + dy } : { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }, true);
    sheetState();
    return;
  }
  if (typing(e.target) || d) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  else if (e.key === '+' || e.key === '=') zoomBy(1.5);
  else if (e.key === '-') zoomBy(1 / 1.5);
}, true);
/* any other way a browser asks a dialog to close (a phone's Back gesture) */
DLG.addEventListener('cancel', (e) => { e.preventDefault(); if (Date.now() - escapedAt > 200) escape(); });
new ResizeObserver(() => { if (V.open) fit(); }).observe(STAGE);

/* ================= routes ================= */
addRoute({ match: 'photos', view: () => { photosPage(); }, nav: 'photos', static: true });
addRoute({ match: /^photos-of-(.+)$/, view: (_n, hit) => { photosPage(hit ? decodeURIComponent(hit[1]) : null); }, nav: 'photos', static: true });
addRoute({ match: 'gallery', view: () => { nav.go('photos', { replace: true }); }, nav: 'photos', static: true });
/* one picture's own address: the viewer over the Photos page, moving through every picture of the record */
addRoute({
  match: /^photo-(.+)$/, nav: 'photos', static: true,
  view: (_n, hit) => {
    const id = hit ? decodeURIComponent(hit[1]) : '', m = st.M[id];
    photosPage();
    if (!m) { u.el('ph-n').textContent = 'That picture is not in the record. It may have been removed.'; nav.set('photos', { state: null }); return; }
    const all = st.media.filter((x) => !x.hidden || x.id === id);
    openViewer(all, all.indexOf(m), true);
  },
});

