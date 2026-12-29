/* Pictures: the Photos page, a person's pictures on their profile, the viewer every picture opens in,
   and tagging by selection.

   - `#photos` (and `#photos-of-<person id>`): a calm grid in justified rows, with the filters a reader
     needs. `#photo-<media id>` is one picture's own address: it opens the viewer over the Photos page, so a
     picture can be linked inside the family. The old `#gallery` leads here.
   - The viewer replaces the lightbox (`v.lightbox`, `v.closeLightbox` keep their signatures): a full-screen
     dialog with the picture, what is known about it, the people in it as links, and "who is who" from the
     regions people have marked. Left and right move through the set it was opened with; pinch, double-tap,
     the wheel and two buttons zoom.
   - Tagging (the online site only): a member taps a face or drags a box, and "Who is this?" (personfield.ts)
     asks who it is: someone in the tree, or someone not in the tree yet with a short profile. An
     administrator's tag shows at once; a member's waits for an administrator, and until then the member can
     withdraw it. "This is someone else" is ONE request (the replace route). A member's requests that were
     turned down are listed under "Your requests" with the administrator's reason and "Try again".
     Nothing here, or anywhere else, detects or matches a face: a tag is always a person choosing a person.
     A tag has no kind: on a headstone, a document, a newspaper page or an object (the picture's own kind) the
     marks are names, on every other picture faces.
   - An administrator decides on the picture (the box's card, and "Tags to check" beside it, in the same words):
     Approve or "Not right" with a reason the member is told; for someone new, "Already in the tree? … tag this
     person instead", "Add <name> to the tree and tag them" (the namesake check passed only by an explicit second
     step), and "Edit before adding".
   - Pictures are asked for a page at a time (`GET /api/pictures`, picture-list.ts): the grid as the reader asks for
     more, the viewer as they come near the end of what is held, in both directions. Each comes with its marks, and
     the people named come with the page. Pictures another page opens the viewer with (a story's, a life's) are asked
     about by id when it opens. Nobody is named before the people of the picture are here; who is left out of a
     picture (someone hidden) is the server's doing. The tags that wait are read once each time the viewer is opened.

   A region is stored as fractions of the picture (photos-api.ts), and the outlines are positioned in per
   cent inside a box that has exactly the picture's size, so they stay on the same face at any width and
   at any zoom. */
import './ui.ts';
import './start.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { anyPage, approveFirst } from './hand.ts';
import { nav } from './nav.ts';
import { enc, store } from './store.ts';
import { held } from './people-cache.ts';
import { needPictures, photosApi, pictureAbsent, pictureOf, tagsIn } from './photos-api.ts';
import type { Candidate, DeclinedTag, NewPersonProposal, PendingTag, Photo, PhotoTag, PhotoView, PictureAsk, Region, TagAnswer, TagBody, TagDecision } from './photos-api.ts';
import { pictureList, wholeList } from './picture-list.ts';
import type { PictureList } from './picture-list.ts';
import { parentsLine, personDialog, personDialogOpen, proposedYears, relationWords } from './personfield.ts';
import type { PersonChoice, SendResult } from './personfield.ts';
import { candidateAlso, candidateIds, proposalProblem } from './person-match.ts';
import { isPaper, profileOrder } from './photo-kinds.ts';
import { placeCard, placeTabs, readingRows, toPicture, toScreen, whereWords } from './photo-geometry.ts';
import type { TabPlace } from './photo-geometry.ts';
import type { Media, PersonLine, StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** the Photos page (`n`: the page's turn, for `A.current`); `of`: only the pictures of this person */
    photos(n: number, of?: string | null): void;
    /** Asks for a person's pictures (their profile picture first, then by year) and draws the first twelve into `box`
        when they are here, each opening the viewer. Leaves `box` empty when there are none; what it holds already
        stays until then. `expected`: the pictures the page has reason to expect (the `media` of the person's answer):
        their room is kept in the box meanwhile, so that nothing below it moves, and for someone with none nothing is asked. Both modes. */
    personPictures(personId: string, box: HTMLElement, expected?: readonly Media[]): void;
    /** Opens the viewer on `list[i]`; left and right move through `list`. */
    lightbox(list: Media[], i: number): void;
    /** Shuts the viewer without touching the address (the router calls it before every page). */
    closeLightbox(): void;
  }
}

const esc = u.esc;
function known<T>(x: T | null | undefined): x is T { return x != null; }
/* someone who can be named now, or whom the server says nobody is */
function here(id: string): boolean { return !!held.P[id] || A.absent(id); }
function clamp(x: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, x)); }
function namesOf(m: Media): string[] { return (m.people || []).map((id) => st.P[id]).filter(known).map((p) => p.name); }
function listed(names: string[]): string { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]; }
/* the words that stand for a picture where it cannot be seen: its caption, else who is in it */
function altOf(m: Media): string { const n = namesOf(m); return m.caption || (n.length ? 'A picture of ' + listed(n) : 'A picture without a caption'); }
function ratio(m: Media): number { return m.w && m.h ? m.w / m.h : 1; }
/* ================= the grid ================= */
/* Justified rows without measuring: a tile grows and is sized in proportion to its picture's shape, so
   every tile of a row comes out the same height. Very wide and very tall pictures are cropped to a
   moderate shape in the grid (the viewer shows them whole). */
function shape(m: Media): string { return clamp(ratio(m), 0.66, 2.2).toFixed(3); }
function tile(m: Media): string {
  return '<button type="button" class="ph-tile" data-media="' + esc(m.id) + '" style="--ar:' + shape(m) + '"><img src="' + esc(u.img(m)) + '"' + (m.w && m.h ? ' width="' + esc(m.w) + '" height="' + esc(m.h) + '"' : '') + ' alt="' + esc(altOf(m)) + '" loading="lazy" decoding="async"></button>';
}
type Pictures = PictureList<Photo>;
function picturesAsked(ask: PictureAsk): Pictures { return pictureList<Photo>((o) => photosApi.pictures(ask, o)); }
/* The pictures of a list from `from` up to `to`, once they and the people named in them are here. → whether the list
   is still the one it was (picture-list.ts) */
function fetched(list: Pictures, from: number, to: number): Promise<boolean> {
  return list.load(from, to).then((same) => A.need(slice(list, from, to).flatMap((m) => m.people || [])).then(() => same));
}
function slice(list: Pictures, from: number, to: number): Photo[] {
  const out: Photo[] = [];
  for (let i = from; i < Math.min(to, list.total()); i++) { const m = list.at(i); if (m) out.push(m); }
  return out;
}
/* a click on a tile opens the viewer on that picture, within the list the grid shows the beginning of */
function wireGrid(grid: HTMLElement, list: () => Pictures | null): void {
  grid.addEventListener('click', (e) => {
    const b = u.hit(e, '[data-media]'), l = list();
    if (!b || !l) return;
    const id = b.dataset.media || '', i = l.indexOf(id), n = V.read;
    if (i >= 0) { openViewer(l, i); return; }
    /* the list was read again since the grid was drawn, and this picture is further on now */
    l.find(id, PAGE).then((at) => { if (at >= 0 && V.read === n && grid.isConnected) openViewer(l, at); }, () => { /* a second click asks again */ });
  });
}

/* ================= the Photos page ================= */
const PAGE = 60;
const KINDS: [string, string][] = [['', 'Everything'], ['portrait', 'Portraits'], ['group', 'Groups and families'], ['paper', 'Headstones and documents']];
/* kept while the record is open, so the page comes back as it was left */
const F: { kind: string; anc: boolean; shown: number } = { kind: '', anc: false, shown: PAGE };
function whoseAncestors(): string { return A.startIsMe() ? 'My ancestors' : A.firstName(A.start() || {}) + '’s ancestors'; }

/* the list last shown: coming back to the page asks for nothing while the record is the same */
let last: { key: string; mark: number; list: Pictures } | null = null;
nav.onChange(() => { if (st.api && !st.user) last = null; });
function gallery(ask: PictureAsk): Pictures {
  const start = A.start(), key = JSON.stringify([ask, ask.ancestors && [st.showLeads, start && start.id], st.user && st.user.sub]);
  if (!last || last.key !== key || last.mark !== held.mark() || last.list.rev() !== held.rev()) last = { key, mark: held.mark(), list: picturesAsked(ask) };
  return last.list;
}

