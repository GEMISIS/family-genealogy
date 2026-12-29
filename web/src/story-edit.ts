/* Writing a story, and editing one: one page for both, with the editor, the tools and the live list of sources a life
   story is written with too (story-desk.ts). Online only.

     #stories-write          a new story
     #stories-write-<id>     a draft of the reader's own that waits, or was turned down, changed and sent again
     #stories-edit-<slug>    a story that is up

   An administrator's save shows at once. Anyone else's is sent to the administrators: the step before it is sent
   asks for a line about it (and, for a new story, where it comes from), and nothing changes for the family until one
   of them approves it. What the tools ask for opens in a dialog (story-sheet.ts), so the text never moves under it.

   What is typed is kept in this tab (`sessionStorage`) until it is saved: a phone that drops the page and loads it
   again gives it back. Leaving with something unsaved asks first. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { approveFirst } from './hand.ts';
import { hold } from './hold.ts';
import { nav } from './nav.ts';
import { isWithdrawn, proposeApi } from './propose.ts';
import { sourceField, sourceWire } from './sourcefield.ts';
import type { SourceControl } from './sourcefield.ts';
import { store } from './store.ts';
import { DRAFT_LIMITS, draftOf, marksOfDoc, proposedOf, storiesApi, textOf, toDoc } from './stories-api.ts';
import type { NewPicture, StoryDoc, StorySave } from './stories-api.ts';
import { citedSources, draftSources, onlyGeneral, sourceTrouble, withoutTwins } from './story-sources.ts';
import type { DraftSource } from './story-sources.ts';
import { usedSources, writtenOut } from './story-sourcing.ts';
import { refsIn, storyDesk } from './story-desk.ts';
import { canDraw, needDrawing } from './story-needs.ts';
import { storyWording } from './story-wording.ts';
import { STORY_MAX, canonicalStory, parseStory, plainRuns, serialiseStory, storyRefs } from './story-md.ts';
import type { SourceMark } from './story-md.ts';
import { openSheet } from './story-sheet.ts';
import type { Sheet } from './story-sheet.ts';
import type { RichEditor } from './richtext.ts';
import type { SourceRef } from './profile-core.ts';
import type { FormError } from './ui.ts';
import type { Source, StoreError, Suggestion } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** write a story; `again`: the id of a draft of the reader's own to change and send again */
    storyWrite(seq: number, again?: string): void;
    /** edit a story that is up */
    storyEdit(seq: number, slug: string): void;
  }
}

const esc = u.esc;

/* ---------- what is kept in this tab until it is saved ---------- */

interface Kept { title: string; kicker: string; dek: string; hero: string; md: string; version: string; pictures: NewPicture[]; fresh: DraftSource[]; general: SourceMark[] }
const keyFor = (what: string): string => 'fh-story:' + (st.user ? st.user.sub : '') + ':' + what;
function keep(key: string, x: Kept | null): void { try { if (x) sessionStorage.setItem(key, JSON.stringify(x)); else sessionStorage.removeItem(key); } catch { /* a full or closed store: the page still has it */ } }
function kept(key: string): Kept | null {
  try {
    const x: unknown = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!x || typeof x !== 'object' || !('md' in x) || typeof x.md !== 'string') return null;
    const s = (k: string): string => { const val: unknown = Reflect.get(x, k); return typeof val === 'string' ? val : ''; };
    const pics: unknown = Reflect.get(x, 'pictures'), whole: unknown = Reflect.get(x, 'general');
    return { title: s('title'), kicker: s('kicker'), dek: s('dek'), hero: s('hero'), md: x.md, version: s('version'), pictures: (Array.isArray(pics) ? pics as NewPicture[] : []).filter((p) => p && typeof p.uploadId === 'string'), fresh: draftSources(Reflect.get(x, 'fresh')), general: (Array.isArray(whole) ? whole : []).filter((m): m is SourceMark => typeof m === 'number' || typeof m === 'string') };
  } catch { return null; }
}

