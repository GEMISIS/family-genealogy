/* Writing a story, and editing one: one page for both, with the rich editor the life story has (richtext.ts), wider
   by what a story may hold (story-text.ts). Online only.

     #stories-write          a new story
     #stories-write-<id>     a draft of the reader's own that waits, or was turned down, changed and sent again
     #stories-edit-<slug>    a story that is up

   An administrator's save shows at once. Anyone else's is sent to the administrators: the step before it is sent
   asks for a line about it (and, for a new story, where it comes from), and nothing changes for the family until one
   of them approves it. What the tools ask for opens in a dialog (story-sheet.ts), so the text never moves under it.

   What is typed is kept in this tab (`sessionStorage`) until it is saved: a phone that drops the page and loads it
   again gives it back. Leaving with something unsaved asks first. */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { hold } from './hold.ts';
import { lifeApi } from './life-api.ts';
import { nav } from './nav.ts';
import { parentsLine, personPicker } from './personfield.ts';
import { isWithdrawn, proposeApi } from './propose.ts';
import { sourceField, sourceWire } from './sourcefield.ts';
import type { SourceControl } from './sourcefield.ts';
import { store } from './store.ts';
import { journeyCard, journeyRoute, journeyWhen, journeysApi } from './journey.ts';
import type { JourneyBrief } from './journey.ts';
import { DRAFT_LIMITS, draftOf, storiesApi, textOf, toDoc } from './stories-api.ts';
import type { NewPicture, StoryDoc, StorySave } from './stories-api.ts';
import { personCard, placeCard } from './stories.ts';
import { pictureSheet } from './story-pictures.ts';
import type { ChosenPicture } from './story-pictures.ts';
import { pictureSrc } from './story-api.ts';
import { STORY_MAX, canonicalStory, parseStory, plainRuns, rewriteStory, storyRefs } from './story-md.ts';
import { openSheet, sheetOpen } from './story-sheet.ts';
import type { Sheet } from './story-sheet.ts';
import type { RichEditor } from './richtext.ts';
import type { EditorView } from 'prosemirror-view';
import type { SourceRef } from './profile-core.ts';
import type { FormError } from './ui.ts';
import type { LightPerson, Media, Source, StoreError, Suggestion, VisitEntry } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** write a story; `again`: the id of a draft of the reader's own to change and send again */
    storyWrite(seq: number, again?: string): void;
    /** edit a story that is up */
    storyEdit(seq: number, slug: string): void;
  }
}

const esc = u.esc;
const P = (id: string): LightPerson | undefined => st.P[id];
const known = <T>(x: T | null | undefined): x is T => x != null;

type Lib = { rich: typeof import('./richtext.ts'); text: typeof import('./story-text.ts') };
let lib: Promise<Lib> | null = null;
function editor(): Promise<Lib> {
  if (!lib) {
    const p = Promise.all([import('./richtext.ts'), import('./story-text.ts')]).then(([rich, text]) => ({ rich, text }));
    lib = p;
    p.catch(() => { lib = null; reloadIfUpdated(); });
  }
  return lib;
}

/* ---------- what is kept in this tab until it is saved ---------- */

