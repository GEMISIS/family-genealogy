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
import { enc, store } from './store.ts';
import { photosApi, tagsIn } from './photos-api.ts';
import type { PendingTag, PhotoTag, PhotoView, Region, TagAnswer, TagBody } from './photos-api.ts';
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
    const all = u.$('ph-all'); if (all) all.addEventListener('click', () => { F.kind = ''; F.anc = false; F.shown = PAGE; if (who) location.hash = '#photos'; else photosPage(); });
    u.main.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.kind || '') === F.kind)); });
    u.main.querySelectorAll<HTMLElement>('[data-anc]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.anc === '1') === (!!anc))); });
    u.el('ph-start').hidden = !anc;
  }
  u.picker(u.el('ph-pick'), {
    id: 'ph-of', label: 'Pictures of one person', placeholder: 'Type a name', value: who,
    onChange: (p) => { F.shown = PAGE; location.hash = p ? '#photos-of-' + enc(p.id) : '#photos'; },
  });
  u.main.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.addEventListener('click', () => { F.kind = b.dataset.kind || ''; F.shown = PAGE; draw(); }); });
  u.main.querySelectorAll<HTMLElement>('[data-anc]').forEach((b) => {
    b.addEventListener('click', () => { F.anc = b.dataset.anc === '1'; F.shown = PAGE; if (who) location.hash = '#photos'; else draw(); });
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
  '<button type="button" class="pv-b pv-x" id="pv-close">Close</button></div>' +
  '<div class="pv-stage" id="pv-stage"><div class="pv-canvas" id="pv-canvas"><img id="pv-img" alt="" draggable="false"><div class="pv-tags" id="pv-tags"></div></div>' +
  '<button type="button" class="pv-b pv-nav pv-prev" data-step="-1" aria-label="Previous picture">‹</button><button type="button" class="pv-b pv-nav pv-next" data-step="1" aria-label="Next picture">›</button></div>' +
  '<div class="pv-side" id="pv-side"><div class="pv-info" id="pv-info"></div><div class="pv-sheet" id="pv-sheet" hidden></div></div>' +
  '<p class="sr" id="pv-live" role="status"></p>';
document.body.appendChild(DLG);
const STAGE = u.el('pv-stage'), CANVAS = u.el('pv-canvas'), IMG = u.el('pv-img', HTMLImageElement), TAGS = u.el('pv-tags'), INFO = u.el('pv-info'), SHEET = u.el('pv-sheet');

/** A tag being made or moved. */
interface Draft {
  /** where the box is; null until the member has tapped or dragged */
  box: Region | null;
  person: PersonLine | null;
  /** an administrator moving this person's tag: the person is fixed */
  moving: string | null;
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
  /** "Show who is who" stays on from picture to picture */
  show: boolean; hot: string | null;
  /** the online site: the marks of every picture and the tags that wait, by picture (null until they are read) */
  marked: Record<string, PhotoTag[]> | null; waiting: Record<string, PendingTag[]> | null;
  /** the people of a picture as the answer to a change gave them */
  changed: Map<string, PhotoTag[]>;
  /** goes up each time the viewer opens: what was asked for an earlier opening is dropped */
  read: number;
  draft: Draft | null; done: Done | null; msg: string; err: string;
} = { list: [], i: 0, open: false, back: null, pushed: false, routed: false, under: '', z: 1, tx: 0, ty: 0, fw: 0, fh: 0, left: 0, top: 0, show: false, hot: null, marked: null, waiting: null, changed: new Map(), read: 0, draft: null, done: null, msg: '', err: '' };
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
/** The people marked on a picture in reading order, and those who are in it without a mark. */
interface WhoIsWho {
  /** faces: rows from the back (top) to the front, each left to right; names on a stone: one list from the top */
  rows: PhotoTag[][];
  rest: PhotoTag[];
}
function whoIsWho(tags: PhotoTag[], paper: boolean): WhoIsWho {
  const placed = tags.filter((t) => t.region), rest = tags.filter((t) => !t.region);
  const cx = (t: PhotoTag): number => (t.region ? t.region.x + t.region.w / 2 : 0), cy = (t: PhotoTag): number => (t.region ? t.region.y + t.region.h / 2 : 0);
  rest.sort((a, b) => (a.order == null ? 1e6 : a.order) - (b.order == null ? 1e6 : b.order));
  if (!placed.length) return { rows: [], rest };
  if (paper) return { rows: [placed.sort((a, b) => cy(a) - cy(b) || cx(a) - cx(b))], rest };
  /* somebody has numbered every one of them from the left: that stands */
  if (placed.every((t) => t.order != null)) return { rows: [placed.sort((a, b) => (a.order || 0) - (b.order || 0))], rest };
  /* otherwise by where they are: a new row starts where the faces sit clearly lower than the row above */
  const heights = placed.map((t) => (t.region ? t.region.h : 0)).sort((a, b) => a - b), step = heights[Math.floor(heights.length / 2)] * 0.9;
  const byY = placed.slice().sort((a, b) => cy(a) - cy(b));
  let rows: PhotoTag[][] = [];
  byY.forEach((t) => {
    const row = rows[rows.length - 1];
    if (row && cy(t) - row.reduce((s, x) => s + cy(x), 0) / row.length <= step) row.push(t); else rows.push([t]);
  });
  /* one person standing apart is not a row */
  if (rows.some((r) => r.length < 2)) rows = [placed];
  rows.forEach((r) => { r.sort((a, b) => cx(a) - cx(b) || cy(a) - cy(b)); });
  return { rows, rest };
}
function rowName(i: number, n: number): string {
  if (n < 2) return 'Left to right';
  const which = i === 0 ? 'Back row' : i === n - 1 ? 'Front row' : n === 3 ? 'Middle row' : 'Row ' + (i + 1);
  return which + ', left to right';
}
function rightsWords(r: string): string { return /^[a-z0-9]+(-[a-z0-9]+)+$/.test(r) ? r.charAt(0).toUpperCase() + r.slice(1).replace(/-/g, ' ') : r; }
function link(p: PersonLine): string { return '<a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a>'; }
function isAdmin(): boolean { return !!(st.api && st.user && st.user.isAdmin); }

/* ---------- drawing ---------- */
function drawInfo(): void {
  const m = cur(), rec = inRecord(m), tags = tagsOf(m), paper = isPaper(m), who = whoIsWho(tags, paper), admin = isAdmin();
  const people = tags.map((t) => st.P[t.person]).filter(known), place = (st.M[m.id] || m).place || '', page = u.safeUrl(m.page_url);
  const waiting = pendingOf(m), mine = waiting.filter((w) => w.mine), others = waiting.filter((w) => !w.mine);
  let n = 0;
  const marked = who.rows.length ? '<section class="pv-who"><div class="pv-who-h"><h3>' + (paper ? 'The names on it' : 'Who is who') + '</h3>' +
    '<button type="button" class="btn quiet pv-toggle" id="pv-show" aria-pressed="' + V.show + '">Show ' + (paper ? 'the names' : 'who is who') + '</button></div>' +
    who.rows.map((row, i) => '<p class="pv-row-l">' + (paper ? 'From the top' : rowName(i, who.rows.length)) + '</p><ol class="pv-who-list" start="' + (n + 1) + '">' + row.map((t) => {
      const p = st.P[t.person]; n++;
      return '<li><button type="button" class="pv-name' + (V.hot === t.person ? ' hot' : '') + '" data-who="' + esc(t.person) + '" aria-pressed="' + (V.hot === t.person) + '"><span class="pv-num" aria-hidden="true">' + n + '</span><span class="pv-nm">' + esc(p.name) + (t.label ? '<small>Written there: ' + esc(t.label) + '</small>' : u.when(p) ? '<small>' + esc(u.when(p)) + '</small>' : '') + '</span></button>' +
        (admin && rec ? '<span class="pv-adm"><button type="button" class="btn quiet small" data-move="' + esc(t.person) + '">Move</button><button type="button" class="btn quiet small" data-remove="' + esc(t.person) + '">Remove</button></span>' : '') + '</li>';
    }).join('') + '</ol>').join('') +
    (who.rest.length ? '<p class="pv-rest"><b>Also in this picture:</b> ' + who.rest.map((t) => link(st.P[t.person])).join(', ') + ' (not marked on it yet)</p>' : '') + '</section>' : '';
  /* an administrator may take a name off the picture: those marked on it from their line of the list, the others from here */
  const loose = admin && rec ? (who.rows.length ? who.rest : tags) : [];
  const unmarked = loose.length ? '<details class="pv-fix"><summary>Take a name off this picture</summary><p class="pv-adm">' + loose.map((t) => '<button type="button" class="btn quiet small" data-remove="' + esc(t.person) + '">Remove ' + esc(st.P[t.person].name) + '</button>').join('') + '</p></details>' : '';
  const pend = (list: PendingTag[], own: boolean): string => list.map((w) => {
    const p = w.person ? st.P[w.person] : undefined, name = p ? p.name : 'Someone';
    const what = w.op === 'remove' ? 'Remove the tag of ' + name : w.op === 'move' ? 'Move the tag of ' + name : name;
    return '<li><span>' + esc(what) + '<small>' + (own ? 'Waiting for an administrator' : 'A member’s tag, waiting for you') + '</small></span>' + (own ? '<button type="button" class="btn quiet small" data-withdraw="' + esc(w.id) + '">Withdraw<span class="sr"> your tag of ' + esc(name) + '</span></button>' : '') + '</li>';
  }).join('');
  INFO.innerHTML =
    (V.msg ? '<p class="flash pv-flash" id="pv-flash">' + esc(V.msg) + (V.done ? ' <button type="button" class="btn quiet small" id="pv-undo">Undo</button>' : '') + '</p>' : '') +
    (V.err ? '<div class="form-err pv-err" role="alert"><p>' + esc(V.err) + '</p></div>' : '') +
    '<h2 class="pv-cap" id="pv-cap">' + esc(m.caption || 'A picture without a caption') + '</h2>' +
    (m.year || place ? '<p class="pv-meta">' + [m.year ? esc(m.year) : '', place ? '<span class="pv-place">Taken in ' + esc(place) + '</span>' : ''].filter(Boolean).join(' · ') + '</p>' : '') +
    (people.length ? '<p class="pv-people"><b>In this picture:</b> ' + people.map(link).join(', ') + '</p>' : rec ? '<p class="pv-people pv-nobody">Nobody is named in this picture yet.</p>' : '') +
    marked + unmarked +
    (mine.length ? '<section class="pv-pending"><h3>Your tags</h3><ul>' + pend(mine, true) + '</ul></section>' : '') +
    (others.length ? '<section class="pv-pending"><h3>Tags to check</h3><ul>' + pend(others, false) + '</ul><p><a class="btn quiet small" href="#admin">Open the admin pages to check them</a></p></section>' : '') +
    (st.api && rec ? '<div class="pv-act"><button type="button" class="btn" id="pv-tag">Tag someone</button><p class="hint">' + (paper ? 'Mark each name on it and say whose it is. ' : 'Mark a face and say who it is. ') + 'Tags are added by people in the family, never guessed by a computer.</p></div>' : '') +
    '<dl class="pv-facts">' + (m.credit ? '<div><dt>Credit</dt><dd>' + esc(m.credit) + '</dd></div>' : '') + (m.rights ? '<div><dt>Rights</dt><dd>' + esc(rightsWords(m.rights)) + '</dd></div>' : '') + '</dl>' +
    '<p class="pv-links">' + (page ? '<a class="btn quiet" href="' + esc(page) + '" target="_blank" rel="noopener">See where it came from</a>' : '') +
    (rec ? '<button type="button" class="btn quiet" id="pv-link">Copy a link to this picture</button>' : '') + '</p>' +
    (rec ? '<p class="pv-addr" id="pv-addr" hidden><label for="pv-addr-in">The link to this picture</label><input id="pv-addr-in" type="text" readonly></p>' : '');
}
/* the outlines, in the same numbering as the list */
function drawTags(): void {
  const m = cur(), paper = isPaper(m), who = whoIsWho(tagsOf(m), paper), d = V.draft;
  let n = 0, html = '';
  who.rows.forEach((row) => {
    /* neighbours that stand close have their names by turns under and over the outline, so the names do not collide */
    let up = false, before = -1;
    row.forEach((t) => {
      const r = t.region, p = st.P[t.person]; n++;
      if (!r || (d && d.moving === t.person)) return;
      const mid = r.x + r.w / 2;
      up = !paper && before >= 0 && mid - before < 0.3 ? !up : false;
      before = mid;
      html += '<button type="button" class="pv-tag' + (V.hot === t.person ? ' hot' : '') + (paper ? ' paper' : '') + (up || r.y + r.h > 0.86 ? ' up' : '') + (r.x + r.w / 2 < 0.2 ? ' l' : r.x + r.w / 2 > 0.8 ? ' r' : '') + '" data-tag="' + esc(t.person) + '" style="' + box(r) + '" aria-label="' + esc(p.name) + ', number ' + n + ' in the list" aria-pressed="' + (V.hot === t.person) + '"><span class="pv-tag-n" aria-hidden="true">' + n + '</span><span class="pv-tag-l">' + esc(p.name) + '</span></button>';
    });
  });
  /* a member's own tags that wait (and, for an administrator, everyone's): dashed */
  pendingOf(m).forEach((w) => {
    const p = w.person ? st.P[w.person] : undefined;
    if (!w.region || !p || w.op === 'remove') return;
    html += '<span class="pv-tag waiting" style="' + box(w.region) + '"><span class="pv-tag-l">' + esc(p.name) + ' (waiting)</span></span>';
  });
  if (d && d.box) html += '<div class="pv-box" id="pv-box" tabindex="0" role="group" aria-label="The box you are placing. Arrow keys move it; Shift and an arrow key make it bigger or smaller." style="' + box(d.box) + '"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i></div>';
  TAGS.innerHTML = html;
  DLG.classList.toggle('show', V.show);
  DLG.classList.toggle('tagging', !!d);
}
function pct(x: number): string { return (x * 100).toFixed(3) + '%'; }
function box(r: Region): string { return 'left:' + pct(r.x) + ';top:' + pct(r.y) + ';width:' + pct(r.w) + ';height:' + pct(r.h); }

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
}
/* zoom to z, keeping the point (px, py) of the stage where it is */
function zoomAt(px: number, py: number, z: number): void {
  const to = clamp(z, 1, ZMAX), cx = (px - V.left - V.tx) / V.z, cy = (py - V.top - V.ty) / V.z;
  V.z = to; V.tx = px - V.left - cx * to; V.ty = py - V.top - cy * to;
  place();
}
function zoomBy(f: number): void { zoomAt(STAGE.clientWidth / 2, STAGE.clientHeight / 2, V.z * f); }
/* a point of the stage as fractions of the picture */
function at(px: number, py: number): { x: number; y: number } { return { x: (px - V.left - V.tx) / (V.z * V.fw), y: (py - V.top - V.ty) / (V.z * V.fh) }; }
function stagePoint(e: { clientX: number; clientY: number }): { x: number; y: number } { const r = STAGE.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

/* ---------- one picture ---------- */
function draw(): void {
  const m = cur(), n = V.list.length;
  V.z = 1; V.tx = V.ty = 0; V.hot = null;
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
let swallow = false;
function address(): void {
  const m = cur();
  if (!inRecord(m)) return;
  const to = '#photo-' + enc(m.id);
  if (V.routed || V.pushed) history.replaceState(history.state, '', to);
  else { V.under = location.hash; history.pushState({ fhPhoto: 1 }, '', to); V.pushed = true; }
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
  if (pushed) { swallow = true; setTimeout(() => { swallow = false; }, 800); history.back(); }
  else if (routed) history.replaceState(null, '', '#photos');
}
v.lightbox = (list, i) => { openViewer(list, i); };
v.closeLightbox = () => { V.pushed = V.routed = false; shut(); };
/* The address changed while the viewer is open. Back (the phone's or the browser's) returns to the page the
   viewer was opened over: close the viewer and leave that page as it is, so the router is not asked to draw it
   again. Any other address is somewhere new (a person's name in the viewer was chosen, a link was followed):
   close the viewer and let the router go there. Browsers fire popstate for a followed #link as well as for
   Back, so the two are told apart by where the address now points; swallowing both left the old page showing
   under the new address until the page was reloaded. */
window.addEventListener('popstate', () => {
  if (!V.open || !V.pushed || /^#photo-/.test(location.hash)) return;
  const back = location.hash === V.under;
  V.pushed = false; shut();
  if (back) { swallow = true; setTimeout(() => { swallow = false; }, 800); }
});
/* this module loads before the router, so this listener runs before the router's */
window.addEventListener('hashchange', (e) => { if (swallow) { swallow = false; e.stopImmediatePropagation(); } });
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

/* ---------- who is who: show, and point one out ---------- */
function setShow(on: boolean): void {
  V.show = on; if (!on) V.hot = null;
  try { localStorage.setItem('fh-who', on ? '1' : '0'); } catch (e) { }
  redraw();
}
/* marks one person's outline and their line in the list (again: unmarks) */
function point(personId: string, from: 'list' | 'picture'): void {
  V.hot = V.hot === personId ? null : personId;
  redraw();
  const p = st.P[personId];
  if (V.hot && p) say(p.name + ' is marked on the picture.');
  const sel = from === 'list' ? '[data-who="' : '[data-tag="';
  const again = (from === 'list' ? INFO : TAGS).querySelector<HTMLElement>(sel + CSS.escape(personId) + '"]');
  if (again) again.focus({ preventScroll: true });
  if (from === 'picture' && V.hot) { const line = INFO.querySelector<HTMLElement>('[data-who="' + CSS.escape(personId) + '"]'); if (line) line.scrollIntoView({ block: 'nearest' }); }
}
function tagAt(f: { x: number; y: number }): PhotoTag | null {
  const hits = tagsOf(cur()).filter((t) => t.region && f.x >= t.region.x && f.x <= t.region.x + t.region.w && f.y >= t.region.y && f.y <= t.region.y + t.region.h);
  /* the smallest box under the finger: a face inside a larger mark */
  hits.sort((a, b) => (a.region ? a.region.w * a.region.h : 0) - (b.region ? b.region.w * b.region.h : 0));
  return hits[0] || null;
}

/* ---------- touch, mouse and pen on the picture ---------- */
type Gesture =
  | { t: 'pan'; x: number; y: number; tx: number; ty: number; moved: boolean }
  | { t: 'pinch'; d: number; z: number }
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
  if (u.hit(e, '.pv-nav') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const p = stagePoint(e), d = V.draft;
  pts.set(e.pointerId, p);
  try { STAGE.setPointerCapture(e.pointerId); } catch (x) { }
  if (pts.size === 2) { g = { t: 'pinch', d: spread().d, z: V.z }; return; }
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
  if (g.t === 'pinch') { if (pts.size === 2) { const s = spread(); zoomAt(s.x, s.y, g.z * s.d / g.d); } return; }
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
/* a tap on the picture: twice quickly zooms; once shows who is who, or points out the face under the finger */
function tap(p: { x: number; y: number }): void {
  const now = Date.now();
  clearTimeout(tapTimer);
  if (now - lastTap < 300) { lastTap = 0; zoomAt(p.x, p.y, V.z > 1.01 ? 1 : 2.5); return; }
  lastTap = now;
  tapTimer = setTimeout(() => {
    if (!V.open || V.draft) return;
    const f = at(p.x, p.y), t = f.x >= 0 && f.x <= 1 && f.y >= 0 && f.y <= 1 ? tagAt(f) : null;
    if (t) { if (!V.show) { V.show = true; V.hot = null; } point(t.person, 'picture'); }
    else if (tagsOf(cur()).some((x) => x.region)) setShow(!V.show);
  }, 280);
}
STAGE.addEventListener('wheel', (e) => { e.preventDefault(); const p = stagePoint(e); zoomAt(p.x, p.y, V.z * Math.exp(-e.deltaY * 0.002)); }, { passive: false });
/* an outline reached with the keyboard (a tap or a click is read from the picture, above) */
TAGS.addEventListener('click', (e) => { const b = u.hit(e, '[data-tag]'); if (b && e.detail === 0) point(b.dataset.tag || '', 'picture'); });

/* ================= tagging ================= */
const MIN = 0.02, NUDGE = 0.01;
function remember(): void { const d = V.draft; if (d) { d.undo.push({ box: d.box, person: d.person }); if (d.undo.length > 40) d.undo.shift(); } }
function tidy(r: Region): Region {
  const w = clamp(r.w, MIN, 1), h = clamp(r.h, MIN, 1), x = clamp(r.x, 0, 1 - w), y = clamp(r.y, 0, 1 - h);
  const round = (n: number): number => Math.round(n * 10000) / 10000;
  return { x: round(x), y: round(y), w: round(w), h: round(h) };
}
/* a face: a square of the picture's shorter side; a name on a stone: a wide strip. Centred where the finger was. */
function defaultBox(fx: number, fy: number): Region {
  const m = cur(), r = V.fw / (V.fh || 1) || ratio(m);
  const w = isPaper(m) ? 0.44 : 0.2 * Math.min(1, 1 / r), h = isPaper(m) ? 0.1 : 0.2 * Math.min(1, r);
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
function startTagging(moving?: PhotoTag): void {
  const m = cur();
  V.msg = ''; V.err = ''; V.done = null; V.hot = null;
  V.draft = { box: moving ? moving.region : null, person: moving ? st.P[moving.person] || null : null, moving: moving ? moving.person : null, undo: [] };
  INFO.hidden = true; SHEET.hidden = false;
  drawTags(); drawSheet(); fit();
  if (moving && moving.region) { const b = u.$('pv-box'); if (b) b.focus({ preventScroll: true }); }
  else { const h = u.$('pv-sheet-h'); if (h) h.focus({ preventScroll: true }); }
  say(isPaper(m) ? 'Tap the name on the picture.' : 'Tap the face in the picture.');
}
function stopTagging(): void {
  V.draft = null; picker = null; searching(false);
  SHEET.hidden = true; SHEET.innerHTML = ''; INFO.hidden = false;
  redraw(); fit();
  const b = u.$('pv-tag'); if (b) b.focus({ preventScroll: true });
}
function drawSheet(): void {
  const d = V.draft; if (!d) return;
  const m = cur(), paper = isPaper(m), admin = isAdmin();
  if (!d.box) {
    picker = null;
    SHEET.innerHTML = '<h3 class="pv-sheet-h" id="pv-sheet-h" tabindex="-1">' + (paper ? 'Tap the name on the picture' : 'Tap the face in the picture') + '</h3>' +
      '<p class="pv-say-step">' + (paper ? 'Tap one name on the stone or the page. You can also drag a box around it.' : 'Tap the middle of one person’s face. You can also drag a box around it.') + ' Next you say who it is.</p>' +
      '<p class="hint">Tags are added by people in the family, never guessed by a computer.</p>' +
      '<div class="actions pv-sheet-a"><button type="button" class="btn quiet" data-t="middle">Put a box in the middle</button><button type="button" class="btn quiet" data-t="cancel">Cancel</button></div>';
    return;
  }
  /* offered before any typing: the people already named on this picture but not marked, then recent picks */
  const tags = tagsOf(m), marked = new Set(tags.filter((t) => t.region).map((t) => t.person));
  const named = tags.filter((t) => !t.region).map((t) => t.person), quick = named.concat(recent().filter((id) => st.P[id] && named.indexOf(id) < 0 && !marked.has(id))).slice(0, 6);
  SHEET.innerHTML = '<h3 class="pv-sheet-h" id="pv-sheet-h" tabindex="-1">' + (d.moving ? 'Move the box' : paper ? 'Whose name is this?' : 'Who is this?') + '</h3>' +
    (d.moving ? '<p class="pv-say-step">Moving the tag of <b>' + esc(d.person ? d.person.name : '') + '</b>.</p>' : '<div class="field pv-pick" id="pv-pick"></div>' +
      (quick.length ? '<div class="pv-quick" id="pv-quick"><span class="pv-quick-l">' + (named.length ? 'Named on this picture, and recent' : 'Recent') + '</span>' + quick.map((id) => '<button type="button" class="pv-q" data-q="' + esc(id) + '">' + esc(st.P[id].name) + (u.when(st.P[id]) ? '<small>' + esc(u.when(st.P[id])) + '</small>' : '') + '</button>').join('') + '</div>' : '')) +
    (paper ? '<div class="field pv-written"><label for="pv-label">What is written there <span class="opt">(optional)</span></label><input id="pv-label" type="text" maxlength="120" autocomplete="off"></div>' : '') +
    '<div class="pv-adjust" role="group" aria-label="Adjust the box"><button type="button" data-n="l" aria-label="Move the box left">←</button><button type="button" data-n="u" aria-label="Move the box up">↑</button><button type="button" data-n="d" aria-label="Move the box down">↓</button><button type="button" data-n="r" aria-label="Move the box right">→</button>' +
    '<button type="button" data-n="-">Smaller</button><button type="button" data-n="+">Bigger</button><button type="button" data-n="n">Narrower</button><button type="button" data-n="w">Wider</button></div>' +
    '<p class="note pv-say">' + (admin ? 'Your tag shows to the family as soon as you save it.' : 'An administrator will check this before the family sees it.') + '</p>' +
    '<div class="form-err pv-sheet-err" id="pv-sheet-err" role="alert" tabindex="-1" hidden></div>' +
    '<div class="actions pv-sheet-a"><button type="button" class="btn" data-t="save" id="pv-save">Save</button><button type="button" class="btn quiet" data-t="undo" id="pv-undo-b">Undo</button><button type="button" class="btn quiet" data-t="cancel">Cancel</button></div>';
  const pick = u.$('pv-pick');
  picker = pick ? u.picker(pick, { id: 'pv-who', label: 'Find the person', placeholder: 'Type a name', value: d.person, onChange: (p) => { remember(); d.person = p; sheetState(); if (p) { const save = u.$('pv-save'); if (save) save.focus({ preventScroll: true }); } } }) : null;
  const label = u.$('pv-label', HTMLInputElement), had = d.moving ? tags.find((t) => t.person === d.moving) : undefined;
  if (label && had && had.label) label.value = had.label;
  sheetState();
}
/* what the sheet's buttons may do now */
function sheetState(): void {
  const d = V.draft; if (!d) return;
  const save = u.$('pv-save', HTMLButtonElement), undo = u.$('pv-undo-b', HTMLButtonElement);
  if (save) { save.disabled = !d.box || !d.person; save.textContent = d.person ? 'Save: this is ' + d.person.name : 'Save'; }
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
  const person = d.person, before = tagsOf(m).find((t) => t.person === person.id) || null, label = u.$('pv-label', HTMLInputElement);
  const body: TagBody = { region: d.box };
  if (label) { const text = label.value.trim(); if (text || (before && before.label)) body.label = text || null; }
  u.busy(btn, true, 'Saving…');
  (d.moving ? photosApi.move(m.id, person.id, body) : photosApi.add(m.id, person.id, body)).then((a: TagAnswer) => {
    applied(m, a); addRecent(person.id);
    V.done = { mediaId: m.id, personId: person.id, before, suggestionId: a.applied ? null : a.suggestionId || null, removed: false };
    V.msg = a.applied ? (d.moving ? 'Moved. ' : 'Saved. ') + person.name + ' is marked on this picture.' : 'Thank you. An administrator will check this before the family sees it.';
    if (a.applied) V.show = true;
    stopTagging();
    const flash = u.$('pv-flash'); if (flash) flash.scrollIntoView({ block: 'nearest' });
    say(V.msg);
  }, (e: StoreError) => {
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
  const m = cur(), p = st.P[personId], before = tagsOf(m).find((t) => t.person === personId) || null;
  if (!p) return;
  /* an administrator's removal applies at once, and may say why (kept with the change); a member's is a request and takes no reason */
  const why = isAdmin() ? '<div class="field"><label for="pv-reason">Why <span class="opt">(optional)</span></label><input id="pv-reason" type="text" maxlength="500" autocomplete="off"></div>' : '';
  u.ask({ title: 'Remove this tag?', body: '<p><b>' + esc(p.name) + '</b> will no longer be named on this picture, and the picture leaves their profile. The picture itself stays. You can tag them again at any time.</p>' + why, ok: 'Remove the tag', danger: true }).then((yes) => {
    if (!yes || !V.open || cur().id !== m.id) return;
    const input = u.$('pv-reason', HTMLInputElement), reason = input ? input.value.replace(/[<>]/g, '').trim() : '';
    photosApi.remove(m.id, personId, reason).then((a) => {
      applied(m, a);
      V.done = a.applied && before ? { mediaId: m.id, personId, before, suggestionId: null, removed: true } : null;
      V.msg = 'Removed. ' + p.name + ' is no longer named on this picture.'; V.err = '';
      redraw(); say(V.msg);
    }, (e: StoreError) => { V.err = e.message; V.msg = ''; redraw(); });
  });
}

/* ---------- the viewer's buttons ---------- */
u.el('pv-close').addEventListener('click', closeViewer);
/* previous and next: beside the picture on a wide screen, in the bar on a narrow one */
DLG.addEventListener('click', (e) => { const b = u.hit(e, '[data-step]'); if (b) step(Number(b.dataset.step) || 1); });
u.el('pv-zin').addEventListener('click', () => { zoomBy(1.5); });
u.el('pv-zout').addEventListener('click', () => { zoomBy(1 / 1.5); });
INFO.addEventListener('click', (e) => {
  const who = u.hit(e, '[data-who]'), move = u.hit(e, '[data-move]'), remove = u.hit(e, '[data-remove]'), wd = u.hit(e, '[data-withdraw]');
  if (who) { if (!V.show) { V.show = true; V.hot = null; try { localStorage.setItem('fh-who', '1'); } catch (x) { } } point(who.dataset.who || '', 'list'); }
  else if (move) { const t = tagsOf(cur()).find((x) => x.person === move.dataset.move); if (t) startTagging(t); }
  else if (remove) removeTag(remove.dataset.remove || '');
  else if (wd) {
    const m = cur();
    u.busy(wd, true, 'Withdrawing…');
    withdrawn(m, wd.dataset.withdraw || '').then(() => { V.msg = 'Withdrawn. The administrators will no longer be asked about that tag.'; V.err = ''; V.done = null; redraw(); const b = u.$('pv-tag'); if (b) b.focus({ preventScroll: true }); say(V.msg); }, (x: StoreError) => { V.err = x.message; V.msg = ''; V.done = null; redraw(); });
  }
  else if (u.hit(e, '#pv-show')) { setShow(!V.show); const b = u.$('pv-show'); if (b) b.focus({ preventScroll: true }); }
  else if (u.hit(e, '#pv-tag')) startTagging();
  else if (u.hit(e, '#pv-undo')) undoDone();
  else if (u.hit(e, '#pv-link')) copyLink();
});
function copyLink(): void {
  const href = location.href.replace(/#.*$/, '') + '#photo-' + enc(cur().id), btn = u.el('pv-link'), row = u.el('pv-addr'), input = u.el('pv-addr-in', HTMLInputElement);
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
/* Escape: out of the tagging first, then out of the viewer */
function escape(): void { if (V.draft) stopTagging(); else closeViewer(); }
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
addRoute({ match: 'gallery', view: () => { location.replace('#photos'); }, nav: 'photos', static: true });
/* one picture's own address: the viewer over the Photos page, moving through every picture of the record */
addRoute({
  match: /^photo-(.+)$/, nav: 'photos', static: true,
  view: (_n, hit) => {
    const id = hit ? decodeURIComponent(hit[1]) : '', m = st.M[id];
    photosPage();
    if (!m) { u.el('ph-n').textContent = 'That picture is not in the record. It may have been removed.'; history.replaceState(null, '', '#photos'); return; }
    const all = st.media.filter((x) => !x.hidden || x.id === id);
    openViewer(all, all.indexOf(m), true);
  },
});