/* → what to say above the pictures, when the address named one that is not in the record */
function photosPage(n: number, of?: string | null): (words: string) => void {
  const who = of && st.P[of] ? st.P[of] : null, start = A.start();
  if (who) F.anc = false;
  let list: Pictures | null = null, turn = 0, instead = '';
  u.show('<div class="wrap photos"><div class="page-h"><h1>Photos</h1><p>The family’s pictures: portraits, groups, headstones and documents. Open a picture to see who is in it.</p></div>' +
    '<div class="ph-filters"><div class="seg ph-seg" role="group" aria-label="Kind of picture">' + KINDS.map((k) => '<button type="button" data-kind="' + k[0] + '" aria-pressed="' + (k[0] === F.kind) + '">' + k[1] + '</button>').join('') + '</div>' +
    '<div class="ph-who">' + (start ? '<div class="seg ph-seg" role="group" aria-label="Whose pictures"><button type="button" data-anc="0">Everyone</button><button type="button" data-anc="1">' + esc(whoseAncestors()) + '</button></div>' : '') +
    '<div class="field ph-pick" id="ph-pick"></div></div>' +
    '<div class="ph-start" id="ph-start" hidden>' + A.startSwitcher() + '</div></div>' +
    '<p class="note ph-n" id="ph-n" role="status"></p><div class="ph-grid" id="ph-grid"></div><p class="ph-more" id="ph-more"></p></div>');
  const grid = u.el('ph-grid'), note = u.el('ph-n'), foot = u.el('ph-more');
  const anc = (): boolean => F.anc && !who;
  const mine = (k: number): boolean => k === turn && A.current(n) && grid.isConnected;
  const everything = (): void => { F.kind = ''; F.anc = false; F.shown = PAGE; if (who) nav.go('photos'); else photosPage(n); };
  /* the pictures the filters ask for: what is there stays until they are here (or the indicator does) */
  function draw(): void {
    const k = ++turn, l = gallery({ person: who && who.id, ancestors: anc(), kind: F.kind }), to = F.shown;
    u.main.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.kind || '') === F.kind)); });
    u.main.querySelectorAll<HTMLElement>('[data-anc]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.anc === '1') === anc())); });
    u.el('ph-start').hidden = !anc();
    foot.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    u.whileLoading(grid, 'Fetching the pictures…', fetched(l, 0, to), { shape: 'tiles', height: grid.offsetHeight || undefined }).then(() => {
      if (mine(k)) put(l);
    }, (e: StoreError) => {
      if (!mine(k) || e.code === 'signin') return;
      list = null; last = null; note.textContent = instead; foot.innerHTML = '';
      grid.innerHTML = '<p class="note ph-none" role="alert">' + esc(e.message) + ' <button type="button" class="btn quiet" id="ph-again">Try again</button></p>';
      u.el('ph-again').addEventListener('click', draw);
    });
  }
  function put(l: Pictures): void {
    list = l;
    const total = l.total(), what = (total === 1 ? '1 picture' : total + ' pictures') + (who ? ' of ' + who.name : anc() ? ' of ' + (A.startIsMe() ? 'your ancestors' : A.firstName(start || {}) + '’s ancestors') : F.kind ? '' : ' in the whole record');
    note.textContent = instead || (total ? what : ''); instead = '';
    grid.innerHTML = total ? slice(l, 0, F.shown).map(tile).join('')
      : '<p class="note ph-none">' + (l.inRecord() ? 'No pictures match this yet.' + (F.kind || anc() || who ? ' <button type="button" class="btn quiet" id="ph-all">Show every picture</button>' : '') : 'No pictures have been added to the record yet.' + (st.api ? ' To add one, open a person’s page, choose Edit, then “Add to this page”.' : '')) + '</p>';
    const all = u.$('ph-all'); if (all) all.addEventListener('click', everything);
    more(l);
  }
  function more(l: Pictures, failed?: string): void {
    const left = l.total() - F.shown;
    foot.innerHTML = left > 0 ? (failed ? '<span class="note" role="alert">' + esc(failed) + '</span><br>' : '') + '<button type="button" class="btn quiet" id="ph-more-btn">Show more pictures (' + left + ' left)</button>' : '';
    const b = u.$('ph-more-btn'); if (b) b.addEventListener('click', () => { grow(l, b); });
  }
  /* the next page goes in under what is there, and the focus to the first of it */
  function grow(l: Pictures, btn: HTMLElement): void {
    const k = ++turn, from = F.shown, to = from + PAGE;
    if (!l.at(Math.min(to, l.total()) - 1)) u.busy(btn, true, 'Fetching more pictures…');
    fetched(l, 0, to).then((same) => {
      if (!mine(k)) return;
      F.shown = to;
      if (same) { grid.insertAdjacentHTML('beforeend', slice(l, from, to).map(tile).join('')); more(l); } else put(l);
      const next = grid.querySelectorAll<HTMLElement>('[data-media]')[from]; if (next) next.focus();
    }, (e: StoreError) => { if (mine(k) && e.code !== 'signin') more(l, e.message); });
  }
  u.picker(u.el('ph-pick'), {
    id: 'ph-of', label: 'Pictures of one person', placeholder: 'Type a name', value: who,
    onChange: (p) => { F.shown = PAGE; nav.go(p ? 'photos-of-' + enc(p.id) : 'photos'); },
  });
  u.main.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) => { b.addEventListener('click', () => { F.kind = b.dataset.kind || ''; F.shown = PAGE; draw(); }); });
  u.main.querySelectorAll<HTMLElement>('[data-anc]').forEach((b) => {
    b.addEventListener('click', () => { F.anc = b.dataset.anc === '1'; F.shown = PAGE; if (who) nav.go('photos'); else draw(); });
  });
  wireGrid(grid, () => list);
  A.bindStartSwitcher(u.main);
  draw();
  u.title(who ? 'Photos of ' + who.name : 'Photos');
  return (words) => { if (list) note.textContent = words; else instead = words; };
}
v.photos = (n, of) => { photosPage(n, of); };

/* ================= a person's pictures, on their profile ================= */
const PROFILE_MAX = 12;
const pp = (tiles: string, more: string): string => '<section class="pp"><h2 class="h3">Pictures</h2><div class="ph-grid pp-grid">' + tiles + '</div>' + (more ? '<p class="pp-more">' + more + '</p>' : '') + '</section>';
/* the last reading asked for in each box: a slower one before it is dropped */
const asked = new WeakMap<HTMLElement, number>();
v.personPictures = (personId, box, expected) => {
  const n = (asked.get(box) || 0) + 1, list = picturesAsked({ person: personId, profile: true });
  asked.set(box, n);
  /* (a portrait may have been cut from a picture they are not named in) */
  if (expected && !expected.length && !(held.P[personId] || {}).photo) { box.innerHTML = ''; return; }
  /* the room they will take: empty tiles of the same shapes, and the line of the link */
  if (expected && expected.length && !box.firstChild) {
    box.innerHTML = pp(profileOrder(expected, personId).slice(0, PROFILE_MAX).map((m) => '<span class="ph-tile" style="--ar:' + shape(m) + '"></span>').join(''), expected.length > PROFILE_MAX ? '<span class="btn quiet" style="visibility:hidden">All</span>' : '');
    const s = box.querySelector('section'); if (s) s.setAttribute('aria-busy', 'true');
  }
  Promise.all([fetched(list, 0, PROFILE_MAX), A.need([personId])]).then(() => {
    if (asked.get(box) !== n || !box.isConnected) return;
    const total = list.total(), who = st.P[personId];
    if (!total) { box.innerHTML = ''; return; }
    box.innerHTML = pp(slice(list, 0, PROFILE_MAX).map(tile).join(''), total > PROFILE_MAX ? '<a class="btn quiet" href="#photos-of-' + esc(enc(personId)) + '">All ' + total + ' pictures' + (who ? ' of ' + esc(who.name) : '') + '</a>' : '');
    const grid = box.querySelector<HTMLElement>('.pp-grid');
    if (grid) wireGrid(grid, () => list);
  }, (e: StoreError) => {
    if (asked.get(box) !== n || !box.isConnected || e.code === 'signin') return;
    box.innerHTML = '<section class="pp"><h2 class="h3">Pictures</h2><p class="note" role="alert">' + esc(e.message) + ' <button type="button" class="btn quiet small">Try again</button></p></section>';
    const again = box.querySelector('button'); if (again) again.addEventListener('click', () => { v.personPictures(personId, box, expected); });
  });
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
  /** "Who is this?" has been asked once for this box (it opens by itself only the first time) */
  asked: boolean;
  /** what the dialog opens with (a turned-down request tried again) */
  choice: PersonChoice | null;
  /** the turned-down request being tried again */
  again: string | null;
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
  /** what left and right move through, the picture shown, and where in the list it is */
  list: Pictures; m: Media; i: number; open: boolean; back: Element | null;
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
  /** the people of the picture shown are on their way: nobody is named, and nothing can be marked, until they are here */
  unready: boolean;
  /** pictures further along are being fetched, and the reader waits for one */
  going: boolean;
  /** the tags that wait, by picture (null until they are read) */
  waiting: Record<string, PendingTag[]> | null;
  /** the people of a picture as the answer to a change gave them */
  changed: Map<string, PhotoTag[]>;
  /** what waits on a picture as its own answer gave it (read each time a picture is shown; kept over the list for all pictures) */
  fresh: Record<string, PendingTag[]>;
  /** the caller's own turned-down requests, by picture */
  declined: Record<string, DeclinedTag[]>;
  /** an administrator's review: the request at the namesake step, and the reason box open (request id and 'c' card or 'l' list) */
  dup: string | null; why: string | null; whyText: string;
  /** a link beside the message (the profile of someone just added) */
  link: { href: string; text: string } | null;
  /** goes up each time the viewer opens or shuts: what was asked for an earlier opening is dropped */
  read: number;
  draft: Draft | null; done: Done | null; msg: string; err: string;
} = { list: wholeList<Photo>([]), m: { id: '', file: '' }, i: 0, open: false, back: null, pushed: false, routed: false, under: '', z: 1, tx: 0, ty: 0, fw: 0, fh: 0, left: 0, top: 0, show: false, hot: null, lit: null, unready: false, going: false, waiting: null, changed: new Map(), fresh: {}, declined: {}, dup: null, why: null, whyText: '', link: null, read: 0, draft: null, done: null, msg: '', err: '' };
try { V.show = localStorage.getItem('fh-who') === '1'; } catch (e) { }

function cur(): Media { return V.m; }
/* a picture as the record has it: with its marks, and where it was taken */
function recordOf(m: Media): Photo { return pictureOf(m.id) || m; }
/* An ordinary picture of the record (it has an address and can be tagged), not one that only a page holds: what the
   server said of this very picture, whichever page handed it over. Until it has, its address tells: a picture that
   waits for an administrator is fetched through a route of its own. */
function inRecord(m: Media): boolean {
  if (pictureOf(m.id)) return true;
  return !pictureAbsent(m.id) && !/^\/api\/story\/pictures\//.test(m.url || m.file);
}
function say(text: string): void { u.el('pv-live').textContent = text; }

/* ---------- the people of the picture ---------- */
function tagsOf(m: Media): PhotoTag[] {
  return V.unready ? [] : everyTag(m).filter((t) => here(t.person) && st.P[t.person]);
}
function everyTag(m: Media): PhotoTag[] { return V.changed.get(m.id) || tagsIn(recordOf(m)); }
/* (a request is shown once everyone it names is here) */
function pendingOf(m: Media): PendingTag[] { return ((!V.unready && V.waiting && V.waiting[m.id]) || []).filter((w) => requestNames(w).every(here)); }
/* Everyone the viewer names beside a picture: those in it, those of the requests about it, the entries someone new may
   be, and those entries' parents. → who is still to be asked for */
function peopleOf(a: PhotoView): string[] {
  return a.tags.map((t) => t.person).concat((a.pending as (PendingTag | DeclinedTag)[]).concat(a.declined).flatMap(requestNames));
}
function requestNames(w: PendingTag | DeclinedTag): string[] {
  return [w.person, w.replaces, w.newPerson && w.newPerson.relative ? w.newPerson.relative.relativeId : null].filter(known).concat('candidates' in w ? w.candidates.map((c) => c.personId) : []);
}
function unknown(m: Media): string[] {
  const pending = (V.waiting && V.waiting[m.id]) || [], away = peopleOf({ tags: everyTag(m), pending, declined: V.declined[m.id] || [] }).filter((id) => !here(id));
  return away.length ? away : pending.flatMap((w) => w.candidates).flatMap((c) => (held.P[c.personId] || { parents: [] }).parents).filter((id) => !here(id));
}
/* What has to be waited for before a picture's names can be drawn; null when nothing has. */
function gather(m: Media): Promise<void> | null {
  const away = unknown(m);
  if (!away.length) return null;
  return A.need(away).then(() => { const up = unknown(m); return up.length ? A.need(up) : undefined; });
}
/* A picture another page brought (a story's, a life's) says less than the record does, and may be one that waits: it and
   those near it in the list are asked for by id, with the people in them. */