/* ---------- leaving with something unsaved ---------- */

/* the page being written, while it is on the screen */
let live: { dirty(): boolean; busy(): boolean; forget(): void; route: string; root: HTMLElement } | null = null;
const here = (): typeof live => { if (live && !live.root.isConnected) live = null; return live; };
let asking = false;
/* `go`: carries on to where the reader was going */
function askLeave(go: () => void): void {
  const l = here();
  if (!l || asking || l.busy()) return;
  asking = true;
  u.ask({ title: 'Leave without saving?', body: '<p>What you wrote has not been saved.</p>', ok: 'Leave without saving', cancel: 'Keep writing' }).then((yes) => {
    asking = false;
    if (!yes) return;
    l.forget();
    live = null;
    go();
  });
}
if (st.api) {
  document.addEventListener('click', (e) => {
    const l = here(), a = u.hit<HTMLAnchorElement>(e, 'a[href]');
    if (!l || !a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (a.target && a.target !== '_self') || (!l.dirty() && !l.busy())) return;
    const to = nav.routeOf(a.getAttribute('href'));
    if (to === null || to === l.route) return;
    e.preventDefault(); e.stopPropagation();
    askLeave(() => { nav.go(to); });
  }, true);
  /* Back: the address has changed already, so it is put back before the question is asked */
  nav.first(() => {
    const l = here();
    if (!l || (!l.dirty() && !l.busy())) return false;
    nav.set(l.route, { push: true });
    askLeave(() => { history.back(); });
    return true;
  });
  /* signing out: asked before the session is ended, for nothing of it is kept afterwards */
  A.leaving = (go) => { const l = here(); if (l && (l.dirty() || l.busy())) askLeave(go); else go(); };
  window.addEventListener('beforeunload', (e) => { const l = here(); if (l && (l.dirty() || l.busy())) e.preventDefault(); });
}

/* ---------- the page ---------- */

const GUIDE = '<details class="se-guide"><summary>What makes a good story</summary><ul>' + [
  'Something happens in it: an event, a journey, a quarrel, a mystery, a turning point.',
  'It is a good read for someone who never met these people. Begin where it gets interesting, not with a date of birth.',
  'It may be about several people. The details of one person’s life belong on that person’s own page.',
  'Say how it is known: put a source after what it supports, and say so plainly where you are guessing.',
].map((x) => '<li>' + x + '</li>').join('') + '</ul></details>';

/** What the page is opened with. */
interface Start {
  kind: 'new' | 'edit';
  /** the story being changed: its address, and the version it was read at */
  slug: string;
  version: string;
  doc: StoryDoc;
  /** the reader's own draft this is another version of */
  old: Suggestion | null;
  route: string;
}

const blank = (): StoryDoc => ({ slug: '', title: '', people: [], body: [] });

