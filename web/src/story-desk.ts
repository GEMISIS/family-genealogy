/* Writing in the format of a story: the text in the rich editor (richtext.ts, story-text.ts), its pictures, cards and
   links, the dialogs its tools open (story-sheet.ts, so the text never moves under them), and the live list of its
   sources (story-sourcing.ts). The page that writes a story (story-edit.ts) and the popup a life story is written in
   (profile-story.ts) both use it, and give it its boxes, what it starts from, and what is said of what is written
   (story-wording.ts); what is saved, and how, is theirs. Online only.

   The people and pictures the text names are read, by id, before the editor is opened; one that comes later (a card
   just added, or pasted) keeps its place until it is read (story-needs.ts). */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import { st, u } from './core.ts';
import { parentsLine, peopleReady, personPicker } from './personfield.ts';
import { needPictures, pictureOf, pictureSaid } from './photos-api.ts';
import { canDraw, later, needDrawing } from './story-needs.ts';
import type { Beside } from './story-needs.ts';
import { namedBy } from './story-named.ts';
import { store } from './store.ts';
import { journeyCard, journeyRoute, journeyWhen, journeysApi } from './journey.ts';
import type { JourneyBrief } from './journey.ts';
import { DRAFT_LIMITS, storiesApi } from './stories-api.ts';
import type { NewPicture } from './stories-api.ts';
import { personCard, placeCard } from './story-draw.ts';
import { sourceBook } from './story-sourcing.ts';
import type { Book } from './story-sourcing.ts';
import type { DraftSource } from './story-sources.ts';
import { pictureSheet } from './story-pictures.ts';
import type { ChosenPicture } from './story-pictures.ts';
import { pictureSrc } from './story-api.ts';
import { parseStory, storyRefs } from './story-md.ts';
import type { CardKind, SourceMark } from './story-md.ts';
import { openSheet, sheetOpen } from './story-sheet.ts';
import type { Wording } from './story-wording.ts';
import type { RichEditor } from './richtext.ts';
import type { EditorView } from 'prosemirror-view';
import type { LightPerson, Media, Source, VisitEntry } from './types.ts';

const esc = u.esc;
const P = (id: string): LightPerson | undefined => st.P[id];
const known = <T>(x: T | null | undefined): x is T => x != null;
const line = (id: string): string => u.val(id).replace(/\s+/g, ' ');

/* stands for a picture that is still being read */
const HOLD = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#';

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

export interface DeskOptions {
  words: Wording;
  /** the most characters it can have */
  max: number;
  /** what the text is called for a screen reader ("The story") */
  label: string;
  /** where the editor goes, and where the list of the sources is drawn */
  box: HTMLElement;
  list: HTMLElement;
  /** the text as it is saved, and as it is gone on with (what was typed before and not saved) */
  was: string;
  now: string;
  /** the records already read, the new sources, those of the whole, and the new pictures it starts with */
  known: Record<number, Source>;
  fresh: readonly DraftSource[];
  general: readonly SourceMark[];
  pictures: readonly NewPicture[];
  /** new pictures that wait with a draft already sent */
  waiting?: Record<string, Media>;
  /** pictures of the record that came with what is being changed */
  gallery?: Record<string, Media> | null;
  /** the people it is about, those its text names included: what is theirs is offered first */
  people(): string[];
  /** who is in a new picture to begin with */
  tagged?: readonly string[];
  alive(): boolean;
  say(words: string): void;
  /** something that is saved has changed */
  changed(): void;
}
export interface Desk {
  book: Book;
  /** opens the editor in its box, with all its tools; null when the reader has gone meanwhile. Rejects when it cannot be loaded. */
  open(): Promise<RichEditor | null>;
  /** the text as it stands */
  markdown(): string;
  /** the picture behind a reference, or null when it is not there any more */
  picture(ref: string): { src: string; alt: string } | null;
  /** reads the pictures `md` (and the cover) name that have not been looked up, before `picture` is asked about them;
      null when there are none */
  lookUp(md: string, cover?: string): Promise<void> | null;
  /** the new pictures `md` places, or that `also` refers to, as they are sent */
  pictures(md: string, also?: string): NewPicture[];
  /** the dialog that chooses a picture for another place than the text (a story's cover) */
  choosePicture(title: string, ok: string, chosen: (ref: string) => void): void;
  /** the whole text as it would be copied */
  copy(): { html: string; text: string };
}