const NEAR = 40;
function ask(m: Media): Promise<void> | null {
  const bare = (x: Media | undefined): x is Media => !!x && !('tags' in x) && !('tags' in recordOf(x)) && !pictureAbsent(x.id);
  if (!st.api || !bare(m)) return null;
  const ids = [m.id];
  for (let d = 1; d < NEAR && ids.length < NEAR; d++) [V.list.at(V.i + d), V.list.at(V.i - d)].forEach((x) => { if (bare(x)) ids.push(x.id); });
  return needPictures(ids, true);
}
function ready(m: Media): Promise<void> | null {
  const p = ask(m);
  return p ? p.then(() => gather(m) || undefined) : gather(m);
}
/* an answer about a picture, handed on once the people it names are here (when they cannot be fetched, without them) */
function named<T extends PhotoView | null>(p: Promise<T>): Promise<T> {
  return p.then((a) => (a ? A.need(peopleOf(a)).then(() => a, () => a) : a));
}
/** Someone marked or named on a picture: a person's tag, or a tag with a box that waits for an administrator. */
interface Mark {
  /** the person's id for a tag; "w:" and the request's id for a box that waits */
  key: string;
  /** the person's id; '' for someone not in the tree yet */
  person: string;
  /** their name (for someone new, as proposed) */
  name: string;
  /** someone not in the tree yet, as proposed */
  newp: NewPersonProposal | null;
  region: Region | null;
  label: string | null;
  order: number | null;
  /** the request, for a box that waits */
  wait: PendingTag | null;
  /** a request that waits to take this tag off the picture */
  off: PendingTag | null;
  /** a request that waits to say this box is someone else ("This is someone else") */
  swap: PendingTag | null;
}
/** the name of the person a request names (someone new: as proposed) */
function whoOf(w: { person: string | null; personName: string; newPerson: NewPersonProposal | null }): string {
  if (w.newPerson && !w.person) return w.newPerson.name;
  return (w.person && st.P[w.person] ? st.P[w.person].name : w.personName) || 'someone';
}
function replacedOf(w: { replaces: string | null; replacesName: string }): string { return (w.replaces && st.P[w.replaces] ? st.P[w.replaces].name : w.replacesName) || 'someone'; }
function marksOf(m: Media): Mark[] {
  const waiting = pendingOf(m);
  const out: Mark[] = tagsOf(m).map((t) => ({ key: t.person, person: t.person, name: st.P[t.person].name, newp: null, region: t.region, label: t.label, order: t.order, wait: null,
    off: waiting.find((w) => w.op === 'remove' && w.person === t.person) || null, swap: waiting.find((w) => w.op === 'replace' && w.replaces === t.person) || null }));
  waiting.forEach((w) => {
    if (w.op === 'remove' || w.op === 'replace' || !w.region) return;
    const known = !!(w.person && st.P[w.person]);
    if (!known && !w.newPerson) return;
    out.push({ key: 'w:' + w.id, person: known && w.person ? w.person : '', name: whoOf(w), newp: known ? null : w.newPerson, region: w.region, label: w.label, order: w.order, wait: w, off: null, swap: null });
  });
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
/* whoever may change other pages adds a name to a picture of the record, or puts a box right (hand.ts) */
function canTag(m: Media): boolean { return anyPage() && inRecord(m); }
/* what is said before a name is saved: somebody with an account is asked first */
const savingWords = (): string => (isAdmin() ? 'The family sees it as soon as you save it.' : approveFirst() ? 'An administrator checks it before the family sees it.' : 'The family sees it as soon as you save it. Somebody with an account here is asked first.');
/* a member has one request at a time per person and picture (the server says `already_pending` to a second) */
function askedAbout(m: Media, personId: string): PendingTag | null { return isAdmin() ? null : pendingOf(m).find((w) => w.mine && (w.person === personId || w.replaces === personId)) || null; }
/* "Suggested: Gideon Sedge instead of Walter Fenn" */
function swapWords(w: PendingTag): string { return 'Suggested: ' + whoOf(w) + (w.newPerson && !w.person ? ' (not in the tree yet)' : '') + ' instead of ' + replacedOf(w); }
function markWords(k: Mark): string {
  if (k.wait) return k.wait.op === 'move' ? 'New place for this box: waiting to be checked' : k.newp ? 'Not in the tree yet: waiting to be checked' : 'Waiting to be checked';
  return k.off ? 'Asked to be taken off: waiting to be checked' : k.swap ? swapWords(k.swap) : '';
}
/* what a request asks, in a line of a list */
function requestWords(w: { op: PendingTag['op']; person: string | null; personName: string; replaces: string | null; replacesName: string; newPerson: NewPersonProposal | null }): string {
  const name = whoOf(w) + (w.newPerson && !w.person ? ' (not in the tree yet)' : '');
  if (w.op === 'remove') return 'Take ' + name + ' off this picture';
  if (w.op === 'move') return 'Move the box of ' + name;
  if (w.op === 'replace') return 'Suggested: ' + name + ' instead of ' + replacedOf(w);
  return name + ' is in this picture';
}

/* ---------- drawing ---------- */
function drawInfo(): void {
  const m = cur(), rec = inRecord(m), paper = isPaper(m), L = layout(m), admin = isAdmin(), can = canTag(m);
  const place = recordOf(m).place || '', page = u.safeUrl(m.page_url);
  const boxed = new Set(L.all.filter((k) => k.wait).map((k) => (k.wait ? k.wait.id : ''))), loose = pendingOf(m).filter((w) => !boxed.has(w.id));
  const mine = loose.filter((w) => w.mine);
  const lit = (k: Mark): string => (V.hot === k.key ? ' hot' : '') + (V.lit === k.key ? ' lit' : '') + (k.wait || k.swap ? ' waiting' : '');
  /* a line of "who is who": the name opens the profile; hovering or focusing it lights the box; "Show" chooses the box.
     Someone not in the tree yet has no profile: their proposed name, in italics. */
  const line = (k: Mark): string => {
    const p = k.person ? st.P[k.person] : null, when = p ? u.when(p) : k.newp ? proposedYears(k.newp) : '', state = markWords(k), where = L.where.get(k.key) || '';
    const inner = '<span class="pv-nm">' + (k.newp ? '<i>' + esc(k.name) + '</i>' : esc(k.name)) +
      (k.label ? '<small>Written there: ' + esc(k.label) + '</small>' : when ? '<small>' + esc(when) + '</small>' : '') + (state ? '<small class="pv-state">' + esc(state) + '</small>' : '') + '</span>' +
      (where ? '<span class="sr">, ' + esc(where) + '</span>' : '');
    return '<li class="pv-wl' + lit(k) + '" data-who="' + esc(k.key) + '">' + (p ? '<a class="pv-name" href="#p-' + esc(p.id) + '" data-who="' + esc(k.key) + '">' + inner + '</a>' : '<span class="pv-name pv-new" data-who="' + esc(k.key) + '">' + inner + '</span>') +
      '<button type="button" class="pv-find" data-find="' + esc(k.key) + '" aria-pressed="' + (V.hot === k.key) + '">Show<span class="sr"> ' + esc(k.name) + ' on the picture</span></button></li>';
  };
  const restLine = (k: Mark): string => {
    const p = st.P[k.person], when = u.when(p), asked = askedAbout(m, k.person);
    return '<li class="pv-rl"><span class="pv-nm"><a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a>' + (when ? '<small>' + esc(when) + '</small>' : '') + (asked ? '<small class="pv-state">' + (asked.op === 'remove' ? 'Asked to be taken off: waiting to be checked' : asked.op === 'replace' ? esc(swapWords(asked)) : 'Waiting to be checked') + '</small>' : '') + '</span>' +
      '<span class="pv-adm">' + (can && !asked ? '<button type="button" class="btn quiet small" data-point="' + esc(k.person) + '">Point them out<span class="sr">: ' + esc(p.name) + '</span></button>' : '') +
      ((admin || can && !asked && !approveFirst()) && rec ? '<button type="button" class="btn quiet small" data-remove="' + esc(k.person) + '">Remove<span class="sr"> ' + esc(p.name) + ' from this picture</span></button>' : '') + '</span></li>';
  };
  const people = L.rows.length + L.rest.length;
  const who = rec || people ? '<section class="pv-who" aria-labelledby="pv-who-h"><h3 id="pv-who-h">' + (paper ? 'The names on it' : 'Who is who') + '</h3>' +
    (can ? '<button type="button" class="btn pv-add" id="pv-tag">' + (paper ? 'Mark a name on it' : 'Add a name to this picture') + '</button>' : '') +
    L.rows.map((row, i) => '<p class="pv-row-l">' + (paper ? 'From the top' : rowName(i, L.rows.length)) + '</p><ol class="pv-who-list">' + row.map(line).join('') + '</ol>').join('') +
    (L.rest.length ? '<p class="pv-row-l">' + (paper ? 'Named, not yet marked on it' : 'In this picture, not yet pointed out') + '</p><ul class="pv-who-list pv-rest">' + L.rest.map(restLine).join('') + '</ul>' : '') +
    (!people ? '<p class="pv-nobody">Nobody is named in this picture yet.' + (can ? ' If you know who is in it, add them.' : '') + '</p>' : '') +
    (can ? '<p class="hint">' + (paper ? 'Mark each name and say whose it is. ' : 'Draw a box round a face and say who it is. ') + 'Names are added by people in the family, never guessed by a computer.</p>' : '') + '</section>' : '';
  /* the member's own requests: what each asks, and Withdraw */
  const pend = (list: PendingTag[]): string => list.map((w) => '<li><span>' + esc(requestWords(w)) + '<small>Waiting to be checked</small></span>' +
    '<button type="button" class="btn quiet small" data-withdraw="' + esc(w.id) + '">Withdraw<span class="sr"> your request: ' + esc(requestWords(w)) + '</span></button></li>').join('');
  /* the member's own requests that an administrator turned down: the reason in their words, and "Try again" */
  const seen = declinedSeen(), declined = (V.declined[m.id] || []).filter((x) => !seen.has(x.id) && requestNames(x).every(here));
  const turned = declined.map((x) => '<li class="pv-no"><span>' + esc(requestWords(x)) + '<small class="pv-no-s">Not accepted' + (x.decidedAt ? ' on ' + esc(u.date(x.decidedAt)) : '') + '. The administrator said:</small>' +
    '<q class="pv-no-q">' + esc(x.note || 'No reason was given.') + '</q></span><span class="pv-adm">' + (can && rec ? '<button type="button" class="btn small" data-again="' + esc(x.id) + '">Try again<span class="sr">: ' + esc(requestWords(x)) + '</span></button>' : '') +
    '<button type="button" class="btn quiet small" data-seen="' + esc(x.id) + '">Hide<span class="sr"> this answer</span></button></span></li>').join('');
  /* an administrator: every request from someone else on this picture, with the same decisions as the box's card */
  const check = (list: PendingTag[]): string => list.map((w) => {
    const boxed = L.all.find((k) => k.wait === w || k.swap === w || k.off === w);
    return '<li class="pv-chk" data-req="' + esc(w.id) + '"><div class="pv-chk-h"><span>' + esc(requestWords(w)) + '<small>A member’s request, waiting for you</small></span>' +
      (boxed && boxed.region ? '<button type="button" class="pv-find" data-find="' + esc(boxed.key) + '" aria-pressed="' + (V.hot === boxed.key) + '">Show<span class="sr"> it on the picture</span></button>' : '') + '</div>' + reviewHtml(w, 'l') + '</li>';
  }).join('');
  const theirs = pendingOf(m).filter((w) => !w.mine);
  const head = '<h2 class="pv-cap" id="pv-cap">' + esc(m.caption || 'A picture without a caption') + '</h2>' +
    (m.year || place ? '<p class="pv-meta">' + [m.year ? esc(m.year) : '', place ? '<span class="pv-place">Taken in ' + esc(place) + '</span>' : ''].filter(Boolean).join(' · ') + '</p>' : '');
  /* the names are on their way: what stands under them waits too, so that nothing moves when they come */
  if (V.unready) { INFO.innerHTML = head + '<section class="pv-who">' + u.waitHtml('Finding who is in it…', 'note') + '</section>'; return; }
  INFO.innerHTML =
    (V.msg ? '<p class="flash pv-flash" id="pv-flash" tabindex="-1">' + esc(V.msg) + (V.link ? ' <a class="btn quiet small" href="' + esc(V.link.href) + '">' + esc(V.link.text) + '</a>' : '') + (V.done ? ' <button type="button" class="btn quiet small" id="pv-undo">Undo</button>' : '') + '</p>' : '') +
    (V.err ? '<div class="form-err pv-err" role="alert"><p>' + esc(V.err) + '</p></div>' : '') +
    head +
    who +
    (mine.length || turned ? '<section class="pv-pending" aria-labelledby="pv-mine-h"><h3 id="pv-mine-h">Your requests</h3><ul>' + pend(mine) + turned + '</ul></section>' : '') +
    (theirs.length && admin ? '<section class="pv-pending pv-check" aria-labelledby="pv-chk-h"><h3 id="pv-chk-h">Tags to check</h3><ul>' + check(theirs) + '</ul><p><a class="btn quiet small" href="#admin">Open the admin pages</a></p></section>' : '') +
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
      const r = k.region;
      if (!r || (d && d.moving === k.key)) return;
      const where = L.where.get(k.key) || '', state = markWords(k);
      const small = k.wait ? (k.newp ? 'Not in the tree yet: waiting to be checked' : 'Waiting to be checked') : k.swap ? 'Suggested: ' + whoOf(k.swap) : '';
      html += '<button type="button" class="pv-tag' + (paper ? ' paper' : '') + (k.wait ? ' waiting' : '') + (k.newp ? ' new' : '') + (k.off ? ' off' : '') + (k.swap ? ' swap' : '') + (V.hot === k.key ? ' hot' : '') + (V.lit === k.key ? ' lit' : '') + '" data-tag="' + esc(k.key) + '" style="' + box(r) + '"' +
        ' aria-label="' + esc(k.name + (k.newp ? ' (not in the tree yet)' : '') + (where ? ', ' + where : '') + (state ? '. ' + state : '')) + '" aria-pressed="' + (V.hot === k.key) + '">' +
        '<span class="pv-tag-l">' + (k.newp ? '<i>' + esc(k.name) + '</i>' : esc(k.name)) + (small ? '<small>' + esc(small) + '</small>' : '') + '</span></button>';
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
  const p = k.person ? st.P[k.person] : null, when = p ? u.when(p) : '', admin = isAdmin(), can = canTag(m), asked = k.person ? askedAbout(m, k.person) : null;
  /* the request about this box, if one waits: the box itself, taking it off, someone else in it, a new place for it (dashed, elsewhere), or the member's own */
  const moved = k.wait || !k.person ? null : layout(m).all.find((x) => x.wait && x.person === k.person) || null;
  const req = k.wait || k.off || k.swap || (moved ? moved.wait : null) || asked;
  const state = k.wait || k.off || k.swap ? markWords(k) : moved ? 'A new place for this box (dashed) is waiting to be checked' : asked ? (asked.op === 'replace' ? swapWords(asked) : 'You asked for a change here: waiting to be checked') : '';
  let acts = p ? '<a class="btn small" href="#p-' + esc(p.id) + '">Open profile</a>' : '', review = '';
  if (req && admin && !req.mine) review = reviewHtml(req, 'c');
  else if (req && req.mine) acts += '<button type="button" class="btn quiet small" data-withdraw="' + esc(req.id) + '">Withdraw<span class="sr"> your request</span></button>';
  else if (!req && can && p) acts += '<button type="button" class="btn quiet small" data-else="' + esc(k.person) + '">This is someone else</button><button type="button" class="btn quiet small" data-move="' + esc(k.person) + '">Move or resize the box</button>' +
    '<button type="button" class="btn quiet small" data-remove="' + esc(k.person) + '">' + (approveFirst() ? 'Not a person: ask to remove' : 'Not a person: remove') + '</button>';
  /* someone new, as proposed, for the member who asked (the administrator's review shows it in full) */
  const said = k.newp && !review ? proposalHtml(k.newp) : '';
  CARD.setAttribute('aria-label', k.name);
  CARD.innerHTML = '<button type="button" class="pv-card-x" data-card-x aria-label="Close this card">×</button>' +
    '<p class="pv-card-n">' + (k.newp ? '<i>' + esc(k.name) + '</i>' : esc(k.name)) + (k.label ? '' : when ? ' <span class="pv-card-y">' + esc(when) + '</span>' : '') + '</p>' + (k.label ? '<p class="pv-card-y">Written there: ' + esc(k.label) + '</p>' : '') +
    (state ? '<p class="pv-card-s">' + esc(state) + (req && req.mine && (k.wait || k.off || k.swap || moved) ? ' (you asked for it)' : '') + '</p>' : '') + said +
    (acts ? '<div class="pv-card-a">' + acts + '</div>' : '') + review;
  CARD.classList.toggle('waiting', !!req);
  CARD.classList.toggle('review', !!review);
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
  const pad = window.matchMedia('(min-width: 1000px)').matches && V.list.total() > 1 ? 60 : 0, aw = Math.max(40, STAGE.clientWidth - pad * 2), ah = Math.max(40, STAGE.clientHeight - 16);
  let w = Math.min(aw, ah * r);
  if (natural) w = Math.min(w, natural * 3);
  V.fw = w; V.fh = w / r; V.left = (STAGE.clientWidth - V.fw) / 2; V.top = (STAGE.clientHeight - V.fh) / 2;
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
function drawCount(): void {
  const n = V.list.total();
  u.el('pv-count').textContent = n > 1 ? (V.i + 1) + ' of ' + n : '';
  DLG.querySelectorAll<HTMLElement>('[data-step]').forEach((b) => { b.hidden = n < 2; });
}
function draw(): void {
  const m = cur(), n = V.list.total(), read = V.read, wait = ready(m), ordinary = inRecord(m);
  V.z = 1; V.tx = V.ty = 0; V.hot = null; V.lit = null; zoomBack = null;
  V.unready = !!wait;
  if (IMG.getAttribute('src') !== (u.full(m) || '')) { IMG.removeAttribute('src'); IMG.src = u.full(m) || ''; }
  drawCount();
  const said = (): void => { IMG.alt = altOf(m); say((n > 1 ? 'Picture ' + (V.i + 1) + ' of ' + n + '. ' : '') + altOf(m)); };
  if (wait) IMG.alt = m.caption || ''; else said();
  drawInfo(); drawTags(); fit();
  u.el('pv-side').scrollTop = 0;
  readOne(m);
  ahead();
  if (!wait) return;
  wait.then(() => '', (e: StoreError) => (e.code === 'signin' ? '' : 'The names could not all be fetched. ' + e.message)).then((err) => {
    if (V.read !== read || !V.open || cur() !== m) return;
    V.unready = false; V.err = err;
    /* handed over as one that waits, and in the record by now */
    if (!ordinary && inRecord(m)) { address(); readOne(m); }
    said(); redraw();
  });
}
/* the names again, once whoever they name now is here; not while a box is being drawn, nor for a picture gone by */
function redrawReady(m: Media): void {
  const n = V.read, again = (): void => { if (V.open && V.read === n && cur() === m && !V.unready && !V.draft && !personDialogOpen()) redraw(); }, wait = V.unready ? null : gather(m);
  if (wait) wait.then(again, again); else again();
}
/* The online site: the tags that wait, asked once when the viewer opens. */
function load(): void {
  const user = st.user, n = V.read;
  V.changed.clear(); V.fresh = {}; V.declined = {}; V.going = false;
  if (!st.api || !user) return;
  /* what a picture's own answer said is newer than the list for all pictures */
  photosApi.waiting(user).then((waiting) => { if (V.read === n) { V.waiting = waiting; Object.keys(V.fresh).forEach((id) => { if (V.waiting) V.waiting[id] = V.fresh[id]; }); redrawReady(cur()); } }, () => { /* nothing is shown as waiting */ });
}
/* One picture read again as it is shown (`GET /api/media/{id}`): who is marked in it now, what waits on it with the
   names and, for an administrator, the entries someone new may be; and the caller's own requests on it that were
   turned down. */
function readOne(m: Media): void {
  if (!st.api || !st.user || !inRecord(m)) return;
  const id = m.id, n = V.read, sorted = (l: PhotoTag[]): string => JSON.stringify(l.map((t) => JSON.stringify([t.person, t.region, t.label, t.order])).sort());
  photosApi.view(id).then((a) => {
    if (V.read !== n || !V.open) return;
    const before = JSON.stringify([V.waiting ? V.waiting[id] || [] : [], V.declined[id] || []]);
    /* (a picture nothing is known of yet is left to what is being asked about it) */
    const moved = !V.unready && sorted(a.tags) !== sorted(everyTag(m));
    if (!V.waiting) V.waiting = {};
    V.waiting[id] = a.pending; V.fresh[id] = a.pending; V.declined[id] = a.declined;
    if (moved) V.changed.set(id, a.tags);
    if (moved || JSON.stringify([a.pending, a.declined]) !== before) redrawReady(m);
  }, () => { /* the list for all pictures stands */ });
}
/* draws the list and the boxes again; the focus stays on the same control when it was on one (a picture read again while it is used) */
function redraw(): void {
  const a = document.activeElement, key = a instanceof HTMLElement && DLG.contains(a) ? focusKey(a) : '';
  drawInfo(); drawTags();
  if (key && !(document.activeElement instanceof HTMLElement && DLG.contains(document.activeElement) && document.activeElement !== document.body)) { const b = DLG.querySelector<HTMLElement>(key); if (b) b.focus({ preventScroll: true }); }
}
const KEYS = ['data-tag', 'data-find', 'data-withdraw', 'data-point', 'data-remove', 'data-approve', 'data-reject', 'data-again', 'data-seen', 'data-else', 'data-move'];
function focusKey(a: HTMLElement): string {
  if (a.id) return '#' + CSS.escape(a.id);
  const k = KEYS.find((x) => a.hasAttribute(x));
  return k ? (a.closest('#pv-card') ? '#pv-card ' : a.closest('#pv-info') ? '#pv-info ' : '') + a.localName + '[' + k + '="' + CSS.escape(a.getAttribute(k) || '') + '"]' : '';
}
function show(m: Media, i: number): void {
  V.m = m; V.i = i; V.msg = ''; V.err = ''; V.done = null; V.link = null; V.dup = null; V.why = null; V.whyText = '';
  address(); draw();
}
function step(d: number): void {
  const n = V.list.total(), i = (V.i + d + n) % (n || 1), next = V.list.at(i);
  if (n < 2 || V.draft || V.going) return;
  if (next) { show(next, i); return; }
  /* further than what is held */
  const read = V.read, stop = u.wait(STAGE, 'Fetching more pictures…', { over: true }), mine = (): boolean => V.open && V.read === read;
  V.going = true; paint();
  reach(d).catch((e: StoreError) => (e.code === 'signin' ? '' : e.message)).then((to) => stop().then(() => to)).then((to) => {
    if (!mine()) return;
    V.going = false;
    if (V.draft || !to) return;
    if (typeof to === 'string') { V.err = to; V.msg = ''; redraw(); return; }
    show(to.m, to.i);
  });
}
/* the picture `d` along from the one shown, fetched with those beyond it */
async function reach(d: number): Promise<{ m: Media; i: number } | null> {
  const list = V.list;
  /* what is on its way already comes first: it may bring the picture */
  await list.load(0, 0);
  for (let k = 0; k < 3; k++) {
    const n = list.total(), i = (V.i + d + n) % (n || 1), m = list.at(i);
    if (m) return { m, i };
    if (!n) return null;
    if (!(await list.load(d > 0 ? i : i - PAGE + 1, d > 0 ? i + PAGE : i + 1))) await relocate();
  }
  return null;
}
/* the list was read again and is not what it was: where the picture shown is in it now (or was, when it has gone) */
function relocate(): Promise<void> {
  const list = V.list, m = cur();
  return list.find(m.id, PAGE).then((i) => { if (V.list !== list || cur() !== m) return; V.i = i >= 0 ? i : Math.max(0, Math.min(V.i, list.total() - 1)); drawCount(); });
}
/* The reader is near the end of what is held, in either direction: more is fetched before they are there. */
const AHEAD = 4;
const fetching = new WeakSet<Pictures>();
function ahead(): void {
  const list = V.list, end = list.total() - 1, on = Math.min(end, V.i + AHEAD), back = Math.max(0, V.i - AHEAD);
  if (fetching.has(list) || (list.at(on) && list.at(back))) return;
  fetching.add(list);
  list.load(list.at(back) ? V.i : V.i - PAGE, list.at(on) ? V.i : V.i + PAGE).then((same) => (same ? undefined : relocate())).catch(() => { /* asked again when the reader gets there */ }).then(() => { fetching.delete(list); });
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
function openViewer(list: Pictures, i: number, routed?: boolean): void {
  const m = list.at(i), opening = !V.open;
  if (!m) return;
  if (opening) { V.back = document.activeElement; V.pushed = false; V.routed = !!routed; }
  V.list = list; V.m = m; V.i = i; V.draft = null; V.msg = ''; V.err = ''; V.done = null; V.link = null; V.dup = null; V.why = null; V.whyText = '';
  SHEET.hidden = true; INFO.hidden = false;
  if (!DLG.open) { if (typeof DLG.showModal === 'function') DLG.showModal(); else DLG.setAttribute('open', ''); }
  V.open = true;
  /* first, so that the picture's own answer (asked as it is drawn) belongs to this opening */
  if (opening) { V.read++; load(); }
  address(); viewport(); draw();
  u.el('pv-close').focus();
}
/* shuts the dialog; the address is the caller's business */
function shut(): void {
  if (!V.open) return;
  V.open = false; V.read++; V.going = false; V.draft = null; V.done = null; V.msg = ''; V.err = '';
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
v.lightbox = (list, i) => { openViewer(wholeList<Photo>(list), i); };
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
  const where = layout(cur()).where.get(k.key), state = markWords(k);
  say(k.name + (where ? ', ' + where : '') + (state ? '. ' + state : '') + '.');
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
    else if (V.list.total() > 1) paint(dx); /* the picture follows the finger; letting go decides */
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
    if (V.z <= 1.01) { if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5 && !V.going) step(dx < 0 ? 1 : -1); else paint(); }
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
    if (on && on.dataset.tag && on.dataset.tag === V.hot) { const k = markBy(V.hot); if (k && k.person && !k.newp) toProfile(k.person); return; }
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
/* the box is on the picture: the first time, ask who it is at once ("Who is this?"); a known person waits for Save */
function placed(): void {
  const d = V.draft; if (!d || !d.box) return;
  drawTags();
  drawSheet();
  if (!d.person && !d.moving && !d.asked) { d.asked = true; askWho(); return; }
  sheetState();
  const first = u.$(d.person || d.moving ? 'pv-save' : 'pv-who-b'); if (first) first.focus({ preventScroll: true });
}
/* recent picks, newest first, each account's own */
const recentKey = (): string => 'fh-tag-recent' + (st.api && st.user ? ':' + st.user.sub : '');
function recent(): string[] { try { const j: unknown = JSON.parse(localStorage.getItem(recentKey()) || '[]'); return Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : []; } catch (e) { return []; } }
function addRecent(id: string): void { try { localStorage.setItem(recentKey(), JSON.stringify([id].concat(recent().filter((x) => x !== id)).slice(0, 6))); } catch (e) { } }
/* the turned-down requests the member has put away ("Hide"), so the list does not grow for ever */
function declinedSeen(): Set<string> { try { const j: unknown = JSON.parse(localStorage.getItem('fh-tag-declined-seen') || '[]'); return new Set(Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : []); } catch (e) { return new Set(); } }
function seeDeclined(id: string): void { try { const all = Array.from(declinedSeen()); if (all.indexOf(id) < 0) all.push(id); localStorage.setItem('fh-tag-declined-seen', JSON.stringify(all.slice(-200))); } catch (e) { } }

/* Starts drawing a box. `how.person`: "Point them out" (the person is chosen already); `how.moving`: move or resize
   that person's box; `how.box` and `how.choice`: a turned-down request tried again (`how.again`), as it was. */
function startTagging(how: { person?: string; moving?: Mark; box?: Region | null; choice?: PersonChoice | null; again?: string } = {}): void {
  const m = cur(), fixed = how.moving || null, who = how.moving ? how.moving.person : how.person || null;
  V.msg = ''; V.err = ''; V.done = null; V.link = null; V.hot = null; V.lit = null;
  V.draft = { box: how.box || (fixed ? fixed.region : null), person: who ? st.P[who] || null : null, moving: how.moving ? how.moving.person : null, asked: !!how.box, choice: how.choice || null, again: how.again || null, undo: [] };
  INFO.hidden = true; SHEET.hidden = false;
  drawTags(); drawSheet(); fit();
  /* a box too small on the screen to take hold of (a face in a group, on a phone) is zoomed in on first */
  const r = V.draft.box;
  if (r && (fixed || how.box)) {
    const sb = toScreen(r, view());
    if (sb.w < 110 && V.z < ZMAX) { zoomBack = { z: V.z, tx: V.tx, ty: V.ty }; zoomAt(sb.x + sb.w / 2, sb.y + sb.h / 2, Math.min(ZMAX, V.z * 130 / Math.max(sb.w, 1))); inView(r); }
  }
  if (how.moving && how.moving.region) { const b = u.$('pv-box'); if (b) b.focus({ preventScroll: true }); }
  else if (how.box && !who) { askWho(); return; }
  else { const h = u.$('pv-sheet-h'); if (h) h.focus({ preventScroll: true }); }
  say(how.moving ? 'Move the box with the arrow keys, or drag it and its corners.' : isPaper(m) ? 'Tap the name on the picture, or drag a box round it.' : 'Tap the face in the picture, or drag a box round it.');
}
/* the zoom before a small box was zoomed in on to move it, put back when the drawing ends */
let zoomBack: { z: number; tx: number; ty: number } | null = null;
function stopTagging(): void {
  V.draft = null;
  SHEET.hidden = true; SHEET.innerHTML = ''; INFO.hidden = false;
  if (zoomBack) { V.z = zoomBack.z; V.tx = zoomBack.tx; V.ty = zoomBack.ty; zoomBack = null; }
  redraw(); fit();
  const b = u.$('pv-tag'); if (b) b.focus({ preventScroll: true });
}
function drawSheet(): void {
  const d = V.draft; if (!d) return;
  const m = cur(), paper = isPaper(m), admin = isAdmin(), named = d.person && !d.moving ? d.person.name : '';
  if (!d.box) {
    const what = named ? (paper ? 'Tap the name of ' + named : 'Tap ' + named + '’s face') : paper ? 'Tap the name on the picture' : 'Tap the face in the picture';
    SHEET.innerHTML = '<h3 class="pv-sheet-h" id="pv-sheet-h" tabindex="-1">' + esc(what) + '</h3>' +
      '<p class="pv-say-step">' + (paper ? 'Tap one name on the stone or the page, or drag a box round it.' : 'Tap the middle of one person’s face, or drag a box round them.') + ' You can then move the box and its corners' + (named ? '.' : ', and say who it is.') + ' For a small face, zoom in first' + (window.matchMedia('(pointer: coarse)').matches ? ' with two fingers' : '') + '.</p>' +
      '<p class="hint">Names are added by people in the family, never guessed by a computer.</p>' +
      '<div class="actions pv-sheet-a"><button type="button" class="btn quiet" data-t="middle">Put a box in the middle</button><button type="button" class="btn quiet" data-t="cancel">Cancel</button></div>';
    return;
  }
  const tags = tagsOf(m), had = d.moving ? tags.find((t) => t.person === d.moving) : undefined;
  const head = d.moving ? 'Move or resize the box' : named ? (paper ? 'The name of ' + named : 'This is ' + named) : paper ? 'Whose name is this?' : 'Who is this?';
  SHEET.innerHTML = '<h3 class="pv-sheet-h" id="pv-sheet-h" tabindex="-1">' + esc(head) + '</h3>' +
    (d.moving ? '<p class="pv-say-step">The box of <b>' + esc(d.person ? d.person.name : '') + '</b>. Drag it or its corners, or use the buttons below.</p>'
      : named ? '<p class="pv-say-step">Put the box round ' + (paper ? 'their name' : 'their face') + ', then save. <button type="button" class="linkish" data-t="who">Not them? Say who it is</button></p>'
        : '<p class="pv-say-step">Move the box or its corners if you need to, then say who it is.</p><div class="actions"><button type="button" class="btn pv-who-b" data-t="who" id="pv-who-b">' + (paper ? 'Say whose name it is' : 'Say who this is') + '</button></div>') +
    (paper && (named || d.moving) ? '<div class="field pv-written"><label for="pv-label">What is written there <span class="opt">(optional)</span></label><input id="pv-label" type="text" maxlength="120" autocomplete="off"></div>' : '') +
    '<div class="pv-adjust" role="group" aria-label="Adjust the box"><button type="button" data-n="l" aria-label="Move the box left">←</button><button type="button" data-n="u" aria-label="Move the box up">↑</button><button type="button" data-n="d" aria-label="Move the box down">↓</button><button type="button" data-n="r" aria-label="Move the box right">→</button>' +
    '<button type="button" data-n="-">Smaller</button><button type="button" data-n="+">Bigger</button><button type="button" data-n="n">Narrower</button><button type="button" data-n="w">Wider</button></div>' +
    (named || d.moving ? '<p class="note pv-say">' + savingWords() + '</p>' : '') +
    '<div class="form-err pv-sheet-err" id="pv-sheet-err" role="alert" tabindex="-1" hidden></div>' +
    '<div class="actions pv-sheet-a">' + (named || d.moving ? '<button type="button" class="btn" data-t="save" id="pv-save">Save</button>' : '') + '<button type="button" class="btn quiet" data-t="undo" id="pv-undo-b">Undo</button><button type="button" class="btn quiet" data-t="cancel">Cancel</button></div>';
  const label = u.$('pv-label', HTMLInputElement);
  if (label && had && had.label) label.value = had.label;
  sheetState();
}
/* what the sheet's buttons may do now */
function sheetState(): void {
  const d = V.draft; if (!d) return;
  const save = u.$('pv-save', HTMLButtonElement), undo = u.$('pv-undo-b', HTMLButtonElement);
  if (save) { save.disabled = !d.box || !d.person; save.textContent = d.moving ? 'Save the new box' : d.person ? 'Save: this is ' + d.person.name : 'Save'; }
  if (undo) undo.disabled = !d.undo.length;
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
  if (was.person !== d.person) d.person = was.person;
  drawTags(); drawSheet();
  say('Undone.');
}
function sheetError(text: string): void {
  const box = u.$('pv-sheet-err');
  if (!box) { V.err = text; return; }
  box.innerHTML = '<p>' + esc(text) + '</p>'; box.hidden = false; box.focus();
}
/* what the API answered becomes what the viewer shows, and the listing follows an administrator's change */
function applied(m: Media, a: PhotoView): void {
  /* the same picture as each list has it: the viewer's, the grid's under it */
  const copies = [m, recordOf(m), V.list.at(V.list.indexOf(m.id)), last ? last.list.at(last.list.indexOf(m.id)) : undefined].filter(known), was = everyTag(m).map((t) => t.person).sort().join(' ');
  V.changed.set(m.id, a.tags);
  if (!V.waiting) V.waiting = {};
  V.waiting[m.id] = a.pending; V.fresh[m.id] = a.pending;
  V.declined[m.id] = a.declined;
  if (!inRecord(m)) return;
  const people = a.tags.map((t) => t.person);
  copies.forEach((x) => { if (x.people || 'tags' in x) x.people = people; if ('tags' in x) (x as Photo).tags = a.tags; });
  /* the record changed on the server: what is asked for next is read afresh */
  if (people.slice().sort().join(' ') !== was) store.invalidate();
}
/* Someone was made on the server (an administrator's own tag, or an approval): the people index is read again, so
   their name shows on the picture and their profile has its address; then the picture is drawn again. */
function newPeople(): Promise<void> { store.invalidate(); return A.reloadIndex().then(() => { if (V.open && !V.draft) redraw(); }); }

/* ---------- "Who is this?" (personfield.ts) ---------- */
/* the part of the picture in the box, for the top of the dialog: the person sees whom they are naming */
function crop(m: Media, r: Region): string {
  const src = u.full(m) || u.img(m);
  if (!src) return '';
  const W = IMG.naturalWidth || m.w || 1, H = IMG.naturalHeight || m.h || 1, ar = Math.max(0.2, Math.min(5, (r.w * W) / Math.max(r.h * H, 1)));
  let h = 104, w = h * ar;
  if (w > 168) { w = 168; h = w / ar; } else if (w < 60) { w = 60; h = Math.min(150, w / ar); }
  const bx = r.w >= 0.999 ? 0 : (r.x / (1 - r.w)) * 100, by = r.h >= 0.999 ? 0 : (r.y / (1 - r.h)) * 100;
  return '<span class="pv-crop" role="img" aria-label="' + (isPaper(m) ? 'The name in the box' : 'The face in the box') + '" style="width:' + w.toFixed(0) + 'px;height:' + h.toFixed(0) + 'px;background-image:url(&quot;' + esc(src) + '&quot;);background-size:' + (100 / r.w).toFixed(3) + '% ' + (100 / r.h).toFixed(3) + '%;background-position:' + bx.toFixed(3) + '% ' + by.toFixed(3) + '%"></span>';
}
function leadHtml(m: Media, r: Region | null, words: string): string { return '<div class="pv-lead">' + (r ? crop(m, r) : '') + (words ? '<p>' + words + '</p>' : '') + '</div>'; }
/* offered before any typing: the people named on this picture but not marked, then recent picks */
function quickIds(m: Media, not: string | null): { label: string; ids: string[] } {
  const tags = tagsOf(m), marked = new Set(tags.filter((t) => t.region).map((t) => t.person));
  const unplaced = tags.filter((t) => !t.region && t.person !== not).map((t) => t.person);
  /* (the dialog asks for them, shows six, and leaves out whoever is no longer in the record) */
  return { label: unplaced.length ? 'Named on this picture, and recent' : 'Recent', ids: unplaced.concat(recent().filter((id) => id !== not && unplaced.indexOf(id) < 0 && !marked.has(id))) };
}
/* Who the server says has the name of someone proposed already; the tree is asked when its refusal names nobody. */
function namesakes(e: StoreError, name: string, not: string | null): SendResult | Promise<SendResult> {
  const ids = candidateIds(e.body);
  if (ids) return { namesakes: ids, also: candidateAlso(e.body) };
  return store.namesakes(name, { limit: 8, exclude: not ? [not] : [] }).then((r) => ({ namesakes: r.whole.length ? r.whole : r.people.map((p) => p.id), also: r.also }), () => ({ namesakes: [] }));
}
/* Sends who the box is: an add for a box being drawn, or ONE replace for "This is someone else". The dialog stays
   open until it is done; an administrator's namesake turns it to the dialog's namesake step. */
function sendWho(m: Media, c: PersonChoice, how: { replacing?: string; region?: Region | null; again?: string | null }): Promise<SendResult> {
  const label = u.$('pv-label', HTMLInputElement), text = label ? label.value.replace(/[<>]/g, '').trim() : '', body: TagBody = {};
  if (how.region) body.region = how.region;
  if (text) body.label = text;
  const job = named(how.replacing ? photosApi.replace(m.id, how.replacing, c, body) : photosApi.tag(m.id, c, body));
  const before = 'personId' in c ? tagsOf(m).find((t) => t.person === c.personId) || null : null;
  return job.then((a): SendResult => {
    const fresh = 'newPerson' in c, name = fresh ? c.newPerson.name : st.P[c.personId] ? st.P[c.personId].name : 'them';
    applied(m, a);
    if (!fresh) addRecent(c.personId);
    if (how.again) seeDeclined(how.again);
    V.err = ''; V.link = null; V.hot = null;
    V.done = !a.applied && a.suggestionId ? { mediaId: m.id, personId: fresh ? '' : c.personId, before: null, suggestionId: a.suggestionId, removed: false }
      : a.applied && !fresh && !how.replacing ? { mediaId: m.id, personId: c.personId, before, suggestionId: null, removed: false } : null;
    if (!a.applied) V.msg = !approveFirst() ? 'Sent. ' + name + ' has an account here, so it shows once they or an administrator agree.' : 'Thank you. An administrator will check it' + (fresh ? ', and whether ' + name + ' is already in the tree.' : '.');
    else if (how.replacing) V.msg = 'Changed. This box now names ' + name + (fresh ? ', who is now in the tree' : '') + '.';
    else V.msg = fresh ? 'Saved. ' + name + ' is now in the tree and named on this picture.' : 'Saved. Everyone in the family can now see that this is ' + name + '.';
    if (a.applied && a.personId && fresh) { V.link = { href: '#p-' + a.personId, text: 'Open ' + name + '’s profile' }; newPeople(); }
    return true;
  }, (e: StoreError): SendResult | Promise<SendResult> => {
    if (e.code === 'namesake_exists' && 'newPerson' in c) return namesakes(e, c.newPerson.name, how.replacing || null);
    return { error: e.message };
  });
}
/* after the dialog: the message, in view and read out */
function told(): void {
  if (V.draft) stopTagging(); else redraw();
  const flash = u.$('pv-flash'); if (flash) { flash.scrollIntoView({ block: 'nearest' }); flash.focus({ preventScroll: true }); }
  say(V.msg);
}
/* "Who is this?" for the box being drawn */
function askWho(): void {
  const d = V.draft, m = cur();
  if (!d || !d.box) return;
  const paper = isPaper(m), admin = isAdmin(), box0 = d.box;
  personDialog({
    title: paper ? 'Whose name is this?' : 'Who is this?',
    lead: leadHtml(m, box0, paper ? 'The name in the box you drew.' : 'The person in the box you drew.'),
    confirm: (n) => (n ? 'Save: this is ' + n : 'Save'),
    cancel: 'Back to the picture',
    quick: quickIds(m, null),
    start: d.choice,
    extra: paper ? '<div class="field pv-written"><label for="pv-label">What is written there <span class="opt">(optional)</span></label><input id="pv-label" type="text" maxlength="120" autocomplete="off"></div>' : '',
    note: savingWords(),
    send: (c) => { const dd = V.draft; return sendWho(m, c, { region: dd && dd.box ? dd.box : box0, again: dd ? dd.again : null }); },
    opener: u.$('pv-who-b'),
  }).then((c) => {
    if (c) { told(); return; }
    /* back to the box, to move it or ask again */
    if (V.draft) { sheetState(); const b = u.$('pv-who-b'); if (b) b.focus({ preventScroll: true }); }
  });
}
/* "This is someone else": who the box really names, sent as ONE request */
function askReplace(k: Mark, start?: PersonChoice | null, again?: string | null): void {
  const m = cur(), paper = isPaper(m), admin = isAdmin();
  V.msg = ''; V.err = ''; V.done = null; V.link = null;
  personDialog({
    title: paper ? 'Whose name is it, then?' : 'Who is this, then?',
    lead: leadHtml(m, k.region, 'This box says <b>' + esc(k.name) + '</b>. Who is it really?'),
    confirm: (n) => (n ? 'Save: this is ' + n : 'Save'),
    exclude: [k.person],
    quick: quickIds(m, k.person),
    start: start || null,
    note: admin ? 'The box will name them at once.' : approveFirst() ? 'An administrator checks it before the family sees it. Until then the box stays as it is.' : 'The box will name them at once. Somebody with an account here is asked first; until then the box stays as it is.',
    send: (c) => sendWho(m, c, { replacing: k.person, again: again || null }),
    opener: CARD.querySelector<HTMLElement>('[data-else]'),
  }).then((c) => { if (c) told(); else if (V.hot) { const b = CARD.querySelector<HTMLElement>('[data-else]'); if (b) b.focus({ preventScroll: true }); } });
}
/* a turned-down request, asked again as it was (the box, the person or the details of someone new) */
function tryAgain(id: string): void {
  const m = cur(), x = (V.declined[m.id] || []).find((y) => y.id === id);
  if (!x) return;
  const choice: PersonChoice | null = x.newPerson && !x.person ? { newPerson: x.newPerson } : x.person && st.P[x.person] ? { personId: x.person } : null;
  const mark = (pid: string | null): Mark | undefined => layout(m).all.find((k) => !k.wait && !!pid && k.person === pid);
  if (x.op === 'replace') { const k = mark(x.replaces); if (k) { askReplace(k, choice, id); return; } V.err = replacedOf(x) + ' is no longer named on this picture, so there is nothing to change.'; redraw(); return; }
  if (x.op === 'remove') { if (x.person && mark(x.person)) removeTag(x.person); return; }
  if (x.op === 'move') { const k = mark(x.person); if (k) { startTagging({ moving: k }); if (x.region) { remember(); setBox(x.region); sheetState(); } } return; }
  startTagging({ box: x.region, choice, again: id, person: undefined });
}
function save(): void {
  const d = V.draft, m = cur(), btn = u.$('pv-save');
  if (!d || !d.box || !d.person || !btn) return;
  const person = d.person, before = tagsOf(m).find((t) => t.person === person.id) || null, label = u.$('pv-label', HTMLInputElement);
  const body: TagBody = { region: d.box };
  if (label) { const text = label.value.replace(/[<>]/g, '').trim(); if (text || (before && before.label)) body.label = text || null; }
  u.busy(btn, true, 'Saving…');
  const job: Promise<TagAnswer> = named(d.moving ? photosApi.move(m.id, person.id, body) : photosApi.add(m.id, person.id, body));
  job.then((a: TagAnswer) => {
    applied(m, a); addRecent(person.id);
    if (d.again) seeDeclined(d.again);
    V.done = { mediaId: m.id, personId: person.id, before, suggestionId: a.applied ? null : a.suggestionId || null, removed: false };
    V.link = null;
    V.msg = !a.applied ? (approveFirst() ? 'Thank you. An administrator will check it.' : 'Sent. ' + person.name + ' has an account here, so it shows once they or an administrator agree.') : d.moving ? 'Moved. The box of ' + person.name + ' is in its new place.' : 'Saved. Everyone in the family can now see that this is ' + person.name + '.';
    told();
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
  named(job).then((a) => {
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
  const m = cur(), p = st.P[personId], before = tagsOf(m).find((t) => t.person === personId) || null, admin = !approveFirst();
  if (!p) return;
  /* a removal applies at once, and may say why (kept with the change); where an administrator approves first a member's is a request and takes no reason */
  const why = admin ? '<div class="field"><label for="pv-reason">Why <span class="opt">(optional)</span></label><input id="pv-reason" type="text" maxlength="500" autocomplete="off"></div>' : '';
  u.ask(admin
    ? { title: 'Remove this name?', body: '<p><b>' + esc(p.name) + '</b> will no longer be named on this picture, and the picture leaves their profile. The picture itself stays. You can name them again at any time.</p>' + why, ok: 'Remove the name', danger: true }
    : { title: 'Ask to remove this name?', body: '<p>An administrator will be asked to take <b>' + esc(p.name) + '</b> off this picture. Until then nothing changes, and you can withdraw the request.</p>', ok: 'Ask to remove it' }).then((yes) => {
    if (!yes || !V.open || cur().id !== m.id) return;
    const input = u.$('pv-reason', HTMLInputElement), reason = input ? input.value.replace(/[<>]/g, '').trim() : '';
    named(photosApi.remove(m.id, personId, reason)).then((a) => {
      applied(m, a);
      V.hot = null;
      V.done = a.applied && before ? { mediaId: m.id, personId, before, suggestionId: null, removed: true } : null;
      V.msg = a.applied ? 'Removed. ' + p.name + ' is no longer named on this picture.' : 'Thank you. An administrator will check it before the name comes off.'; V.err = '';
      redraw(); say(V.msg);
    }, (e: StoreError) => { V.err = e.message; V.msg = ''; redraw(); });
  });
}
/* ---------- an administrator's review, on the picture (the box's card) and beside it ("Tags to check") ----------
   The same words in both places. Turning a request down needs a reason, which the member is told: "Not right" opens
   a labelled box under the buttons (3 to 300 characters) with a few reasons to start from. */
const REASONS = ['This is a different person', 'The box is in the wrong place', 'Already named in this picture', 'We need more to go on first'];
/* someone new, as proposed: years, sex, the relation and the member's words */
function proposalHtml(p: NewPersonProposal): string {
  const yrs = proposedYears(p), rel = p.relative, relP = rel ? st.P[rel.relativeId] : null;
  return '<div class="pv-prop">' + (yrs || p.sex ? '<p class="pv-prop-l">' + esc([yrs, p.sex === 'F' ? 'female' : p.sex === 'M' ? 'male' : ''].filter(Boolean).join(' · ')) + '</p>' : '') +
    (rel ? '<p class="pv-prop-l">They are ' + esc(relationWords(rel.relation)) + ' ' + (relP ? '<a href="#p-' + esc(relP.id) + '">' + esc(relP.name) + '</a>' : 'someone no longer in the tree') + '.</p>' : '') +
    (p.note ? '<p class="pv-prop-q"><span class="sr">In their words: </span><q>' + esc(p.note) + '</q></p>' : '') + '</div>';
}
/* an entry already in the tree that someone new may be: name, years, parents */
function candidateLine(c: Candidate): string {
  const p = st.P[c.personId], yrs = p ? u.when(p) : [c.born, c.died].some((x) => x != null) ? (c.born != null ? c.born : '?') + ' – ' + (c.died != null ? c.died : '') : '';
  const kin = p ? parentsLine(p) : c.parents.length ? 'child of ' + c.parents.join(' and ') : '';
  return '<span class="pv-cand-t">' + (p ? '<a href="#p-' + esc(c.personId) + '">' + esc(p.name) + '</a>' : '<b>' + esc(c.name) + '</b>') + (yrs || kin ? '<small>' + esc([yrs, kin].filter(Boolean).join(' · ')) + '</small>' : '') + '</span>';
}
function reasonHtml(id: string, at: string): string {
  const f = 'pv-why-' + at;
  return '<div class="pv-reason" data-reason="' + esc(id) + '"><label for="' + f + '">Why is it not right?</label><p class="hint" id="' + f + '-hint">The member who asked is told, in these words. 3 to 300 characters.</p>' +
    '<div class="pv-chips" role="group" aria-label="Reasons to start from">' + REASONS.map((r) => '<button type="button" class="pv-chip" data-chip="' + esc(r) + '">' + esc(r) + '</button>').join('') + '</div>' +
    '<textarea id="' + f + '" rows="2" maxlength="300" required aria-required="true" aria-describedby="' + f + '-hint ' + f + '-err">' + esc(V.whyText) + '</textarea><p class="field-err" id="' + f + '-err" hidden></p>' +
    '<div class="pv-dec"><button type="button" class="btn small" data-why-send="' + esc(id) + '">Turn it down</button><button type="button" class="btn quiet small" data-why-x>Cancel</button></div></div>';
}
function reviewHtml(w: PendingTag, at: 'c' | 'l'): string {
  const id = esc(w.id), open = V.why === w.id + at;
  const no = '<button type="button" class="btn quiet small" data-reject="' + id + '" aria-expanded="' + open + '">Not right</button>';
  let h = '';
  if (w.newPerson && !w.person) {
    const p = w.newPerson, cands = w.candidates.filter((c) => c.personId !== w.replaces);
    h += (at === 'l' || w.op === 'replace' ? '<p class="pv-prop-n"><i>' + esc(p.name) + '</i> <span>not in the tree yet</span></p>' : '') + proposalHtml(p);
    if (V.dup === w.id) {
      const same = cands.filter((c) => c.match === 'name');
      h += '<div class="pv-dup" role="group" aria-label="Someone of that name is in the tree"><p class="pv-dup-say">There is already ' + (same.length > 1 ? 'more than one person' : 'someone') + ' called <b>' + esc(p.name) + '</b> in the tree. Is it ' + (same.length > 1 ? 'one of them' : 'them') + '?</p>' +
        '<ul class="pv-cands">' + (same.length ? same : cands).slice(0, 5).map((c) => '<li>' + candidateLine(c) + '<button type="button" class="btn small" data-exist="' + id + '" data-person="' + esc(c.personId) + '">Tag this person instead<span class="sr">: ' + esc(c.name) + '</span></button></li>').join('') + '</ul>' +
        '<div class="pv-dec"><button type="button" class="btn quiet small" data-addnew="' + id + '" data-dup="1">No, this is someone else of the same name: add them</button><button type="button" class="linkish" data-undup="' + id + '">Back</button></div></div>';
    } else {
      if (cands.length) h += '<div class="pv-cand-box"><p class="pv-cand-h">Already in the tree?</p><ul class="pv-cands">' + cands.slice(0, 3).map((c) => '<li>' + candidateLine(c) + '<button type="button" class="btn quiet small" data-exist="' + id + '" data-person="' + esc(c.personId) + '">Tag this person instead<span class="sr">: ' + esc(c.name) + '</span></button></li>').join('') + '</ul></div>';
      h += '<div class="pv-dec"><button type="button" class="btn small" data-addnew="' + id + '">Add ' + esc(p.name) + ' to the tree and tag them</button>' + no + '</div>' +
        '<details class="pv-edit"><summary>Edit before adding</summary><div class="pv-edit-f">' +
        '<div class="field"><label for="pv-e-name-' + at + '">Their name</label><input id="pv-e-name-' + at + '" type="text" maxlength="120" autocomplete="off" value="' + esc(p.name) + '"></div>' +
        '<div class="pv-edit-2"><div class="field"><label for="pv-e-born-' + at + '">Born</label><input id="pv-e-born-' + at + '" type="text" maxlength="120" autocomplete="off" placeholder="about 1920" value="' + esc(p.born || '') + '"></div>' +
        '<div class="field"><label for="pv-e-died-' + at + '">Died</label><input id="pv-e-died-' + at + '" type="text" maxlength="120" autocomplete="off" value="' + esc(p.died || '') + '"' + (p.living ? ' disabled placeholder="living"' : '') + '></div></div>' +
        '<p class="field-err" id="pv-e-err-' + at + '" hidden></p><div class="pv-dec"><button type="button" class="btn small" data-addedit="' + id + '">Add as corrected and tag them</button></div></div></details>';
    }
  } else h += '<div class="pv-dec"><button type="button" class="btn small" data-approve="' + id + '">Approve</button>' + no + '</div>';
  if (open) h += reasonHtml(w.id, at);
  return '<div class="pv-review">' + h + '</div>';
}
function requestById(id: string): PendingTag | undefined { return pendingOf(cur()).find((w) => w.id === id); }
/* the corrected proposal of "Edit before adding" */
function corrected(w: PendingTag, at: string): NewPersonProposal | string {
  const p: NewPersonProposal = { ...(w.newPerson as NewPersonProposal) }, val = (s: string): string => { const e = u.$('pv-e-' + s + '-' + at, HTMLInputElement); return e ? e.value.replace(/\s+/g, ' ').trim() : ''; };
  p.name = val('name');
  const born = val('born'), died = p.living ? '' : val('died');
  if (born) p.born = born; else delete p.born;
  if (died) p.died = died; else delete p.died;
  const bad = proposalProblem(p);
  return bad ? bad.msg : p;
}
/* an administrator decides a request that waits, here on the picture; the picture is then read again */
function decide(w: PendingTag, d: TagDecision, btn: HTMLElement): void {
  const m = cur(), naming = !!(w.newPerson && !w.person) && d.decision === 'approve' && !('existingPersonId' in d && d.existingPersonId);
  const name = d.decision === 'approve' && d.person ? d.person.name : w.newPerson ? w.newPerson.name : whoOf(w);
  u.busy(btn, true, d.decision === 'approve' ? (naming ? 'Adding…' : 'Approving…') : 'Turning down…');
  photosApi.decide(w.id, d).then((out) => {
    const made = naming && out.personId ? out.personId : null;
    return (made ? newPeople() : Promise.resolve()).then(() => named(photosApi.view(m.id))).then((a) => {
      applied(m, a);
      V.hot = null; V.dup = null; V.why = null; V.whyText = ''; V.err = ''; V.done = null;
      V.link = made ? { href: '#p-' + made, text: 'Open ' + name + '’s profile' } : null;
      const tagged = d.decision === 'approve' && 'existingPersonId' in d && d.existingPersonId && st.P[d.existingPersonId] ? st.P[d.existingPersonId].name : '';
      V.msg = d.decision === 'reject' ? 'Turned down. The member who asked will be told why; nothing on the picture changes.'
        : made ? 'Added ' + name + ' to the tree and tagged them. Everyone in the family can now see it.'
          : tagged ? 'Tagged ' + tagged + ' instead. Nobody new was added to the tree.' : 'Approved. Everyone in the family can now see it.';
      redraw(); say(V.msg);
      const flash = u.$('pv-flash'); if (flash) { flash.scrollIntoView({ block: 'nearest' }); flash.focus({ preventScroll: true }); }
    });
  }).catch((e: StoreError) => {
    if (e.code === 'namesake_exists') {
      /* the explicit second step: tag someone of that name, or say it is someone else and add them anyway */
      V.dup = w.id; V.err = ''; redraw();
      const first = (CARD.hidden ? INFO : CARD).querySelector<HTMLElement>('.pv-dup [data-exist], .pv-dup [data-dup]'); if (first) first.focus({ preventScroll: true });
      say('There is already someone of that name in the tree. Tag them instead, or say it is someone else of the same name.');
      return;
    }
    if (e.code === 'reason_required') { u.busy(btn, false); whyError(e.message); return; }
    if ((e.code === 'already_decided' || e.status === 404) && V.waiting && V.waiting[m.id]) V.waiting[m.id] = V.waiting[m.id].filter((x) => x.id !== w.id);
    V.err = e.message; V.msg = ''; V.why = null; redraw();
  });
}
function whyBox(): HTMLTextAreaElement | null { return V.why ? u.$('pv-why-' + V.why.slice(-1), HTMLTextAreaElement) : null; }
function whyError(msg: string): void {
  const t = whyBox(); if (!t) return;
  const err = u.$(t.id + '-err');
  t.setAttribute('aria-invalid', 'true');
  if (err) { err.textContent = msg; err.hidden = false; }
  t.focus();
}
/* opens the reason box under the buttons of a request (on the card, 'c', or in the list, 'l') */
function openWhy(id: string, at: 'c' | 'l'): void {
  if (V.why === id + at) { const t = whyBox(); if (t) t.focus(); return; }
  V.why = id + at; V.whyText = '';
  if (at === 'c') drawCard(); else drawInfo();
  const t = whyBox(); if (t) { t.focus({ preventScroll: true }); t.scrollIntoView({ block: 'nearest' }); }
}
/* the review's buttons; true when the click was one of them */
function review(e: Event): boolean {
  const at: 'c' | 'l' = u.hit(e, '#pv-card') ? 'c' : 'l';
  const yes = u.hit(e, '[data-approve]'), no = u.hit(e, '[data-reject]'), exist = u.hit(e, '[data-exist]'), addnew = u.hit(e, '[data-addnew]'), edit = u.hit(e, '[data-addedit]'), undup = u.hit(e, '[data-undup]');
  const chip = u.hit(e, '[data-chip]'), send = u.hit(e, '[data-why-send]'), whyX = u.hit(e, '[data-why-x]');
  const w = (b: HTMLElement | null, key: string): PendingTag | undefined => (b ? requestById(b.dataset[key] || '') : undefined);
  if (yes) { const r = w(yes, 'approve'); if (r) decide(r, { decision: 'approve' }, yes); }
  else if (no) { const r = w(no, 'reject'); if (r) openWhy(r.id, at); }
  else if (exist) { const r = w(exist, 'exist'); if (r) decide(r, { decision: 'approve', existingPersonId: exist.dataset.person || '' }, exist); }
  else if (addnew) { const r = w(addnew, 'addnew'); if (r) decide(r, addnew.dataset.dup ? { decision: 'approve', allowDuplicate: true } : { decision: 'approve' }, addnew); }
  else if (edit) {
    const r = w(edit, 'addedit');
    if (r) {
      const p = corrected(r, at);
      if (typeof p === 'string') { const err = u.$('pv-e-err-' + at); if (err) { err.textContent = p; err.hidden = false; } const n = u.$('pv-e-name-' + at); if (n) n.focus(); }
      else decide(r, { decision: 'approve', person: p }, edit);
    }
  }
  else if (undup) { V.dup = null; redraw(); }
  else if (chip) { const t = whyBox(); if (t) { t.value = chip.dataset.chip || ''; V.whyText = t.value; t.removeAttribute('aria-invalid'); const err = u.$(t.id + '-err'); if (err) err.hidden = true; t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }
  else if (send) {
    const r = w(send, 'whySend'), t = whyBox(), why = t ? t.value.replace(/[<>]/g, '').trim() : '';
    if (!r) return true;
    if (why.length < 3) { whyError('Say in a few words why it is not right (at least 3 characters).'); return true; }
    decide(r, { decision: 'reject', note: why.slice(0, 300) }, send);
  }
  else if (whyX) { const was = V.why; V.why = null; V.whyText = ''; if (was && was.slice(-1) === 'c') drawCard(); else drawInfo(); const b = (was && was.slice(-1) === 'c' ? CARD : INFO).querySelector<HTMLElement>('[data-reject="' + CSS.escape(was ? was.slice(0, -1) : '') + '"]'); if (b) b.focus(); }
  else return false;
  return true;
}
/* the words in the reason box last through a redraw (a picture read again while it is open) */
DLG.addEventListener('input', (e) => { if (e.target instanceof HTMLTextAreaElement && /^pv-why-/.test(e.target.id)) { V.whyText = e.target.value; e.target.removeAttribute('aria-invalid'); } });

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
  const again = u.hit(e, '[data-again]'), seen = u.hit(e, '[data-seen]');
  const mark = (id: string | undefined): Mark | undefined => layout(m).all.find((k) => !k.wait && k.person === id);
  if (review(e)) return true;
  if (find) { const key = find.dataset.find || null; select(key === V.hot ? null : key, 'list'); }
  else if (point) startTagging({ person: point.dataset.point });
  else if (move) { const k = mark(move.dataset.move); if (k) startTagging({ moving: k }); }
  else if (other) { const k = mark(other.dataset.else); if (k) askReplace(k); }
  else if (remove) removeTag(remove.dataset.remove || '');
  else if (again) tryAgain(again.dataset.again || '');
  else if (seen) { seeDeclined(seen.dataset.seen || ''); redraw(); const b = u.$('pv-tag'); if (b) b.focus({ preventScroll: true }); }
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
  const t = u.hit(e, '[data-t]'), n = u.hit(e, '[data-n]'), d = V.draft;
  if (!d) return;
  if (n) nudge(n.dataset.n || '');
  else if (t && t.dataset.t === 'who') { if (d.person && !d.moving) { remember(); d.person = null; drawSheet(); } askWho(); }
  else if (t && t.dataset.t === 'cancel') stopTagging();
  else if (t && t.dataset.t === 'undo') undoDraft();
  else if (t && t.dataset.t === 'save') save();
  else if (t && t.dataset.t === 'middle') { remember(); setBox(defaultBox(0.5, 0.5)); drawSheet(); const b = u.$('pv-box'); if (b) b.focus({ preventScroll: true }); }
});

/* ---------- keys ---------- */
function typing(t: EventTarget | null): boolean { return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement; }
/* Escape: out of the tagging first, then the card of a chosen box, then out of the viewer */
function escape(): void {
  if (V.draft) stopTagging();
  else if (V.why || V.dup) { const was = V.why; V.why = null; V.dup = null; V.whyText = ''; redraw(); const b = was ? (was.slice(-1) === 'c' ? CARD : INFO).querySelector<HTMLElement>('[data-reject="' + CSS.escape(was.slice(0, -1)) + '"]') : null; if (b) b.focus(); }
  else if (V.hot) { const key = V.hot; select(null, 'picture'); refocus(key); } else closeViewer();
}
let escapedAt = 0;
/* what Tab can reach in the viewer now, in order */
function stops(): HTMLElement[] {
  return Array.from(DLG.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]')).filter((n) => !n.hasAttribute('disabled') && n.offsetParent !== null && getComputedStyle(n).visibility !== 'hidden');
}
/* On the document, in the capture phase: the keys work wherever the focus has got to while the viewer is open
   (but not in a question asked on top of it), and the search box's list of matches is still open when Escape is read. */
document.addEventListener('keydown', (e) => {
  if (!V.open || personDialogOpen() || (e.target instanceof Node && !DLG.contains(e.target) && e.target !== document.body)) return;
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
DLG.addEventListener('cancel', (e) => { e.preventDefault(); if (Date.now() - escapedAt > 200 && !personDialogOpen()) escape(); });
new ResizeObserver(() => { if (V.open) fit(); }).observe(STAGE);

/* ================= routes ================= */
addRoute({ match: 'photos', view: (n) => { photosPage(n); }, nav: 'photos', static: true });
addRoute({ match: /^photos-of-(.+)$/, view: (n, hit) => { photosPage(n, hit ? decodeURIComponent(hit[1]) : null); }, nav: 'photos', static: true });
addRoute({ match: 'gallery', view: () => { nav.go('photos', { replace: true }); }, nav: 'photos', static: true });
/* One picture's own address: the viewer over the Photos page, moving through every picture of the record. The page of
   the list that has it is asked for, and the ones on either side as the reader goes. */
addRoute({
  match: /^photo-(.+)$/, nav: 'photos', static: true,
  view: (n, hit) => {
    const id = hit ? decodeURIComponent(hit[1]) : '', say = photosPage(n), list = picturesAsked({ keep: id });
    list.find(id, PAGE).then((i) => {
      if (!A.current(n)) return;
      if (i < 0) { say('That picture is not in the record. It may have been removed.'); nav.set('photos', { state: null }); return; }
      openViewer(list, i, true);
    }, (e: StoreError) => { if (A.current(n) && e.code !== 'signin') say('That picture could not be fetched. ' + e.message); });
  },
});
