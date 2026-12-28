/* A person's life story as their page shows it (views.ts): drawn as a story is (story-draw.ts), with its sources folded
   away right after it (story-cites.ts). What it points at comes with the person's answer (`lifeStory`); the read-only
   build looks it up, before the page is drawn (`ready`), so that nothing on it moves. Both modes; nothing here writes. */
import './ui.ts';
import { u, v } from './core.ts';
import { storiesApi } from './stories-api.ts';
import { arrived, citesFrom, foldedSources } from './story-cites.ts';
import { drawHooks, drawJourneys, journeysNamed } from './story-draw.ts';
import type { Drawing } from './story-draw.ts';
import { needDrawing } from './story-needs.ts';
import { marksOf, parseStory, storyRefs } from './story-md.ts';
import { narrativeBlock, narrativeOf } from './life-md.ts';
import type { Media, Person, PersonDetail, Source } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** a person's life story: `ready` reads what it points at, `html` is its block and its sources (`today`: what stands
        there where the answer has no life story in one document), `wire` makes them work once they are on the page */
    lifeStory: {
      ready(r: PersonDetail): Promise<void>;
      html(p: Person, sources: Record<number, Source>, today: string): string;
      wire(page: HTMLElement, fresh: boolean, alive: () => boolean): void;
    };
  }
}

/* what was read for the page being drawn, and the drawing that is on the page now */
interface Read { id: string; sources: Record<number, Source>; places: Drawing['places']; journeys: Drawing['journeys']; pictures: Record<string, Media> }
const nothing = (id: string): Read => ({ id, sources: {}, places: [], journeys: {}, pictures: {} });
let read = nothing('');
/* The people and pictures its text and its cards name, asked for first (story-needs.ts). The page opens without those that
   could not be read: a link stands, and a card is filled in when it can be. */
const drawable = (words: string): Promise<void> => needDrawing([words], { places: read.places, journeys: read.journeys, pictures: read.pictures }).catch(() => undefined);
let now: Drawing | null = null;
const wired = new WeakSet<Element>();

v.lifeStory = {
  ready(r) {
    read = nothing(r.person.id);
    const came = r.lifeStory && r.lifeStory.refs, words = narrativeOf(r.person) || '', refs = storyRefs(parseStory(words));
    if (came) { read = { id: r.person.id, sources: came.sources, places: Object.values(came.visits).map((entry) => ({ entry })), journeys: came.journeys as Drawing['journeys'], pictures: came.media }; return drawable(words); }
    const have = new Set((r.sources || []).map((s) => s.n));
    const missing = refs.sources.filter((n) => !have.has(n));
    if (!missing.length && !refs.visits.length && !refs.journeys.length) return drawable(words);
    return Promise.all([missing.length ? storiesApi.sources(missing) : {}, refs.visits.length ? storiesApi.visit() : null, journeysNamed(refs.journeys)]).then(([sources, visit, journeys]) => {
      read = { ...nothing(r.person.id), sources, places: (visit ? visit.entries : []).filter((e) => refs.visits.includes(e.id)).map((entry) => ({ entry })), journeys };
      return drawable(words);
    });
  },
  html(p, sources, today) {
    const mine = read.id === p.id ? read : nothing(p.id);
    const cites = citesFrom(marksOf(parseStory(narrativeOf(p) || '')), { known: { ...sources, ...mine.sources }, preview: false, route: 'p-' + p.id });
    now = { cites, places: mine.places, journeys: mine.journeys, waiting: mine.pictures, figs: [], globes: 0 };
    const hooks = drawHooks(now), row = hooks.row;
    /* pictures stand in the middle of the words, whatever room the page has beside them */
    return narrativeBlock(p, today, { ...hooks, row: (kind, html) => { const x = row ? row(kind, html) : html.join(''); return kind === 'picture' ? '<div class="p-pics">' + x + '</div>' : x; } }, (body) => foldedSources(cites, body));
  },
  wire(page, fresh, alive) {
    const box = page.querySelector<HTMLElement>('.p-story');
    if (box && !wired.has(box)) {
      wired.add(box);
      box.addEventListener('click', (e) => { const f = u.hit(e, '[data-fig]'); if (f && now) v.lightbox(now.figs, Number(f.dataset.fig)); });
      if (now) drawJourneys(box, now, alive);
    }
    if (fresh) arrived();
  },
};