/** Every picture a text shows, as it refers to it. */
export const refsIn = (md: string): string[] => parseStory(md).flatMap((b) => (b.type === 'picture' ? [b.ref] : []));

export function storyDesk(o: DeskOptions): Desk {
  const { it } = o.words, NOTE: Record<CardKind, string> = { person: 'A line about them in this ' + it, place: 'Why it matters to this ' + it, journey: 'What it is to this ' + it };
  const added = new Map<string, NewPicture & { url: string }>(o.pictures.map((p) => [p.uploadId, { ...p, url: store.uploadHref(p.uploadId) }]));
  const visits = new Map<string, VisitEntry>(), journeys = new Map<string, JourneyBrief>();
  let ed: RichEditor | null = null, L: Lib | null = null;
  const markdown = (): string => (ed ? ed.value() : o.now);

  const book = sourceBook({
    words: o.words, box: o.list, markdown, people: o.people, say: o.say, changed: o.changed,
    editor: () => (ed && L ? { view: ed.view, text: L.text } : null),
  }, { known: o.known, fresh: o.fresh, general: o.general });

  /* ---- pictures ---- */
  function mediaOf(ref: string): { src: string; alt: string } | null {
    if (ref.startsWith('upload:')) { const p = added.get(ref.slice(7)); return p ? { src: p.url, alt: p.caption || 'The new picture' } : null; }
    const id = ref.slice(8), m = pictureOf(id);
    if (m) return { src: u.full(m) || '', alt: m.caption || 'A picture' };
    const w = (o.waiting || {})[id];
    if (w) return { src: pictureSrc(id), alt: w.caption || 'The new picture' };
    if (pictureSaid(id)) return null;
    /* pasted in: it keeps its place, and is put there when it has been read */
    const held = HOLD + encodeURIComponent(id);
    needPictures([id]).then(() => {
      o.box.querySelectorAll<HTMLImageElement>('img[src="' + held + '"]').forEach((img) => {
        const now = mediaOf(ref);
        if (now) { img.src = now.src; img.alt = now.alt; return; }
        const gone = document.createElement('p'); gone.className = 'st-gone'; gone.textContent = 'This picture is not there any more. Remove it, or choose another.'; img.replaceWith(gone);
      });
    }, () => undefined);
    return { src: held, alt: 'A picture' };
  }
  const lookUp = (md: string, cover?: string): Promise<void> | null => {
    const ids = namedBy(md, { hero: cover }).media.filter((id) => !pictureSaid(id) && !(o.waiting || {})[id]);
    return ids.length ? needPictures(ids) : null;
  };
  const pictureFor = (title: string, ok: string, closed: () => void, chosen: (p: ChosenPicture) => void): void => {
    pictureSheet({ title, ok, people: o.people(), words: o.words, tagged: o.tagged, alive: o.alive, closed, chosen: (p) => { if (p.added) added.set(p.added.uploadId, p.added); chosen(p); } });
  };

  /* ---- the tools ---- */
  /* back to the text, where the cursor was, when a dialog closes without adding anything */
  const toText = (view: EditorView): (() => void) => () => { if (!view.isDestroyed) view.focus(); };
  function press(tool: string, view: EditorView): void {
    if (!L || sheetOpen()) return;
    const t = L.text, near = new Set(o.people()), nearest = <T>(all: T[], who: (x: T) => string[]): T[] => all.map((x) => ({ x, n: who(x).filter((id) => near.has(id)).length })).sort((a, b) => b.n - a.n).map((y) => y.x);
    if (tool === 'picture') pictureFor('Add a picture', 'Add it to the ' + it, toText(view), (p) => { t.insertBlock(view, t.pictureNode(p.ref, p.caption.replace(/\s+/g, ' ').trim())); o.say('Picture added. Its caption is under it.'); });
    else if (tool === 'person') personSheet(t, view);
    else if (tool === 'source') book.cite(view);
    else if (tool === 'place') listSheet(t, view, 'place', 'Add a place to visit', 'Find a place', 'The record has no places to visit yet.', nearest([...visits.values()], (e) => (e.people || []).map((q) => q.id)).map((e) => ({ id: e.id, title: e.title, line: [e.institution, e.town, e.region].filter(Boolean).join(' · ') })));
    else listSheet(t, view, 'journey', 'Add a journey', 'Find a journey', 'The record has no journeys yet.', nearest([...journeys.values()], (j) => j.people).map((j) => ({ id: j.id, title: j.title, line: [journeyWhen(j), journeyRoute(j)].filter(Boolean).join(' · ') })));
  }
  const noteField = (label: string, value = ''): string => u.field({ id: 'se-note', label, optional: true, value, attrs: ' maxlength="' + DRAFT_LIMITS.note + '" autocomplete="off"' });
  /* a link to someone, or their card */
  function personSheet(t: Lib['text'], view: EditorView): void {
    /* those it offers are read first, with their parents */
    const wait = peopleReady([...o.people(), t.chosenWords(view.state)?.person]);
    if (wait) { wait.then(() => { if (o.alive() && !view.isDestroyed && !sheetOpen()) personSheet(t, view); }, () => { o.say('The people of the ' + it + ' could not be read. Try again.'); }); return; }
    const at = t.chosenWords(view.state), radio = (val: string, on: boolean, words: string, small: string): string => '<label class="srcf-opt"><input type="radio" name="se-how" value="' + val + '"' + (on ? ' checked' : '') + '><span><b>' + words + '</b><small>' + small + '</small></span></label>';
    const some = o.people().map(P).filter(known).slice(0, 8);
    let who: { id: string; name: string } | null = at && at.person ? P(at.person) || null : null;
    const pk: { p: ReturnType<typeof personPicker> | null } = { p: null };
    openSheet({
      title: at && at.person ? 'This link' : 'Add a person', ok: at && at.person ? 'Save the link' : 'Add', closed: toText(view),
      body: '<div class="srcf-opts" role="radiogroup" aria-label="How to show them">' +
        radio('link', true, at ? 'Make “' + esc(at.words.length > 40 ? at.words.slice(0, 38) + '…' : at.words) + '” a link' : 'Write their name here, as a link', 'It opens their page.') + radio('card', false, 'Show their card', 'Their picture, name and years, after this paragraph.') + '</div>' +
        (some.length && !(at && at.person) ? '<div class="se-quick" role="group" aria-label="In this ' + it + ' already"><span class="note">In this ' + it + ' already</span>' + some.map((p) => '<button type="button" class="pv-chip" data-who="' + esc(p.id) + '" title="' + esc([u.when(p), parentsLine(p)].filter(Boolean).join(' · ')) + '">' + esc(p.name) + '</button>').join('') + '</div>' : '') +
        '<div class="field" id="se-person"></div><div id="se-card-note" hidden>' + noteField(NOTE.person) + '</div>' + (at && at.person ? '<p><button type="button" class="btn quiet small" id="se-unlink">Take the link away</button></p>' : ''),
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
        const card = !!s.form.querySelector('input[name="se-how"][value="card"]:checked'), note = line('se-note');
        if (!who) { u.showErrors(s.form, [{ id: 'se-who-i', msg: 'Find the person: type their name and choose them from the list.' }]); return; }
        const chosen = who;
        s.close();
        if (card) { t.insertBlock(view, t.cardNode('person', chosen.id, note)); o.say('Card added.'); } else t.linkPerson(view, at, chosen.id, chosen.name);
      },
    });
  }
  /* a place to visit or a journey, from the record's own */
  function listSheet(t: Lib['text'], view: EditorView, kind: 'place' | 'journey', heading: string, find: string, none: string, items: { id: string; title: string; line: string }[]): void {
    let pick = '';
    openSheet({
      title: heading, ok: items.length ? 'Add it to the ' + it : '', cancel: items.length ? 'Cancel' : 'Close', wide: true, closed: toText(view),
      body: items.length ? '<div class="field"><label for="se-q">' + find + '</label><input type="search" id="se-q" autocomplete="off" spellcheck="false" placeholder="Words of its name"></div><ul class="srcf-hits se-list" id="se-list"></ul><p class="note" id="se-none" role="status"></p>' + noteField(NOTE[kind]) : '<p class="note">' + none + '</p>',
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
        const note = line('se-note');
        s.close();
        t.insertBlock(view, t.cardNode(kind, pick, note));
        o.say('Card added.');
      },
    });
  }
  function changeNote(view: EditorView, at: number): void {
    const node = view.state.doc.nodeAt(at);
    if (!node || sheetOpen()) return;
    openSheet({
      title: 'Words on this card', ok: 'Save the words', closed: toText(view), body: noteField(NOTE[node.attrs.card as CardKind], String(node.attrs.note)),
      wire: () => { u.el('se-note').focus(); },
      submit: (s) => { const note = line('se-note'); s.close(); view.dispatch(view.state.tr.setNodeMarkup(at, null, { ...node.attrs, note })); },
    });
  }

  /* ---- the editor ---- */
  const figs: Media[] = [];
  /* what a card of each kind shows beside its own words */
  function cardNeeds(kind: CardKind, id: string): { people: string[]; beside: Beside } {
    const e = kind === 'place' ? visits.get(id) : undefined, j = kind === 'journey' ? journeys.get(id) : undefined;
    return { people: kind === 'person' ? [id] : [], beside: { places: e ? [{ entry: e }] : [], journeys: j ? { [id]: j } : {} } };
  }
  function drawCard(kind: CardKind, id: string, note: string): string {
    if (kind === 'person') return personCard(id, note);
    if (kind === 'place') { const e = visits.get(id); return e ? placeCard({ figs }, e, { note }) : ''; }
    const j = journeys.get(id);
    return j ? journeyCard(j, { note, noMap: true, noLink: true }) : '';
  }
  /* the editor takes '' for a card of something that is not there, so one still being read says so itself */
  function card(kind: CardKind, id: string, note: string): string {
    const n = cardNeeds(kind, id), docs = [{ people: n.people }];
    if (canDraw(docs, n.beside)) return drawCard(kind, id, note);
    return later(needDrawing(docs, n.beside), () => drawCard(kind, id, note) || '<p class="st-gone">This is not in the record any more. Remove it.</p>');
  }
  function open(): Promise<RichEditor | null> {
    const said = storyRefs(parseStory(o.now)).sources.concat(o.general.filter((m): m is number => typeof m === 'number'));
    return Promise.all([editor(), storiesApi.visit(), journeysApi.list().then((l) => l, (): JourneyBrief[] => []), storiesApi.sources(said.filter((n) => !book.source(n)))]).then(([m, vis, js, src]) => {
      if (!o.alive()) return null;
      L = m;
      (vis ? vis.entries : []).forEach((e) => { visits.set(e.id, e); });
      js.forEach((j) => { journeys.set(j.id, j); });
      book.learn(src);
      /* everyone and every picture the text and its cards name, so that nothing is drawn as missing that is not */
      const refs = [o.now, o.was].map((x) => storyRefs(parseStory(x)));
      return needDrawing([o.now, o.was, { people: o.people() }], {
        places: refs.flatMap((r) => r.visits).flatMap((id) => { const e = visits.get(id); return e ? [{ entry: e }] : []; }),
        journeys: Object.fromEntries(refs.flatMap((r) => r.journeys).flatMap((id) => { const j = journeys.get(id); return j ? [[id, j] as const] : []; })),
        pictures: o.gallery, waiting: o.waiting,
      }).then(() => m);
    }).then((m) => {
      if (!m || !o.alive()) return null;
      ed = m.rich.mountRichText(o.box, {
        value: o.was, label: o.label, onChange: () => { o.changed(); if (ed) book.draw(); },
        ext: m.text.storyText({
          it, max: o.max, picture: mediaOf, card, press, say: o.say, note: changeNote,
          source: (mark) => (book.source(mark) ? book.title(mark) : ''),
          cite: (view, at) => { if (!sheetOpen()) book.chosen(view, at); },
        }),
      });
      if (o.now !== o.was) ed.replace(o.now);
      return ed;
    });
  }

  return {
    book, open, markdown, picture: mediaOf, lookUp,
    pictures: (md, also) => { const used = new Set(refsIn(md).concat(also || [])); return [...added.values()].filter((p) => used.has('upload:' + p.uploadId)).map(({ url: _url, ...p }) => p); },
    choosePicture: (title, ok, chosen) => { pictureFor(title, ok, () => undefined, (p) => { chosen(p.ref); }); },
    copy: () => (ed && L ? L.text.copyOf(ed.view) : { html: '', text: '' }),
  };
}
