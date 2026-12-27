/* A person's life story as their page shows it (views.ts): drawn as a story is (story-draw.ts), with its sources folded
   away right after it (story-cites.ts). What it points at and the person's own answer does not carry, sources cited
   from elsewhere, places to visit and journeys on cards, is read before the page is drawn (`ready`), so that nothing
   on it moves; a life story of words alone asks for nothing. Both modes; nothing here writes. */
import './ui.ts';
import { u, v } from './core.ts';
import { storiesApi } from './stories-api.ts';
import { arrived, citesFrom, foldedSources } from './story-cites.ts';
import { drawHooks, drawJourneys, journeysNamed } from './story-draw.ts';
import type { Drawing } from './story-draw.ts';
import { marksOf, parseStory, storyRefs } from './story-md.ts';
import { narrativeBlock, narrativeOf } from './life-md.ts';
import type { Person, PersonDetail, Source } from './types.ts';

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
let read: { id: string; sources: Record<number, Source>; places: Drawing['places']; journeys: Drawing['journeys'] } = { id: '', sources: {}, places: [], journeys: {} };
let now: Drawing | null = null;
const wired = new WeakSet<Element>();

v.lifeStory = {
  ready(r) {
    const refs = storyRefs(parseStory(narrativeOf(r.person) || '')), have = new Set((r.sources || []).map((s) => s.n));
    const missing = refs.sources.filter((n) => !have.has(n));
    if (!missing.length && !refs.visits.length && !refs.journeys.length) { read = { id: r.person.id, sources: {}, places: [], journeys: {} }; return Promise.resolve(); }
    return Promise.all([missing.length ? storiesApi.sources(missing) : {}, refs.visits.length ? storiesApi.visit() : null, journeysNamed(refs.journeys)]).then(([sources, visit, journeys]) => {
      read = { id: r.person.id, sources, places: (visit ? visit.entries : []).filter((e) => refs.visits.includes(e.id)).map((entry) => ({ entry })), journeys };
    });
  },
  html(p, sources, today) {
    const mine = read.id === p.id ? read : { sources: {}, places: [], journeys: {} };
    const cites = citesFrom(marksOf(parseStory(narrativeOf(p) || '')), { known: { ...sources, ...mine.sources }, preview: false, route: 'p-' + p.id });
    now = { cites, places: mine.places, journeys: mine.journeys, figs: [], globes: 0 };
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