v.storyWrite = (seq, again) => {
  if (!again) { open(seq, { kind: 'new', slug: '', version: '', doc: blank(), old: null, route: 'stories-write' }); return; }
  u.loading('Opening your story…');
  store.mySuggestions().then((list) => {
    if (!A.current(seq)) return;
    const s = list.find((x) => x.id === again), draft = draftOf(s);
    if (!s || !draft || s.status === 'approved' || isWithdrawn(s)) {
      const up = s && s.status === 'approved', slug = draft ? toDoc(draft).slug : '';
      u.show('<div class="wrap narrow"><div class="page-h"><h1>This story cannot be changed here</h1><p>' + (up ? 'It has been approved and is up. You can change it on its own page.' : 'It is not among the stories you have sent that still wait for an administrator.') + '</p></div><p class="actions">' + (up && slug ? '<a class="btn" href="#s-' + esc(slug) + '">Open the story</a>' : '<a class="btn" href="#stories">Back to the stories</a>') + '<a class="btn quiet" href="#mine">My suggestions</a></p></div>');
      u.title('Write a story');
      return;
    }
    const doc = toDoc(proposedOf(s)), base = s.proposed && typeof s.proposed.base === 'string' ? s.proposed.base : '';
    const go = (): void => { if (A.current(seq)) open(seq, { kind: base ? 'edit' : 'new', slug: base ? doc.slug : '', version: base, doc, old: s, route: 'stories-write-' + encodeURIComponent(again) }); };
    /* a change that says nothing of the sources of the whole story leaves the story's own: they are shown, and kept */
    const own = !base || doc.general ? Promise.resolve() : storiesApi.story(doc.slug).then((now) => { doc.general = now.general || []; }, () => undefined);
    own.then(() => {
      const marks = [...marksOfDoc(doc), ...(doc.general || [])];
      return storiesApi.sources(marks.filter((m): m is number => typeof m === 'number')).then((found) => { doc.sources = found; doc.fresh = withoutTwins(doc.fresh || [], marks, found); });
    }).then(go);
  }, (e: StoreError) => { if (A.current(seq)) u.problem('Your story could not be opened', e, () => { A.route(); }); });
};
v.storyEdit = (seq, slug) => {
  u.loading('Opening the story…');
  storiesApi.fresh(slug).then((doc) => {
    if (!A.current(seq)) return;
    if (doc.slug && doc.slug !== slug) { slug = doc.slug; nav.set('stories-edit-' + slug); } /* the story has moved since: its address now */
    open(seq, { kind: 'edit', slug, version: doc.version || '', doc, old: null, route: 'stories-edit-' + slug });
  }, (e: StoreError) => { if (A.current(seq)) u.problem(e.status === 404 ? 'Story not found' : 'This story could not be opened', e.status === 404 ? { message: 'There is no story at this address. It may have been renamed.' } : e, e.status === 404 ? null : () => { A.route(); }); });
};

const keptAs = (from: Start): string => keyFor(from.old ? 'draft:' + from.old.id : from.slug || 'new');

/* the people and pictures the story, and what was typed of it, name are read before the page is drawn */
function open(seq: number, from: Start): void {
  const { doc } = from, back = kept(keptAs(from)), named = [doc, back && { hero: back.hero }, back && back.md], beside = { pictures: doc.gallery, waiting: doc.waiting };
  if (canDraw(named, beside)) { page(seq, from); return; }
  needDrawing(named, beside).then(() => { if (A.current(seq)) page(seq, from); }, (e: StoreError) => { if (A.current(seq)) u.problem('This story could not be opened', e, () => { A.route(); }); });
}