interface Kept { title: string; kicker: string; dek: string; hero: string; md: string; version: string; pictures: NewPicture[] }
const keyFor = (what: string): string => 'fh-story:' + (st.user ? st.user.sub : '') + ':' + what;
function keep(key: string, x: Kept | null): void { try { if (x) sessionStorage.setItem(key, JSON.stringify(x)); else sessionStorage.removeItem(key); } catch { /* a full or closed store: the page still has it */ } }
function kept(key: string): Kept | null {
  try {
    const x: unknown = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!x || typeof x !== 'object' || !('md' in x) || typeof x.md !== 'string') return null;
    const s = (k: string): string => { const val: unknown = Reflect.get(x, k); return typeof val === 'string' ? val : ''; };
    const pics: unknown = Reflect.get(x, 'pictures');
    return { title: s('title'), kicker: s('kicker'), dek: s('dek'), hero: s('hero'), md: x.md, version: s('version'), pictures: Array.isArray(pics) ? (pics as NewPicture[]) : [] };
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
      u.show('<div class="wrap narrow"><div class="page-h"><h1>This story cannot be changed here</h1><p>' + (up ? 'It has been approved and is up. You can suggest a change to it on its own page.' : 'It is not among the stories you have sent that still wait for an administrator.') + '</p></div><p class="actions">' + (up && slug ? '<a class="btn" href="#s-' + esc(slug) + '">Open the story</a>' : '<a class="btn" href="#stories">Back to the stories</a>') + '<a class="btn quiet" href="#mine">My suggestions</a></p></div>');
      u.title('Write a story');
      return;
    }
    const doc = toDoc(s.proposed), base = s.proposed && typeof s.proposed.base === 'string' ? s.proposed.base : '';
    open(seq, { kind: base ? 'edit' : 'new', slug: base ? doc.slug : '', version: base, doc, old: s, route: 'stories-write-' + encodeURIComponent(again) });
  }, (e: StoreError) => { if (A.current(seq)) u.problem('Your story could not be opened', e, () => { A.route(); }); });
};
v.storyEdit = (seq, slug) => {
  u.loading('Opening the story…');
  storiesApi.fresh(slug).then((doc) => {
    if (A.current(seq)) open(seq, { kind: 'edit', slug, version: doc.version || '', doc, old: null, route: 'stories-edit-' + slug });
  }, (e: StoreError) => { if (A.current(seq)) u.problem(e.status === 404 ? 'Story not found' : 'This story could not be opened', e.status === 404 ? { message: 'There is no story at this address. It may have been renamed.' } : e, e.status === 404 ? null : () => { A.route(); }); });
};