function page(seq: number, from: Start): void {
  const admin = !!st.user && !approveFirst(), { doc, old } = from, isNew = from.kind === 'new', waits = !!old && old.status === 'pending';
  const was = doc.markdown ?? serialiseStory(textOf(doc)), key = keptAs(from);
  const first: Kept = { title: doc.title, kicker: doc.kicker || '', dek: doc.dek || '', hero: doc.hero ? 'picture:' + doc.hero : '', md: was, version: from.version, pictures: [], fresh: doc.fresh || [], general: onlyGeneral([...(doc.general || []), ...(doc.fresh || []).map((d) => d.ref)], citedSources(parseStory(was))) };
  const back = kept(key);
  let now: Kept = back || first, version = back && back.version ? back.version : from.version, ed: RichEditor | null = null, busy = false, ended = false;

  const title = isNew ? (old ? 'Change your story' : 'Write a story') : admin ? 'Edit this story' : old ? 'Change your suggestion' : 'Suggest a change to this story';
  const lead = isNew
    ? (old ? (waits ? 'This is the story you sent. Change what you like and send it again: the administrators then read this version in place of the old one.' : 'This story was not approved as it was. Change what you like and send it again.') : 'Tell it as you would at the table. ' + (admin ? 'It shows on the site as soon as you save it.' : 'When you send it, an administrator reads it before the family sees it.'))
    : admin ? 'Your changes show on the site as soon as you save them.' : 'Change the story as you think it should read. An administrator looks at what you changed before the family sees it.';
  u.show('<div class="wrap se-page"><p class="sto-back"><a href="' + (isNew ? '#stories' : '#s-' + esc(from.slug)) + '"><span aria-hidden="true">←</span> ' + (isNew ? 'All stories' : 'Back to the story') + '</a></p>' +
    '<div class="page-h"><h1>' + title + '</h1><p>' + lead + '</p></div>' +
    (old && old.note && !waits ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(old.note) + '</p>' : '') + GUIDE +
    (back ? '<p class="flash se-back" role="status"><span>What you had written and not saved is back.</span> <button type="button" class="btn quiet small" id="se-undo">' + (isNew && !old ? 'Start again' : 'Go back to the saved story') + '</button></p>' : '') +
    '<form id="se-form" class="form se-form" novalidate>' + u.formTop() +
    u.field({ id: 'se-title', label: 'Title', required: true, value: now.title, attrs: ' maxlength="' + DRAFT_LIMITS.title + '" autocomplete="off"', cls: 'se-title' }) +
    u.field({ id: 'se-kicker', label: 'A line above the title', optional: true, value: now.kicker, hint: 'A few words: the family, a place or a year.', attrs: ' maxlength="80" autocomplete="off"' }) +
    u.field({ id: 'se-dek', label: 'One line about it', optional: true, value: now.dek, hint: 'Shown under the title and in the list of stories.', attrs: ' maxlength="' + DRAFT_LIMITS.dek + '" autocomplete="off"' }) +
    '<div class="se-cover" id="se-cover"></div>' +
    '<div class="field se-text"><span class="se-l" id="se-text-l">The story</span><div class="rt" id="se-text"><p class="rt-wait" role="status">Opening the editor…</p></div><p class="field-err" id="se-text-err" hidden></p></div>' +
    '<section class="se-srcs" id="se-srcs" tabindex="-1" aria-labelledby="se-srcs-l"><h2 id="se-srcs-l">Sources</h2><p class="field-err" id="se-srcs-err" hidden></p><div class="se-srcs-b" id="se-srcs-b"></div></section></form>' +
    '<div class="se-bar"><span class="se-bar-s" id="se-state" role="status"></span><button type="button" class="btn quiet" id="se-no">Cancel</button><button type="submit" form="se-form" class="btn" id="se-save" disabled>' + (admin ? 'Save' : old ? 'Send it again…' : 'Send…') + '</button></div><p class="sr" id="se-live" role="status"></p></div>');
  u.title(title);
  const root = u.main.querySelector<HTMLElement>('.se-page') as HTMLElement, form = u.el('se-form', HTMLFormElement), save = u.el('se-save', HTMLButtonElement), box = u.el('se-text');
  const alive = (): boolean => !ended && A.current(seq) && root.isConnected;
  const say = (words: string): void => { u.el('se-live').textContent = words; };

  /* ---- what is on the page now ---- */
  const oneLine = (id: string): string => u.val(id).replace(/\s+/g, ' ');
  function read(): Kept {
    const md = desk.markdown();
    return { title: oneLine('se-title'), kicker: oneLine('se-kicker'), dek: oneLine('se-dek'), hero: now.hero, md, version, pictures: desk.pictures(md, now.hero), fresh: desk.book.fresh(), general: desk.book.general() };
  }
  const same = (a: Kept, b: Kept): boolean => a.title === b.title && a.kicker === b.kicker && a.dek === b.dek && a.hero === b.hero && JSON.stringify(usedSources(a.md, a.fresh, a.general)) === JSON.stringify(usedSources(b.md, b.fresh, b.general)) && (a.md === b.md || canonicalStory(a.md) === canonicalStory(b.md));
  const dirty = (): boolean => alive() && !same(read(), first);
  const store_ = u.debounce(() => { if (!alive() || busy) return; const x = read(), changed = !same(x, first); keep(key, changed ? x : null); u.el('se-state').textContent = changed ? 'Not saved yet' : ''; }, 300);
  live = { dirty, busy: () => busy, forget: () => { ended = true; keep(key, null); }, route: from.route, root };
  form.addEventListener('input', store_);
  if (back) u.el('se-undo').addEventListener('click', () => {
    u.ask({ title: 'Take back what you wrote?', body: '<p>What you had written and not saved is thrown away.</p>', ok: 'Throw it away', cancel: 'Keep it', danger: true }).then((yes) => { if (yes && alive()) { ended = true; keep(key, null); live = null; A.route(); } });
  });
  u.el('se-no').addEventListener('click', () => { const to = isNew ? 'stories' : 's-' + from.slug; if (dirty()) askLeave(() => { nav.go(to); }); else { live = null; keep(key, null); nav.go(to); } });

  /* ---- the text, its tools, its pictures and its sources (story-desk.ts) ---- */
  /* everyone in the story as it stands, for what is offered first */
  const people = (): string[] => { const named = storyRefs(parseStory(desk.markdown())).people; return doc.people.concat(named).filter((id, i, l) => l.indexOf(id) === i); };
  const desk = storyDesk({
    words: storyWording(admin), max: STORY_MAX, label: 'The story', box, list: u.el('se-srcs-b'), was, now: now.md, known: doc.sources || {}, fresh: now.fresh, general: now.general, pictures: now.pictures, waiting: doc.waiting, gallery: doc.gallery,
    people, alive, say, changed: () => { store_(); },
  }), { book } = desk, mediaOf = desk.picture;

  /* ---- the cover ---- */
  function drawCover(): void {
    const m = now.hero ? mediaOf(now.hero) : null, at = u.el('se-cover');
    at.innerHTML = '<span class="se-l">Cover picture <span class="opt">(optional)</span></span>' + (m ? '<img src="' + esc(m.src) + '" alt="' + esc(m.alt) + '">' : '') +
      '<span class="se-cover-b"><button type="button" class="btn quiet small" data-cover="pick">' + (m ? 'Choose another' : 'Add a cover picture') + '</button>' + (now.hero ? '<button type="button" class="btn quiet small" data-cover="off">Take it off</button>' : '') + '</span>';
  }
  u.el('se-cover').addEventListener('click', (e) => {
    const b = u.hit<HTMLElement>(e, '[data-cover]');
    if (!b) return;
    const done = (): void => { drawCover(); store_(); const x = u.el('se-cover').querySelector<HTMLElement>('[data-cover="pick"]'); if (x) x.focus({ preventScroll: true }); };
    if (b.dataset.cover === 'off') { now = { ...now, hero: '' }; done(); return; }
    desk.choosePicture('The cover picture', 'Use this picture', (ref) => { now = { ...now, hero: ref }; done(); });
  });
  drawCover();

  /* ---- the editor ---- */
  desk.open().then((opened) => {
    if (!opened) return;
    ed = opened;
    save.disabled = false;
    store_();
    book.draw();
    const view = ed.view;
    new MutationObserver((_r, o) => { if (root.isConnected) return; o.disconnect(); ended = true; if (!view.isDestroyed) view.destroy(); }).observe(u.main, { childList: true });
    const top = document.querySelector<HTMLElement>('.top'), size = (): void => { root.style.setProperty('--se-top', (top ? Math.round(top.getBoundingClientRect().height) : 0) + 'px'); };
    size();
    if (top && 'ResizeObserver' in window) { const o = new ResizeObserver(() => { if (root.isConnected) size(); else o.disconnect(); }); o.observe(top); }
    if (isNew && !old && !back && window.matchMedia('(pointer: fine)').matches) u.el('se-title').focus({ preventScroll: true });
  }, () => { if (alive()) box.innerHTML = '<p class="field-err" role="alert">The editor could not be opened. Load the page again: what you wrote before is kept.</p>'; });

  /* ---- saving ---- */
  /** What is sent, with what is wrong pushed onto `errs`. */
  function body(errs: FormError[]): StorySave {
    const x = read(), refs = storyRefs(parseStory(x.md)), before = storyRefs(parseStory(was)).people;
    if (x.title.length < DRAFT_LIMITS.titleMin) errs.push({ id: 'se-title', msg: 'Give the story a title.' });
    for (const [id, val, what] of [['se-title', x.title, 'The title'], ['se-kicker', x.kicker, 'The line above the title'], ['se-dek', x.dek, 'The line about it']] as const) if (/[<>]/.test(val)) errs.push({ id, msg: what + ' must be plain text: leave out < and >.' });
    if (!parseStory(x.md).some((b) => b.type === 'p')) errs.push({ id: 'se-text', msg: 'Write the story: at least one paragraph.' });
    else if (x.md.length > STORY_MAX) errs.push({ id: 'se-text', msg: 'The story is too long to save: it can have at most ' + STORY_MAX.toLocaleString('en-US') + ' characters.' });
    if (refsIn(x.md).concat(x.hero || []).some((ref) => !mediaOf(ref))) errs.push({ id: 'se-text', msg: 'A picture of the story is not there any more. Remove it, or add it again.' });
    /* the people the story is about follow its text: who is newly named joins them, who is no longer named leaves */
    const about = isNew ? refs.people : doc.people.filter((id) => refs.people.includes(id) || !before.includes(id)).concat(refs.people.filter((id) => !before.includes(id) && !doc.people.includes(id)));
    /* a new picture with no caption of its own is kept among the photos with the one it has here */
    const captions = new Map(parseStory(x.md).flatMap((b) => (b.type === 'picture' ? [[b.ref, plainRuns(b.caption).replace(/[<>]/g, '').slice(0, 400)] as [string, string]] : [])));
    const out: StorySave = { title: x.title, markdown: x.md, kicker: x.kicker, dek: x.dek, hero: x.hero.replace(/^picture:/, '') };
    if (about.length && about.join() !== doc.people.join()) out.people = about.slice(0, 60);
    if (x.pictures.length) out.pictures = x.pictures.map((p) => ({ ...p, ...(!p.caption && captions.get('upload:' + p.uploadId) ? { caption: captions.get('upload:' + p.uploadId) } : {}) }));
    const used = usedSources(x.md, x.fresh, x.general), whole = used.general.filter((m): m is number => typeof m === 'number'), had = (doc.general || []).filter((n) => first.general.includes(n));
    if (used.fresh.length) out.sources = used.fresh;
    /* the list as it is to be: said only when it is another, so that a change of the text alone leaves it */
    if (isNew ? whole.length : old || whole.join() !== had.join()) out.generalSources = whole;
    if (!isNew) out.version = version;
    return out;
  }
  function refused(e: StoreError, f: HTMLFormElement, b?: StorySave): void {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    const src = sourceTrouble(e.code, e.message || '', (b && b.sources) || [], citedSources(parseStory(b ? b.markdown : '')));
    if (src) {
      /* it is put right on the page: the step before sending closes */
      if (f !== form) { const x = document.querySelector<HTMLElement>('.se-dlg [data-se="close"]'); if (x) x.click(); }
      u.showErrors(form, [{ id: src.at === 'list' ? 'se-srcs' : 'se-text', msg: src.msg }]);
      return;
    }
    const msg = (e.message || 'The story could not be saved. Try again.').replace(/^line \d+: /, ''), text = msg.charAt(0).toUpperCase() + msg.slice(1);
    u.showErrors(f, [{ id: f === form && e.code === 'invalid_upload' ? 'se-text' : '', msg: text }]);
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!ed || busy || !ed.settle()) return;
    /* a picture pasted into the text may not have been looked up yet: then it is, and Save is pressed again */
    const unread = desk.lookUp(desk.markdown(), now.hero);
    if (unread) { unread.then(() => { if (alive()) form.requestSubmit(); }, () => { if (alive()) u.showErrors(form, [{ id: '', msg: 'The pictures of the story could not be checked. Try again.' }]); }); return; }
    const errs: FormError[] = [], b = body(errs);
    if (u.showErrors(form, errs)) return;
    if (same(read(), first) && !old) { done('Nothing had changed.', false); return; }
    if (admin) send(b, form, () => { busy = true; const off = hold(root, save, 'Saving…'); return () => { busy = false; off(); }; }); else sendStep(b);
  });
  function send(b: StorySave, f: HTMLFormElement, lock: () => () => void): void {
    const free = lock();
    storiesApi.save(isNew ? null : from.slug, b).then((r) => {
      const go = (): void => { free(); if (alive()) { if (r.published) done(isNew ? 'Saved. The story is up.' : 'Saved.', true, r.story.slug); else sent(r.suggestion, b.title); } };
      if (r.published) { store.invalidate(); A.reloadIndex().then(go, go); } else go();
    }, (e: StoreError) => {
      free();
      if (!alive()) return;
      if (e.code === 'changed_since') movedOn(b, f, lock); else refused(e, f, b);
    });
  }
  /* it is up: back to the story */
  function done(words: string, saved: boolean, slug = from.slug): void {
    ended = true; live = null; keep(key, null);
    if (saved || words) st.flash = isNew && !saved ? null : words;
    nav.go(slug ? 's-' + slug : 'stories');
  }

  /* the step before a member's story is sent */
  function sendStep(b: StorySave): void {
    let src: SourceControl | null = null;
    const who = st.user ? (st.user.givenName + ' ' + st.user.familyName).trim() : '';
    /* a new story is sent with a source: one of its new ones, else one of the record it cites; without either, it is asked for */
    const given = b.sources || [], marks: SourceMark[] = [...citedSources(parseStory(b.markdown)).map((c) => c.mark), ...(b.generalSources || [])];
    const spare = isNew && !given.length ? writtenOut(marks, book.source) : null, ask = isNew && !given.length && !spare;
    const sheet: { s: Sheet | null } = { s: null };
    openSheet({
      title: isNew ? 'Send your story' : 'Send your change', ok: old ? 'Send it again' : 'Send it', wide: false,
      body: '<p class="note">An administrator reads it before the family sees it. You can follow it under My suggestions.</p>' +
        u.field({ id: 'se-sum', label: isNew ? 'What is the story about, in a sentence?' : 'What did you change, and why?', required: true, value: old ? old.summary : '', attrs: ' maxlength="300" autocomplete="off"' }) +
        (ask ? sourceField('se-from', { legend: 'Where does the story come from?', empty: true }) : ''),
      wire: (s) => {
        sheet.s = s;
        if (ask) src = sourceWire('se-from');
        u.el('se-sum').focus();
      },
      submit: (s) => {
        const errs: FormError[] = [], summary = oneLine('se-sum');
        if (summary.length < 3) errs.push({ id: 'se-sum', msg: isNew ? 'Say in a sentence what the story is about.' : 'Say in a few words what you changed.' });
        const refs = src ? src.check(errs) : [];
        if (u.showErrors(s.form, errs)) return;
        const go = (): void => {
          const all = [...given, ...(spare ? [spare] : []), ...refs.map((r) => plainSource(r, who, book.source))];
          send({ ...b, summary, ...(all.length ? { sources: all } : {}) }, s.form, () => { busy = true; const off = s.lock('Sending…'); return () => { busy = false; off(); }; });
        };
        /* a source of the record chosen here goes along as the record has it, so that it is found again */
        const n = refs.flatMap((r) => (r.kind === 'existing' && !book.source(r.n) ? [r.n] : []));
        if (!n.length) { go(); return; }
        busy = true;
        const off = s.lock('Sending…');
        storiesApi.sources(n).then((found) => { book.learn(found); }).then(() => { busy = false; off(); if (s.dlg.isConnected) go(); });
      },
    });
  }
  /* a member's story is with the administrators */
  function sent(s: Suggestion, name: string): void {
    ended = true; live = null; keep(key, null);
    /* a change to a draft: the new version is with them, so the one that waited is taken back */
    const taken: Promise<string> = old && waits ? proposeApi.withdraw(old.id).then(() => '', (e: StoreError) => (e.code === 'already_decided' ? 'An administrator had already decided the earlier version, so it stands as it was; this one was sent as well.' : 'The earlier version could not be taken back, so the administrators have both.')) : Promise.resolve('');
    taken.then((left) => {
      if (!A.current(seq)) return;
      const open_ = document.querySelector<HTMLElement>('.se-dlg [data-se="close"]');
      if (open_) open_.click();
      u.show('<div class="wrap narrow se-sent"><div class="page-h"><h1>Thank you</h1><p>' + (isNew ? '“' + esc(name) + '” has been sent to the administrators. The family sees it once one of them has read and approved it.' : 'Your change to “' + esc(name) + '” has been sent to the administrators. The story stays as it is until one of them approves it.') + '</p><p>You can see it waiting, change it or take it back under My suggestions.</p>' + (left ? '<p class="note">' + esc(left) + '</p>' : '') + '</div>' +
        '<p class="actions"><a class="btn" href="#mine">See it waiting</a>' + (isNew ? '<a class="btn quiet" href="#stories">Back to the stories</a>' : '<a class="btn quiet" href="#s-' + esc(from.slug) + '">Back to the story</a>') + '</p></div>');
      window.scrollTo(0, 0);
      u.main.focus({ preventScroll: true });
      void s;
    });
  }
  /* somebody else saved the story meanwhile */
  function movedOn(b: StorySave, f: HTMLFormElement, lock: () => () => void): void {
    storiesApi.fresh(from.slug).then((d) => {
      if (!alive()) return;
      openSheet({
        title: 'The story has changed meanwhile', ok: admin ? 'Save mine all the same' : 'Send mine all the same', cancel: 'Go back to my text',
        body: '<p>Someone else changed this story while you had it open, so yours has not been ' + (admin ? 'saved' : 'sent') + '. Nothing you wrote is lost.</p><p>If you ' + (admin ? 'save yours, it takes the place of what they wrote' : 'send yours, the administrators compare it with what they wrote') + '. To keep both, look at what the story says now and bring over what is new.</p>' +
          '<details class="se-more"><summary>See what it says now</summary><div class="se-now" tabindex="0"></div></details>',
        wire: (s) => { const box_ = s.dlg.querySelector<HTMLElement>('.se-now'); if (box_) v.storyPreview(d, box_); },
        submit: (s) => {
          s.close();
          version = d.version || '';
          const next = { ...b, version };
          if (admin) send(next, form, () => { busy = true; const off = hold(root, save, 'Saving…'); return () => { busy = false; off(); }; });
          else sendStep(next);
        },
      });
      void f; void lock;
    }, (e: StoreError) => { if (alive()) refused(e, form); });
  }
}

/* "How do you know?" as the source a suggestion is sent with */
function plainSource(r: SourceRef, who: string, known: (m: SourceMark) => Source | null): { title: string; url?: string; citation?: string } {
  if (r.kind === 'link') return { title: r.title, url: r.url };
  if (r.kind === 'citation') return { title: r.title, citation: r.citation };
  if (r.kind === 'existing') return writtenOut([r.n], known) || { title: known(r.n)?.title || 'Source ' + r.n + ' of the family record', citation: 'Source ' + r.n + ' of the family record' + (r.note ? ': ' + r.note : '') };
  return { title: 'Told by ' + (who || 'the writer'), citation: r.note || 'From their own memory' };
}

if (st.api) {
  addRoute({ match: 'stories-write', view: (n) => { v.storyWrite(n); }, nav: 'stories' });
  /* a draft of the reader's own, by the id of the suggestion that carries it */
  addRoute({ match: /^stories-write-(.+)$/, view: (n, m) => { v.storyWrite(n, m ? decodeURIComponent(m[1]) : ''); }, nav: 'stories' });
  addRoute({ match: /^stories-edit-(.+)$/, view: (n, m) => { v.storyEdit(n, m ? decodeURIComponent(m[1]) : ''); }, nav: 'stories' });
}