function open(seq: number, from: Start): void {
  const admin = !!st.user && st.user.isAdmin, { doc, old } = from, isNew = from.kind === 'new', waits = !!old && old.status === 'pending';
  const was = doc.markdown ?? canonicalStory(textOf(doc)), key = keyFor(old ? 'draft:' + old.id : from.slug || 'new');
  const first: Kept = { title: doc.title, kicker: doc.kicker || '', dek: doc.dek || '', hero: doc.hero ? 'picture:' + doc.hero : '', md: was, version: from.version, pictures: [] };
  const back = kept(key);
  const added = new Map<string, NewPicture & { url: string }>();
  (back ? back.pictures : []).forEach((p) => { if (p && typeof p.uploadId === 'string') added.set(p.uploadId, { ...p, url: store.uploadHref(p.uploadId) }); });
  let now: Kept = back || first, version = back && back.version ? back.version : from.version, ed: RichEditor | null = null, busy = false, ended = false;
  const visits = new Map<string, VisitEntry>(), journeys = new Map<string, JourneyBrief>(), sources: Record<number, Source> = { ...(doc.sources || {}) };

  const title = isNew ? (old ? 'Change your story' : 'Write a story') : admin ? 'Edit this story' : old ? 'Change your suggestion' : 'Suggest a change to this story';
  const lead = isNew
    ? (old ? (waits ? 'This is the story you sent. Change what you like and send it again: the administrators then read this version in place of the old one.' : 'This story was not approved as it was. Change what you like and send it again.') : 'Tell it as you would at the table. ' + (admin ? 'It shows on the site as soon as you save it.' : 'When you send it, an administrator reads it before the family sees it.'))
    : admin ? 'Your changes show on the site as soon as you save them.' : 'Change the story as you think it should read. An administrator looks at what you changed before the family sees it.';
  u.show('<div class="wrap se-page"><p class="sto-back"><a href="' + (isNew ? '#stories' : '#s-' + esc(from.slug)) + '"><span aria-hidden="true">←</span> ' + (isNew ? 'All stories' : 'Back to the story') + '</a></p>' +
    '<div class="page-h"><h1>' + title + '</h1><p>' + lead + '</p></div>' +
    (old && old.note && !waits ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(old.note) + '</p>' : '') + GUIDE +
    (back ? '<p class="flash se-back" role="status"><span>What you had written and not saved is back.</span> <button type="button" class="btn quiet small" id="se-undo">' + (isNew && !old ? 'Start again' : 'Go back to the saved story') + '</button></p>' : '') +
    '<form id="se-form" class="form se-form" novalidate>' + u.formTop() +
    '<div class="se-cover" id="se-cover"></div>' +
    u.field({ id: 'se-kicker', label: 'A line above the title', optional: true, value: now.kicker, hint: 'A few words: the family, a place or a year.', attrs: ' maxlength="80" autocomplete="off"' }) +
    u.field({ id: 'se-title', label: 'Title', required: true, value: now.title, attrs: ' maxlength="' + DRAFT_LIMITS.title + '" autocomplete="off"', cls: 'se-title' }) +
    u.field({ id: 'se-dek', label: 'One line about it', optional: true, value: now.dek, hint: 'Shown under the title and in the list of stories.', attrs: ' maxlength="' + DRAFT_LIMITS.dek + '" autocomplete="off"' }) +
    '<div class="field se-text"><span class="se-l" id="se-text-l">The story</span><div class="rt" id="se-text"><p class="rt-wait" role="status">Opening the editor…</p></div><p class="field-err" id="se-text-err" hidden></p></div></form>' +
    '<div class="se-bar"><span class="se-bar-s" id="se-state" role="status"></span><button type="button" class="btn quiet" id="se-no">Cancel</button><button type="submit" form="se-form" class="btn" id="se-save" disabled>' + (admin ? 'Save' : old ? 'Send it again…' : 'Send…') + '</button></div><p class="sr" id="se-live" role="status"></p></div>');
  u.title(title);
  const root = u.main.querySelector<HTMLElement>('.se-page') as HTMLElement, form = u.el('se-form', HTMLFormElement), save = u.el('se-save', HTMLButtonElement), box = u.el('se-text');
  const alive = (): boolean => !ended && A.current(seq) && root.isConnected;
  const say = (words: string): void => { u.el('se-live').textContent = words; };

  /* ---- what is on the page now ---- */
  const oneLine = (id: string): string => u.val(id).replace(/\s+/g, ' ');
  function read(): Kept {
    const md = ed ? ed.value() : now.md, used = new Set(refsIn(md).concat(now.hero));
    return { title: oneLine('se-title'), kicker: oneLine('se-kicker'), dek: oneLine('se-dek'), hero: now.hero, md, version, pictures: [...added.values()].filter((p) => used.has('upload:' + p.uploadId)).map(({ url: _url, ...p }) => p) };
  }
  const same = (a: Kept, b: Kept): boolean => a.title === b.title && a.kicker === b.kicker && a.dek === b.dek && a.hero === b.hero && (a.md === b.md || canonicalStory(a.md) === canonicalStory(b.md));
  const dirty = (): boolean => alive() && !same(read(), first);
  const store_ = u.debounce(() => { if (!alive() || busy) return; const x = read(), changed = !same(x, first); keep(key, changed ? x : null); u.el('se-state').textContent = changed ? 'Not saved yet' : ''; }, 300);
  live = { dirty, busy: () => busy, forget: () => { ended = true; keep(key, null); }, route: from.route, root };
  form.addEventListener('input', store_);
  if (back) u.el('se-undo').addEventListener('click', () => {
    u.ask({ title: 'Take back what you wrote?', body: '<p>What you had written and not saved is thrown away.</p>', ok: 'Throw it away', cancel: 'Keep it', danger: true }).then((yes) => { if (yes && alive()) { ended = true; keep(key, null); live = null; A.route(); } });
  });
  u.el('se-no').addEventListener('click', () => { const to = isNew ? 'stories' : 's-' + from.slug; if (dirty()) askLeave(() => { nav.go(to); }); else { live = null; keep(key, null); nav.go(to); } });

  /* ---- pictures ---- */
  function mediaOf(ref: string): { src: string; alt: string } | null {
    if (ref.startsWith('upload:')) { const p = added.get(ref.slice(7)); return p ? { src: p.url, alt: p.caption || 'The new picture' } : null; }
    const id = ref.slice(8), m: Media | undefined = st.M[id];
    if (m) return { src: u.full(m), alt: m.caption || 'A picture' };
    const w = (doc.waiting || {})[id];
    return w ? { src: pictureSrc(id), alt: w.caption || 'The new picture' } : null;
  }
  /* everyone in the story as it stands, for what is offered first */
  const people = (): string[] => { const named = storyRefs(parseStory(ed ? ed.value() : now.md)).people; return doc.people.concat(named).filter((id, i, l) => l.indexOf(id) === i); };
  const take = (p: ChosenPicture): void => { if (p.added) added.set(p.added.uploadId, p.added); };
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
    pictureSheet({ title: 'The cover picture', ok: 'Use this picture', people: people(), admin, closed: () => undefined, chosen: (p) => { take(p); now = { ...now, hero: p.ref }; done(); } });
  });
  drawCover();

  /* ---- the tools ---- */
  let L: Lib | null = null;
  /* back to the text, where the cursor was, when a dialog closes without adding anything */
  const toText = (view: EditorView): (() => void) => () => { if (!view.isDestroyed) view.focus(); };
  function press(tool: string, view: EditorView): void {
    if (!L || sheetOpen()) return;
    const t = L.text;
    if (tool === 'picture') pictureSheet({ title: 'Add a picture', ok: 'Add it to the story', people: people(), admin, closed: toText(view), chosen: (p) => { take(p); t.insertBlock(view, t.pictureNode(p.ref, p.caption.replace(/\s+/g, ' ').trim())); say('Picture added. Its caption is under it.'); } });
    else if (tool === 'person') personSheet(t, view);
    else if (tool === 'source') sourceSheet(t, view);
    else if (tool === 'place') {
      const near = new Set(people()), list = [...visits.values()].map((e) => ({ e, n: (e.people || []).filter((q) => near.has(q.id)).length })).sort((a, b) => b.n - a.n).map((x) => x.e);
      listSheet(t, view, 'place', 'Add a place to visit', 'Find a place', 'The record has no places to visit yet.', list.map((e) => ({ id: e.id, title: e.title, line: [e.institution, e.town, e.region].filter(Boolean).join(' · ') })), 'Why it matters to this story');
    } else {
      const near = new Set(people()), list = [...journeys.values()].map((j) => ({ j, n: j.people.filter((q) => near.has(q)).length })).sort((a, b) => b.n - a.n).map((x) => x.j);
      listSheet(t, view, 'journey', 'Add a journey', 'Find a journey', 'The record has no journeys yet.', list.map((j) => ({ id: j.id, title: j.title, line: [journeyWhen(j), journeyRoute(j)].filter(Boolean).join(' · ') })), 'What it is to this story');
    }
  }
  const NOTE_MAX = DRAFT_LIMITS.note;
  const noteField = (label: string, value = ''): string => u.field({ id: 'se-note', label, optional: true, value, attrs: ' maxlength="' + NOTE_MAX + '" autocomplete="off"' });
  /* a link to someone, or their card */
  function personSheet(t: Lib['text'], view: EditorView): void {
    const at = t.chosenWords(view.state), radio = (val: string, on: boolean, words: string, small: string): string => '<label class="srcf-opt"><input type="radio" name="se-how" value="' + val + '"' + (on ? ' checked' : '') + '><span><b>' + words + '</b><small>' + small + '</small></span></label>';
    const some = people().map(P).filter(known).slice(0, 8);
    let who: { id: string; name: string } | null = at && at.person ? P(at.person) || null : null;
    const pk: { p: ReturnType<typeof personPicker> | null } = { p: null };
    openSheet({
      title: at && at.person ? 'This link' : 'Add a person', ok: at && at.person ? 'Save the link' : 'Add', closed: toText(view),
      body: '<div class="srcf-opts" role="radiogroup" aria-label="How to show them">' +
        radio('link', true, at ? 'Make “' + esc(at.words.length > 40 ? at.words.slice(0, 38) + '…' : at.words) + '” a link' : 'Write their name here, as a link', 'It opens their page.') + radio('card', false, 'Show their card', 'Their picture, name and years, after this paragraph.') + '</div>' +
        (some.length && !(at && at.person) ? '<div class="se-quick" role="group" aria-label="In this story already"><span class="note">In this story already</span>' + some.map((p) => '<button type="button" class="pv-chip" data-who="' + esc(p.id) + '" title="' + esc([u.when(p), parentsLine(p)].filter(Boolean).join(' · ')) + '">' + esc(p.name) + '</button>').join('') + '</div>' : '') +
        '<div class="field" id="se-person"></div><div id="se-card-note" hidden>' + noteField('A line about them in this story') + '</div>' + (at && at.person ? '<p><button type="button" class="btn quiet small" id="se-unlink">Take the link away</button></p>' : ''),
      wire: (s) => {
        pk.p = personPicker(u.el('se-person'), { id: 'se-who-i', label: 'Who', value: who ? P(who.id) || null : null, onChange: (p) => { who = p ? { id: p.id, name: p.name } : null; } });
        s.form.addEventListener('change', (e) => { if (e.target instanceof HTMLInputElement && e.target.name === 'se-how') u.el('se-card-note').hidden = e.target.value !== 'card'; });
        s.form.addEventListener('click', (e) => {
          const b = u.hit<HTMLElement>(e, '[data-who]'), p = b ? P(b.dataset.who || '') : null;
          if (p && pk.p) { who = { id: p.id, name: p.name }; pk.p.set(p); s.ok.focus({ preventScroll: true }); }
          if (at && u.hit(e, '#se-unlink')) { s.close(); t.unlink(view, at); }
        });
        if (!who) pk.p.input.focus();
      },
      submit: (s) => {
        const card = !!s.form.querySelector('input[name="se-how"][value="card"]:checked'), note = oneLine('se-note');
        if (!who) { u.showErrors(s.form, [{ id: 'se-who-i', msg: 'Find the person: type their name and choose them from the list.' }]); return; }
        const chosen = who;
        s.close();
        if (card) { t.insertBlock(view, t.cardNode('person', chosen.id, note)); say('Card added.'); } else t.linkPerson(view, at, chosen.id, chosen.name);
      },
    });
  }
  /* the mark of a source of the record: those the pages of the story's people cite come first */
  function sourceSheet(t: Lib['text'], view: EditorView): void {
    let pick = 0, mine = 0;
    const row = (x: Source): string => '<li><button type="button" class="srcf-hit" data-n="' + esc(x.n) + '" aria-pressed="' + (pick === x.n) + '"><span class="n">' + esc(x.n) + '</span><span>' + esc(x.title) + '</span></button></li>';
    openSheet({
      title: 'Add a source', ok: 'Add this source', wide: true, closed: toText(view),
      body: '<p class="note">A small number is put after the words before the cursor. It opens the source.</p><div class="field"><label for="se-src-q">Find a source</label><input type="search" id="se-src-q" autocomplete="off" spellcheck="false" placeholder="Words of its title, or its number"></div>' +
        '<p class="note" id="se-src-l" role="status">Looking…</p><ul class="srcf-hits" id="se-src"></ul>',
      wire: (s) => {
        const q = u.el('se-src-q', HTMLInputElement), list = u.el('se-src'), label = u.el('se-src-l');
        const show = (found: Source[], words: string): void => { found.forEach((x) => { sources[x.n] = x; }); list.innerHTML = found.map(row).join(''); label.textContent = words; };
        const cited = (): void => {
          const my = ++mine, ids = people().slice(0, 12), used = storyRefs(parseStory(ed ? ed.value() : '')).sources;
          Promise.all([storiesApi.sources(used), ...ids.map((id) => store.person(id).then((d): Record<number, Source> => Object.fromEntries((d.sources || []).map((x) => [x.n, x])), (): Record<number, Source> => ({})))]).then((all) => {
            if (my !== mine || !s.dlg.isConnected) return;
            const found = new Map<number, Source>();
            all.forEach((r) => { Object.values(r).forEach((x) => { found.set(x.n, x); }); });
            if (found.size) { show([...found.values()].slice(0, 60), 'Sources of this story and of the people in it'); return; }
            store.sources({ limit: 30, offset: 0 }).then((r) => { if (my === mine && s.dlg.isConnected) show(r.sources, r.sources.length ? 'Sources of the record. Type to find others.' : 'The record has no sources yet.'); }, () => { if (my === mine) label.textContent = 'Type to find a source.'; });
          });
        };
        const search = u.debounce(() => {
          const typed = q.value.trim();
          if (!typed) { cited(); return; }
          const my = ++mine, n = /^\d{1,7}$/.test(typed) ? Number(typed) : 0;
          Promise.all([n ? lifeApi.source(n).then((d) => (d ? [d.source] : []), (): Source[] => []) : Promise.resolve<Source[]>([]), store.sources({ q: typed, limit: 30, offset: 0 }).then((r) => r.sources)]).then(([one, many]) => {
            if (my !== mine || !s.dlg.isConnected) return;
            const found = one.concat(many.filter((x) => !one.some((y) => y.n === x.n)));
            show(found, found.length ? found.length + (found.length === 1 ? ' source' : ' sources') : 'No source of the record has that number or those words in its title.');
          }, (e: StoreError) => { if (my === mine) label.textContent = e.message; });
        }, 200);
        q.addEventListener('input', search);
        q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = list.querySelector<HTMLElement>('[data-n]'); if (b) { b.click(); b.focus(); } } });
        list.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '[data-n]'); if (!b) return; pick = Number(b.dataset.n); list.querySelectorAll('[data-n]').forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); }); });
        cited();
        if (window.matchMedia('(pointer: fine)').matches) q.focus();
      },
      submit: (s) => {
        if (!pick) { u.showErrors(s.form, [{ id: 'se-src-q', msg: 'Choose a source first: press the one you want.' }]); return; }
        s.close();
        t.insertSource(view, pick);
        say('Source ' + pick + ' added.');
      },
    });
  }
  /* a place to visit or a journey, from the record's own */
  function listSheet(t: Lib['text'], view: EditorView, kind: 'place' | 'journey', heading: string, find: string, none: string, items: { id: string; title: string; line: string }[], noteLabel: string): void {
    let pick = '';
    openSheet({
      title: heading, ok: items.length ? 'Add it to the story' : '', cancel: items.length ? 'Cancel' : 'Close', wide: true, closed: toText(view),
      body: items.length ? '<div class="field"><label for="se-q">' + find + '</label><input type="search" id="se-q" autocomplete="off" spellcheck="false" placeholder="Words of its name"></div><ul class="srcf-hits se-list" id="se-list"></ul><p class="note" id="se-none" role="status"></p>' + noteField(noteLabel) : '<p class="note">' + none + '</p>',
      wire: (s) => {
        if (!items.length) return;
        const q = u.el('se-q', HTMLInputElement), list = u.el('se-list');
        const draw = (): void => {
          const want = q.value.toLowerCase().split(/\s+/).filter(Boolean), hits = items.filter((x) => want.every((w) => (x.title + ' ' + x.line).toLowerCase().includes(w)));
          list.innerHTML = hits.slice(0, 40).map((x) => '<li><button type="button" class="srcf-hit" data-id="' + esc(x.id) + '" aria-pressed="' + (x.id === pick) + '"><span><b>' + esc(x.title) + '</b>' + (x.line ? '<small>' + esc(x.line) + '</small>' : '') + '</span></button></li>').join('');
          u.el('se-none').textContent = hits.length ? (hits.length > 40 ? 'The first 40 of ' + hits.length + ': type to find others.' : '') : 'Nothing matches that.';
        };
        q.addEventListener('input', draw);
        q.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
        list.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '[data-id]'); if (!b) return; pick = b.dataset.id || ''; list.querySelectorAll('[data-id]').forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); }); });
        draw();
        if (window.matchMedia('(pointer: fine)').matches) q.focus();
        void s;
      },
      submit: (s) => {
        if (!pick) { u.showErrors(s.form, [{ id: 'se-q', msg: 'Choose one first: press the one you want.' }]); return; }
        const note = oneLine('se-note');
        s.close();
        t.insertBlock(view, t.cardNode(kind, pick, note));
        say('Card added.');
      },
    });
  }
  function changeNote(view: EditorView, at: number): void {
    const node = view.state.doc.nodeAt(at);
    if (!node || sheetOpen()) return;
    openSheet({
      title: 'Words on this card', ok: 'Save the words', closed: toText(view), body: noteField(node.attrs.card === 'person' ? 'A line about them in this story' : node.attrs.card === 'place' ? 'Why it matters to this story' : 'What it is to this story', String(node.attrs.note)),
      wire: () => { u.el('se-note').focus(); },
      submit: (s) => { const note = oneLine('se-note'); s.close(); view.dispatch(view.state.tr.setNodeMarkup(at, null, { ...node.attrs, note })); },
    });
  }

  /* ---- the editor ---- */
  const figs: Media[] = [];
  const said = storyRefs(parseStory(now.md));
  Promise.all([editor(), storiesApi.visit(), journeysApi.list().then((l) => l, (): JourneyBrief[] => []), storiesApi.sources(said.sources.filter((n) => !sources[n]))]).then(([m, vis, js, src]) => {
    if (!alive()) return;
    L = m;
    (vis ? vis.entries : []).forEach((e) => { visits.set(e.id, e); });
    js.forEach((j) => { journeys.set(j.id, j); });
    Object.assign(sources, src);
    ed = m.rich.mountRichText(box, {
      value: was, label: 'The story', onChange: store_,
      ext: m.text.storyText({
        picture: mediaOf,
        card: (kind, id, note) => { if (kind === 'person') return personCard(id, note); if (kind === 'place') { const e = visits.get(id); return e ? placeCard({ figs }, e, { note }) : ''; } const j = journeys.get(id); return j ? journeyCard(j, { note, noMap: true, noLink: true }) : ''; },
        source: (n) => (sources[n] ? sources[n].title : ''),
        note: changeNote, press, say,
      }),
    });
    if (now.md !== was) ed.replace(now.md);
    save.disabled = false;
    store_();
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
    if (!isNew) out.version = version;
    return out;
  }
  function refused(e: StoreError, f: HTMLFormElement): void {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    const msg = (e.message || 'The story could not be saved. Try again.').replace(/^line \d+: /, ''), text = msg.charAt(0).toUpperCase() + msg.slice(1);
    u.showErrors(f, [{ id: f === form && e.code === 'invalid_upload' ? 'se-text' : '', msg: text }]);
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!ed || busy || !ed.settle()) return;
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
      if (e.code === 'changed_since') movedOn(b, f, lock); else refused(e, f);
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
    const who = st.user ? (st.user.givenName + ' ' + st.user.familyName).trim() : '', prior = old && old.sources[0] ? old.sources[0] : null;
    const sheet: { s: Sheet | null } = { s: null };
    openSheet({
      title: isNew ? 'Send your story' : 'Send your change', ok: old ? 'Send it again' : 'Send it', wide: false,
      body: '<p class="note">An administrator reads it before the family sees it. You can follow it under My suggestions.</p>' +
        u.field({ id: 'se-sum', label: isNew ? 'What is the story about, in a sentence?' : 'What did you change, and why?', required: true, value: old ? old.summary : '', attrs: ' maxlength="300" autocomplete="off"' }) +
        (isNew ? (prior ? '<label class="pe-radio"><input type="checkbox" id="se-src-same" checked> It comes from where you said before: ' + esc(prior.title) + '</label>' : '') + '<div id="se-src-new"' + (prior ? ' hidden' : '') + '>' + sourceField('se-from', { legend: 'Where does the story come from?', empty: true }) + '</div>' : ''),
      wire: (s) => {
        sheet.s = s;
        if (isNew) src = sourceWire('se-from');
        const again = u.$('se-src-same', HTMLInputElement);
        if (again) again.addEventListener('change', () => { u.el('se-src-new').hidden = again.checked; });
        u.el('se-sum').focus();
      },
      submit: (s) => {
        const errs: FormError[] = [], summary = oneLine('se-sum'), again = u.$('se-src-same', HTMLInputElement);
        if (summary.length < 3) errs.push({ id: 'se-sum', msg: isNew ? 'Say in a sentence what the story is about.' : 'Say in a few words what you changed.' });
        const refs = src && !(again && again.checked) ? src.check(errs) : [];
        if (u.showErrors(s.form, errs)) return;
        const from_ = again && again.checked && old ? old.sources.map(({ title: t, url, citation }) => ({ title: t, ...(url ? { url } : {}), ...(citation ? { citation } : {}) })) : refs.map((r) => plainSource(r, who, sources));
        send({ ...b, summary, ...(from_.length ? { sources: from_ } : {}) }, s.form, () => { busy = true; const off = s.lock('Sending…'); return () => { busy = false; off(); }; });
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

/* every picture a text shows, as it refers to it */
function refsIn(md: string): string[] { return parseStory(md).flatMap((b) => (b.type === 'picture' ? [b.ref] : [])); }

/* "How do you know?" as the source a suggestion is sent with */
function plainSource(r: SourceRef, who: string, titles: Record<number, Source>): { title: string; url?: string; citation?: string } {
  const x = r as { kind: string; n?: number; url?: string; title?: string; citation?: string; note?: string; quote?: string };
  if (x.kind === 'link') return { title: x.title || x.url || '', url: x.url };
  if (x.kind === 'citation') return { title: x.title || '', citation: x.citation };
  if (x.kind === 'existing' || x.n) return { title: titles[Number(x.n)]?.title || 'Source ' + x.n + ' of the family record', citation: 'Source ' + x.n + ' of the family record' + (x.note ? ': ' + x.note : '') };
  return { title: 'Told by ' + (who || 'the writer'), citation: x.note || 'From their own memory' };
}
void rewriteStory;

if (st.api) {
  addRoute({ match: 'stories-write', view: (n) => { v.storyWrite(n); }, nav: 'stories' });
  /* a draft of the reader's own, by the id of the suggestion that carries it */
  addRoute({ match: /^stories-write-(.+)$/, view: (n, m) => { v.storyWrite(n, m ? decodeURIComponent(m[1]) : ''); }, nav: 'stories' });
  addRoute({ match: /^stories-edit-(.+)$/, view: (n, m) => { v.storyEdit(n, m ? decodeURIComponent(m[1]) : ''); }, nav: 'stories' });
}
