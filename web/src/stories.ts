/* The Stories section: stories and places to see, together.

     #stories          every story, as large cards
     #s-<slug>         one story, as a designed article (the address chapters have always had; #story-<slug>
                       is accepted too and lands on it)
     #stories-places   every place to visit, near home first (the old "Places to see" page; #visit lands here)

   One renderer draws every chapter from the common block format of stories-api.ts: the chapters the
   research build wrote, the ones the database returns, and a draft that waits for an administrator
   (`v.storyPreview`). It never throws on a body it does not understand and never prints one raw: a
   block it does not know is left out.

   Both modes: the read-only build draws the same pages from data/stories.json, data/visit.json and the
   people index. Nothing here writes. */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import './start.ts';
import type { Topology } from 'topojson-specification';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { townOf } from './places.ts';
import { DRAFT_LIMITS, draftOf, placesOfStory, readMinutes, storiesApi, storyPeople, storyRefs, toDoc } from './stories-api.ts';
import { isWithdrawn, proposeApi } from './propose.ts';
import type { StoryBlock, StoryDoc, StoryDraft, StoryDraftSource, StoryMapPlace, StoryPlace, StoryTimelineItem } from './stories-api.ts';
import type { FormError, Picker } from './ui.ts';
import type { Globe, GlobeFeature, GlobeTarget, GlobeTopology, LonLat } from './globe.ts';
import type { Grave, LightPerson, Media, Source, StoreError, Story, Suggestion, VisitData, VisitEntry } from './types.ts';
import { drawRoutes, journeyCard, journeyPlans, journeysApi } from './journey.ts';
import type { JourneyBrief } from './journey.ts';

type GlobeModule = typeof import('./globe.ts');

declare module './core.ts' {
  interface Views {
    /** every story, as cards (the first tab of Stories) */
    stories(): void;
    /** one story, as an article */
    story(slug: string, seq: number): void;
    /** every place to visit (the second tab of Stories) */
    storiesPlaces(seq: number): void;
    /** Draws a chapter, or a draft of one, into `box` exactly as the story page would: `story` is a whole
        chapter or draft (`{title, dek, hero, people, body, …}`) or only its list of blocks, in the common
        format or the older one. Never throws; a block it cannot read is left out. Safe for text nobody
        has checked yet: only `<b>`, `<i>`, `<em>` and `[[person-id|words]]` are honoured. */
    storyPreview(story: unknown, box: HTMLElement): void;
    /** Draws the story each suggestion of `list` carries as a draft into its placeholder under `root`
        (`[data-story-draft="<suggestion id>"]`, which `A.suggestionBody` writes): the review queue and "My suggestions".
        Under a draft of the reader's own that waits, or was turned down, stands the way to change it and send it again. */
    storyDrafts(root: ParentNode, list: readonly { id: string; kind?: string; status?: string; note?: string; by?: { sub: string }; proposed?: Record<string, unknown> }[]): void;
    /** The block for a profile: the stories this person is in, by title ('' when there are none). */
    storiesOf(personId: string): string;
    /** api mode: write a story and send it for review (a draft is a suggestion an administrator publishes).
        `again`: the id of a draft of the reader's own to change and send again. */
    storyWrite(seq: number, again?: string): void;
    /** The card of one place to visit, as an article and the Places tab draw it, for another page (a journey's
        places to see). A picture on it is a button `data-fig="<n>"`: n is its place in `figs`, which the card
        adds its picture to, for the caller to open in the viewer. */
    placeCard(entry: VisitEntry, figs: Media[], o?: { note?: string; h?: 'h3' | 'h4' }): string;
  }
}

const esc = u.esc, show = u.show;
function P(id: string): LightPerson | undefined { return st.P[id]; }
function known<T>(x: T | null | undefined): x is T { return x != null; }
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
function out(url: string | undefined, text: string, cls?: string): string { const href = u.safeUrl(url); return href ? '<a' + (cls ? ' class="' + cls + '"' : '') + ' href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>' : ''; }
/* what someone is to the starting person, as start.ts words it ('' when no link is on record) */
function relOf(id: string, short?: boolean): string { return typeof A.rel === 'function' ? A.rel(id, short ? { short: true } : undefined) : ''; }
function storyHref(slug: string): string { return '#s-' + esc(slug); }

/* ---------- inline markup: <b>, <i>, <em> and [[person-id|words]], and nothing else ---------- */
const LINK = /\[\[([A-Za-z0-9_-]+)\|([^\]]*)\]\]/g;
/* Everything is escaped first (entities the text already carries are kept), then the three tags are let
   back in, balanced: a tag left open would run on into the rest of the page. */
function inline(text: string): string {
  const open: string[] = [];
  let h = text.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,30}|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  h = h.replace(/&lt;(\/?)(b|i|em)&gt;/gi, (_m, slash: string, tag: string) => {
    const t = tag.toLowerCase();
    if (!slash) { open.push(t); return '<' + t + '>'; }
    const at = open.lastIndexOf(t);
    if (at < 0) return '';
    let closing = '';
    while (open.length > at) closing += '</' + open.pop() + '>';
    return closing;
  });
  while (open.length) h += '</' + open.pop() + '>';
  return h.replace(LINK, (_m, id: string, words: string) => (P(id) ? '<a href="#p-' + id + '">' + words + '</a>' : words));
}
/* the same text with the markup taken out, for an alt text or a label */
function plain(text: string | undefined): string { return String(text || '').replace(LINK, '$2').replace(/<\/?(?:b|i|em)>/gi, ''); }

/* ---------- words for the kinds of place and how closely they touch the family ---------- */
const KIND: Record<string, string> = { 'museum object': 'Museum object', manuscript: 'Manuscript', monument: 'Monument', flag: 'Flag', battlefield: 'Battlefield', cemetery: 'Cemetery or grave', building: 'Building', marker: 'Marker' };
type Relevance = 'names' | 'unit' | 'context';
const REL: [Relevance, string, string][] = [['names', 'Names an ancestor', 'An ancestor is named here'], ['unit', 'Their community', 'Their unit or community'], ['context', 'Context', 'Sets the scene only']];
const REL_LABEL: Record<string, string> = {};
REL.forEach((r) => { REL_LABEL[r[0]] = r[1]; });
function kindLabel(k: string): string { return KIND[k] || cap(k); }
function whereOf(e: VisitEntry): string { return [e.town, e.region && e.region !== e.country ? e.region : '', e.country && e.country !== 'United States' ? e.country : ''].filter(Boolean).join(', '); }

/* ---------- what one article is drawn from ---------- */
interface Ctx {
  doc: StoryDoc;
  visit: VisitData | null;
  /** the source records the body cites, by number */
  S: Record<number, Source>;
  /** the places to visit that belong to the story (stories-api.ts has the rule) */
  places: StoryPlace[];
  /** every picture drawn, in order: what the lightbox pages through */
  figs: Media[];
  /** the places of each map block, in order */
  maps: StoryMapPlace[][];
  /** how many of the maps were given a globe */
  globes: number;
  /** a draft shown for review, not a page of its own: no way to other stories */
  preview: boolean;
  /** the journeys the body's journey blocks name, by id (those that are in the record) */
  journeys: Record<string, JourneyBrief>;
}

function cites(ctx: Ctx, list?: number[]): string {
  return (list || []).filter((n) => ctx.S[n]).map((n) => '<a class="cite" href="#src-' + n + '" data-src="' + n + '" aria-label="Source ' + n + '">' + n + '</a>').join('');
}

/* ---------- figures ---------- */
function figure(ctx: Ctx, m: Media, caption?: string, cls?: string): string {
  const i = ctx.figs.push(m) - 1, words = caption ? inline(caption) : esc(m.caption || ''), alt = plain(caption || m.caption);
  return '<figure class="sto-fig' + (cls ? ' ' + cls : '') + '"><button type="button" class="sto-fig-btn" data-fig="' + i + '" aria-label="Enlarge' + (alt ? ': ' + esc(alt) : ' the picture') + '">' +
    '<img src="' + esc(u.full(m)) + '" alt="' + esc(alt) + '"' + (m.w && m.h ? ' width="' + esc(m.w) + '" height="' + esc(m.h) + '" style="--nw:' + Number(m.w) + 'px;--ar:' + (Number(m.w) / Number(m.h)).toFixed(4) + '"' : '') + ' loading="lazy"></button>' +
    (words || m.credit ? '<figcaption>' + words + (m.credit ? ' <span class="sto-credit">' + esc(m.credit) + '</span>' : '') + '</figcaption>' : '') + '</figure>';
}
/* a very wide picture keeps the whole measure to itself; two others in a row share it */
function pairs(m: Media): boolean { return !(m.w && m.h && m.w / m.h > 1.7); }

/* ---------- person cards ---------- */
function personCard(id: string, note?: string): string {
  const p = P(id); if (!p) return '';
  const when = u.when(p), rel = relOf(id);
  return '<a class="sto-person ' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + u.avatar(p) + '<span class="sto-person-t"><b>' + esc(p.name) + '</b>' +
    (when ? '<span class="sto-person-y">' + esc(when) + '</span>' : '') + (rel ? '<span class="sto-person-r">' + esc(cap(rel)) + '</span>' : '') +
    (note ? '<span class="sto-person-n">' + esc(note) + '</span>' : '') + '</span></a>';
}

/* ---------- place-to-visit cards (the article and the Places tab draw the same card) ---------- */
interface PlaceCardOptions {
  /** why it matters to the story it stands in */
  note?: string;
  /** the stories it belongs to, for the Places tab */
  stories?: { slug: string; title: string }[];
  /** the heading level inside the card */
  h?: 'h3' | 'h4';
}
function placeCard(ctx: { figs: Media[] }, e: VisitEntry, o: PlaceCardOptions): string {
  const m = e.media ? st.M[e.media] : undefined, rows: [string, string][] = [], h = o.h || 'h3';
  if (e.visit_note) rows.push(['Visiting', esc(e.visit_note)]);
  if (e.catalogue) rows.push(['Reference', esc(e.catalogue)]);
  const who = (e.people || []).map((q) => (P(q.id) ? '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>' : esc(q.name))).join(', ');
  const link = out(e.url, 'Open its page <span aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span>', 'btn quiet small');
  let pic = '';
  if (m) { const i = ctx.figs.push(m) - 1; pic = '<button type="button" class="sto-place-img" data-fig="' + i + '" aria-label="Enlarge: ' + esc(m.caption || e.title) + '"><img src="' + esc(u.img(m)) + '" alt="' + esc(m.caption || '') + '" loading="lazy"></button>'; }
  return '<article class="sto-place rel-' + esc(e.relevance) + (m ? ' has-img' : '') + '">' + pic +
    '<div class="sto-place-b"><p class="eyebrow">' + esc(kindLabel(e.kind)) + (REL_LABEL[e.relevance] ? ' <span class="sto-place-rel">' + esc(REL_LABEL[e.relevance]) + '</span>' : '') + '</p>' +
    '<' + h + '>' + esc(e.title) + '</' + h + '>' +
    ([e.institution, whereOf(e)].some(Boolean) ? '<p class="sto-place-where">' + esc([e.institution, whereOf(e)].filter(Boolean).join(' · ')) + '</p>' : '') +
    (e.what ? '<p class="sto-place-what">' + esc(e.what) + '</p>' : '') +
    (o.note ? '<p class="sto-place-why"><b>Why it matters here.</b> ' + esc(o.note) + '</p>' : '') +
    (who ? '<p class="sto-place-who"><span>Concerns</span> ' + who + '</p>' : '') +
    (rows.length ? '<dl class="facts small">' + rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl>' : '') +
    (o.stories && o.stories.length ? '<p class="sto-place-in"><span>' + (o.stories.length === 1 ? 'In the story' : 'In the stories') + '</span> ' + o.stories.map((s) => '<a href="' + storyHref(s.slug) + '">' + esc(s.title) + '</a>').join(', ') + '</p>' : '') +
    (link ? '<p class="sto-place-link">' + link + '</p>' : '') + '</div></article>';
}

v.placeCard = (entry, figs, o) => placeCard({ figs }, entry, o || {});

/* ---------- the small timeline ---------- */
/* The lines as the block has them, in its order. The people a line is about are named after it, unless its
   own words link to them already. */
function timeline(ctx: Ctx, b: Extract<StoryBlock, { type: 'timeline' }>): string {
  if (!b.items.length) return '';
  const who = (it: StoryTimelineItem): string => {
    const list = (it.people || []).filter((id) => it.text.indexOf('[[' + id + '|') < 0).map(P).filter(known);
    return list.length ? ' <span class="sto-tl-who">' + list.map((p) => '<a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a>').join(', ') + '</span>' : '';
  };
  return '<section class="sto-tl">' + (b.title ? '<h3>' + esc(b.title) + '</h3>' : '<h3 class="sr">Timeline</h3>') + '<ol class="timeline">' +
    b.items.map((it) => '<li><span class="when">' + esc(it.date) + '</span><span class="what">' + inline(it.text) + cites(ctx, it.src) + who(it) + '</span></li>').join('') + '</ol></section>';
}

/* ---------- the small map: a list of the places always, and a globe when it can be drawn ---------- */
const TOOLS: [string, string, string, boolean][] = [['in', 'Zoom in', 'M6 1.5v9M1.5 6h9', false], ['out', 'Zoom out', 'M1.5 6h9', false], ['home', 'Show every place', 'M6 .6v2.2M6 9.2v2.2M.6 6h2.2M9.2 6h2.2', true]];
function phone(): boolean { return !!window.matchMedia && window.matchMedia('(max-width: 600px)').matches; }
function mapBlock(ctx: Ctx, b: Extract<StoryBlock, { type: 'map' }>): string {
  const k = ctx.maps.push(b.places) - 1;
  /* a globe needs the map geometry and at least one place with a country; a phone gets one per article */
  const globe = FH.geo === true && b.places.some((p) => p.cc) && ctx.globes < (phone() ? 1 : 4);
  if (globe) ctx.globes++;
  const label = 'A globe with ' + plural(b.places.length, 'place', 'places') + ': ' + b.places.map((p) => p.name).join('; ') + '. The same places are in the list beside it.';
  return '<section class="sto-map' + (globe ? ' has-globe' : '') + '" data-map="' + k + '">' + (b.title ? '<h3>' + esc(b.title) + '</h3>' : '<h3 class="sr">Places</h3>') +
    '<div class="sto-map-g">' +
    (globe ? '<div class="sto-map-globe"><div class="globe-stage" tabindex="0" role="group" aria-label="Globe of the places in this story">' +
      '<canvas role="img" aria-label="' + esc(label) + '"></canvas><div class="globe-tip" hidden></div><div class="globe-wait">' + u.waitHtml('Drawing the globe…') + '</div>' +
      '<div class="globe-tools">' + TOOLS.map((t) => '<button type="button" data-zoom="' + t[0] + '" aria-label="' + t[1] + '" title="' + t[1] + '"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' + (t[3] ? '<circle cx="6" cy="6" r="3.4" fill="none" stroke="currentColor" stroke-width="1.3"/>' : '') + '<path d="' + t[2] + '" stroke="currentColor" stroke-width="' + (t[3] ? 1.3 : 1.6) + '" stroke-linecap="round"/></svg></button>').join('') + '</div></div>' +
      '<p class="note sto-map-cap">Each marker stands in the middle of the state or country the place is in. Drag to turn the globe.</p></div>' : '') +
    '<ol class="sto-map-list">' + b.places.map((p) => '<li><b>' + esc(p.name) + '</b>' + (p.year != null || p.note ? '<span>' + esc([p.year != null ? String(p.year) : '', p.note || ''].filter(Boolean).join(' · ')) + '</span>' : '') + '</li>').join('') + '</ol></div></section>';
}

/* ---------- the body ---------- */
function bodyHtml(ctx: Ctx): string {
  const body = ctx.doc.body;
  let html = '', first = true;
  for (let i = 0; i < body.length; i++) {
    const b = body[i];
    switch (b.type) {
      case 'heading': html += '<h2>' + esc(b.text) + '</h2>'; break;
      case 'text': {
        /* the opening paragraph gets its large first letter when it is long enough to carry one */
        const drop = first && plain(b.text).length > 220 && /^[A-Za-zÀ-ÿ]/.test(plain(b.text));
        first = false;
        html += '<p' + (drop ? ' class="first"' : '') + '>' + inline(b.text) + cites(ctx, b.src) + '</p>';
        break;
      }
      case 'quote': {
        const s = b.n ? ctx.S[b.n] : undefined, said = b.source || (s ? s.title : '');
        html += '<figure class="sto-quote"><blockquote><p>' + esc(b.text) + '</p></blockquote>' + (said || s ? '<figcaption>' + esc(said) + (b.n ? cites(ctx, [b.n]) : '') + '</figcaption>' : '') + '</figure>';
        break;
      }
      case 'figure': {
        /* figures in a row: two that fit side by side share the measure (and stack on a phone) */
        const m = st.M[b.media], nx = body[i + 1], m2 = nx && nx.type === 'figure' ? st.M[nx.media] : undefined;
        if (!m) break;
        if (nx && nx.type === 'figure' && m2 && pairs(m) && pairs(m2)) { html += '<div class="sto-pair">' + figure(ctx, m, b.caption) + figure(ctx, m2, nx.caption) + '</div>'; i++; }
        else html += figure(ctx, m, b.caption);
        break;
      }
      case 'person': {
        let cards = '';
        for (; i < body.length; i++) { const x = body[i]; if (x.type !== 'person') break; cards += personCard(x.id, x.note); }
        i--;
        if (cards) html += '<div class="sto-people">' + cards + '</div>';
        break;
      }
      case 'place': {
        const sp = ctx.places.find((x) => x.entry.id === b.visit);
        if (sp) html += placeCard(ctx, sp.entry, { note: b.note });
        break;
      }
      case 'timeline': html += timeline(ctx, b); break;
      case 'map': html += mapBlock(ctx, b); break;
      case 'journey': {
        /* a journey of the record: its card, with a globe of its route while the article has globes to give (a phone gets one) */
        const j = ctx.journeys[b.id];
        if (!j) break;
        const globe = ctx.globes < (phone() ? 1 : 4);
        if (globe) ctx.globes++;
        html += journeyCard(j, { note: b.note, noMap: !globe });
        break;
      }
      default: break;
    }
  }
  return html;
}

/* ---------- the article ---------- */
/* "Rowan & Thorne · Rowan side": the branch a story is filed under, and the half of the family it belongs to */
function filedUnder(s: { branch?: string; side?: string; kicker?: string }): string[] {
  const branch = s.branch ? st.GROUP[s.branch] : undefined, first = s.kicker || (branch ? branch.label : '');
  const sides = u.sideNames(), side = s.side ? sides[s.side] : undefined;
  return [first, side && Object.keys(sides).length > 1 ? side + ' side' : ''].filter((x): x is string => !!x);
}
const FACES = 8;
function articleHtml(ctx: Ctx): string {
  const d = ctx.doc, m = d.hero ? st.M[d.hero] : undefined, mins = d.minutes || readMinutes(d.body);
  const tall = !!m && !!m.w && !!m.h && m.w / m.h < 1.25;
  const everyone = storyPeople(d).map(P).filter(known), listed = d.people.map(P).filter(known), faces = listed.slice(0, FACES);
  const i = ctx.preview ? -1 : st.stories.findIndex((x) => x.slug === d.slug), prev = i > 0 ? st.stories[i - 1] : undefined, next = i >= 0 ? st.stories[i + 1] : undefined;
  const head = '<div class="sto-hero-t"><p class="eyebrow">' + esc(filedUnder(d).concat(d.body.length ? [mins + ' min read'] : []).join(' · ') || 'Story') + '</p>' +
    '<h1' + (d.title.length > 48 ? ' class="long"' : '') + '>' + esc(d.title || 'Untitled story') + '</h1>' + (d.dek ? '<p class="sto-dek">' + esc(d.dek) + '</p>' : '') +
    (faces.length ? '<ul class="sto-faces" aria-label="The people in this story">' + faces.map((p) => '<li><a class="' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + u.avatar(p) + '<span>' + esc(p.name) + '</span></a></li>').join('') +
      (everyone.length > faces.length ? '<li><button type="button" class="sto-faces-more" data-to="people">and ' + (everyone.length - faces.length) + ' more</button></li>' : '') + '</ul>' : '') + '</div>';
  const body = bodyHtml(ctx);
  /* the cards the story names itself stand in its text; at the end, every place that belongs to it */
  const sourced = storyRefs(d.body).sources.map((n) => ctx.S[n]).filter(known);
  return '<article class="sto-art side-' + esc(d.side || 'p') + (ctx.preview ? ' sto-preview' : '') + '">' +
    (ctx.preview ? '' : '<p class="sto-back"><a href="#stories"><span aria-hidden="true">←</span> All stories</a></p>') +
    '<header class="sto-hero' + (m ? (tall ? ' tall' : ' wide') : '') + '">' + head + (m ? figure(ctx, m, undefined, 'sto-hero-fig') : '') + '</header>' +
    '<div class="sto-body">' + (body || '<p class="note">This story has no text yet.</p>') + '</div>' +
    '<footer class="sto-end">' +
    (everyone.length ? '<section data-part="people" tabindex="-1"><h2>People in this story</h2><div class="sto-cast">' + everyone.map((p) => u.chip(p, [u.when(p), relOf(p.id, true)].filter(Boolean).join(' · '))).join('') + '</div></section>' : '') +
    (ctx.places.length ? '<section data-part="places"><h2>See it in person</h2><div class="sto-places">' + ctx.places.map((sp) => placeCard(ctx, sp.entry, { note: sp.note })).join('') + '</div>' +
      (ctx.preview ? '' : '<p class="note"><a href="#stories-places">All the places to visit</a></p>') + '</section>' : '') +
    (sourced.length ? '<section data-part="sources"><h2>Sources</h2><ol class="srclist">' + sourced.map((s) => v.srcItem(s, '', ctx.preview)).join('') + '</ol></section>' : '') +
    (prev || next ? '<nav class="sto-nav" aria-label="Other stories">' + (prev ? navCard(prev, 'Previous story', 'prev') : '<span></span>') + (next ? navCard(next, 'Next story', 'next') : '') + '</nav>' : '') +
    '</footer></article>';
}
function navCard(s: Story, label: string, cls: string): string {
  return '<a class="sto-nav-a ' + cls + ' side-' + esc(s.side || 'p') + '" href="' + storyHref(s.slug) + '"><span>' + label + '</span><b>' + esc(s.title) + '</b></a>';
}

/* What an article needs besides its own text: the places to visit, and the source records it cites. A chapter
   of the API arrives with its sources; a draft, and the read-only build, have them looked up by number. */
function gather(doc: StoryDoc, preview: boolean): Promise<Ctx> {
  const refs = storyRefs(doc.body);
  /* the journeys are read only for a story that has a journey block */
  const journeys = refs.journeys.length ? journeysApi.list().then((l) => l, (): JourneyBrief[] => []) : Promise.resolve<JourneyBrief[]>([]);
  return Promise.all([storiesApi.visit(), doc.sources ? Promise.resolve(doc.sources) : storiesApi.sources(refs.sources), journeys]).then((r): Ctx => {
    const J: Record<string, JourneyBrief> = {};
    r[2].forEach((j) => { if (refs.journeys.indexOf(j.id) >= 0) J[j.id] = j; });
    return { doc, visit: r[0], S: r[1], places: placesOfStory(doc, r[0]), figs: [], maps: [], globes: 0, preview, journeys: J };
  });
}
/* the clicks of an article: a picture opens the shared lightbox, "and N more" goes to the people at the end */
function wire(root: HTMLElement, ctx: Ctx, alive: () => boolean): void {
  root.addEventListener('click', (e) => {
    const f = u.hit(e, '[data-fig]');
    if (f && root.contains(f)) { v.lightbox(ctx.figs, Number(f.dataset.fig)); return; }
    const to = u.hit(e, '[data-to]'), part = to ? root.querySelector<HTMLElement>('[data-part="' + to.dataset.to + '"]') : null;
    if (part) { part.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); part.focus({ preventScroll: true }); }
  });
  startMaps(root, ctx, alive);
  drawRoutes(root, journeyPlans(Object.keys(ctx.journeys).map((id) => ctx.journeys[id])), alive);
}

/* ---------- the globes of the small maps ---------- */
/* The same tables places.ts keeps to itself (it exports none of them): how the map geometry names a
   country and a state, and where a marker sits when an outline's middle would mislead. */
const NUM: Record<string, string> = { '840': 'US', '826': 'GB', '276': 'DE', '643': 'RU', '756': 'CH', '372': 'IE', '250': 'FR', '528': 'NL', '124': 'CA', '484': 'MX', '036': 'AU', '554': 'NZ', '380': 'IT', '724': 'ES', '620': 'PT', '056': 'BE', '040': 'AT', '616': 'PL', '203': 'CZ', '752': 'SE', '578': 'NO', '208': 'DK', '246': 'FI', '804': 'UA', '348': 'HU', '352': 'IS', '442': 'LU', '703': 'SK', '705': 'SI', '191': 'HR', '642': 'RO', '100': 'BG', '300': 'GR', '792': 'TR', '376': 'IL', '710': 'ZA', '356': 'IN', '156': 'CN', '392': 'JP', '076': 'BR', '032': 'AR', '152': 'CL', '192': 'CU', '388': 'JM', '044': 'BS', '608': 'PH', '112': 'BY', '440': 'LT', '428': 'LV', '233': 'EE', '498': 'MD', '688': 'RS' };
const US_CODE: Record<string, string> = { Alaska: 'AK', Maine: 'ME', Wisconsin: 'WI', Vermont: 'VT', 'New Hampshire': 'NH', Washington: 'WA', Idaho: 'ID', Montana: 'MT', 'North Dakota': 'ND', Minnesota: 'MN', Illinois: 'IL', Michigan: 'MI', 'New York': 'NY', Massachusetts: 'MA', Oregon: 'OR', Nevada: 'NV', Wyoming: 'WY', 'South Dakota': 'SD', Iowa: 'IA', Indiana: 'IN', Ohio: 'OH', Pennsylvania: 'PA', 'New Jersey': 'NJ', Connecticut: 'CT', 'Rhode Island': 'RI', California: 'CA', Utah: 'UT', Colorado: 'CO', Nebraska: 'NE', Missouri: 'MO', Kentucky: 'KY', 'West Virginia': 'WV', Virginia: 'VA', Maryland: 'MD', Delaware: 'DE', Arizona: 'AZ', 'New Mexico': 'NM', Kansas: 'KS', Arkansas: 'AR', Tennessee: 'TN', 'North Carolina': 'NC', 'South Carolina': 'SC', 'District of Columbia': 'DC', Oklahoma: 'OK', Louisiana: 'LA', Mississippi: 'MS', Alabama: 'AL', Georgia: 'GA', Hawaii: 'HI', Texas: 'TX', Florida: 'FL' };
const ANCHOR: Record<string, LonLat> = {
  'GB/ENG': [-1.5, 52.6], 'GB/SCT': [-4.2, 56.8], 'GB/WLS': [-3.8, 52.3], 'GB/NIR': [-6.7, 54.6],
  'DE/NI': [9.2, 52.8], 'DE/HE': [9.0, 50.6], 'DE/RP': [7.4, 49.9], 'DE/BW': [9.0, 48.6],
  'NL/ZH': [4.5, 52.0], 'CH/VD': [6.6, 46.6], 'IT/88': [9.0, 40.1], 'RU/SAR': [46.0, 51.5],
  US: [-96.5, 38.5], RU: [38.5, 56.0], CA: [-82.0, 49.0], FR: [2.5, 46.6], NO: [9.5, 61.0], BM: [-64.75, 32.3],
};
function text(x: unknown): string { return typeof x === 'string' ? x : ''; }
/* the middle of some points on the sphere, and how far the farthest is from it (radians) */
function middle(points: LonLat[], distance: (a: LonLat, b: LonLat) => number): { c: LonLat; far: number } {
  const R = Math.PI / 180;
  let x = 0, y = 0, z = 0, far = 0;
  points.forEach((p) => { const l = p[0] * R, f = p[1] * R, c = Math.cos(f); x += c * Math.cos(l); y += c * Math.sin(l); z += Math.sin(f); });
  const len = Math.sqrt(x * x + y * y + z * z), c: LonLat = len > 1e-9 ? [Math.atan2(y, x) / R, Math.asin(z / len) / R] : points[0];
  points.forEach((p) => { far = Math.max(far, distance(c, p)); });
  return { c, far };
}
/* The globe and the map libraries, fetched when an article first has a map to draw (as places.ts and
   life.ts do it: the same chunk, the same geometry files, and the same answer when either is missing:
   no globe, the list of places stands alone). */
let globeLib: GlobeModule | null = null, loading: Promise<GlobeModule> | null = null;
function loadGlobe(): Promise<GlobeModule> {
  if (loading) return loading;
  const p = import('./globe.ts').then((m) => (globeLib = m));
  loading = p;
  p.catch(() => { loading = null; reloadIfUpdated(); });
  return p;
}
function isTopology(x: Topology | null): x is GlobeTopology { return !!x && !!x.objects; }
function geometry(name: string): Promise<GlobeTopology | null> {
  return store.geo(name).then((topo) => (isTopology(topo) ? loadGlobe().then(() => topo, () => null) : null));
}
/* the globes on the page; each goes when its box leaves the page */
let live: { g: Globe; box: HTMLElement }[] = [], gone: MutationObserver | null = null;
function sweep(): void {
  live = live.filter((x) => { if (x.box.isConnected) return true; x.g.destroy(); return false; });
  if (!live.length && gone) { gone.disconnect(); gone = null; }
}
function startMaps(root: HTMLElement, ctx: Ctx, alive: () => boolean): void {
  const boxes = Array.from(root.querySelectorAll<HTMLElement>('.sto-map.has-globe'));
  if (!boxes.length) return;
  const drop = (box: HTMLElement): void => { const g = box.querySelector('.sto-map-globe'); if (g) g.remove(); box.classList.remove('has-globe'); };
  Promise.all([geometry('countries-110m.json'), geometry('states-10m.json')]).then((r) => {
    const world = r[0], lib = globeLib;
    boxes.forEach((box) => {
      if (!alive() || !box.isConnected) return;
      const stage = box.querySelector<HTMLElement>('.globe-stage'), canvas = box.querySelector('canvas'), tip = box.querySelector<HTMLElement>('.globe-tip'), places = ctx.maps[Number(box.dataset.map)] || [];
      if (!world || !world.objects.countries || !lib || !stage || !canvas || !tip) { drop(box); return; }
      const names = new Map<string, string[]>(), marks: { key: string; at: LonLat }[] = [];
      let g: Globe;
      const fit = (jump?: boolean): void => {
        const at = marks.map((x) => x.at); if (!at.length) return;
        const m = middle(at, lib.geoDistance), wide = m.far / 0.6;
        g.zoomTo(wide >= Math.PI / 2 ? 1 : Math.max(1, Math.min(4, 1 / Math.sin(Math.max(wide, 0.12)))), jump);
        g.lookAt(m.c, 420, jump);
      };
      try {
        g = lib.create({
          stage, canvas, tip, world, states: r[1], anchors: ANCHOR, reduced: u.reduced,
          ccOf: (ft: GlobeFeature) => { const pr = ft.properties || {}; return text(pr.iso_a2) || text(pr.ISO_A2) || NUM[String(ft.id).padStart(3, '0')] || ''; },
          stateOf: (ft: GlobeFeature) => US_CODE[text((ft.properties || {}).name)] || '',
          /* not a control: a marker only says which places it stands for (they are all in the list) */
          label: (t: GlobeTarget) => (t.type === 'marker' ? (names.get(t.key) || []).map((n) => '<b>' + esc(n) + '</b>').join('') : ''),
          pickable: (t) => t.type === 'marker', onHome: () => { fit(); },
        });
      } catch { drop(box); return; }
      /* a place sits in the middle of its region when the map knows it, else of its country; places that
         share a middle share a marker */
      places.forEach((p) => {
        if (!p.cc) return;
        const at = (p.rg ? g.locate(p.cc, p.rg) : null) || g.locate(p.cc, '');
        if (!at) return;
        const key = at[0].toFixed(2) + ',' + at[1].toFixed(2), had = names.get(key);
        if (had) had.push(p.name); else { names.set(key, [p.name]); marks.push({ key, at }); }
      });
      if (!marks.length) { g.destroy(); drop(box); return; }
      live.push({ g, box });
      if (!gone) { gone = new MutationObserver(sweep); gone.observe(u.main, { childList: true, subtree: true }); }
      const wait = box.querySelector<HTMLElement>('.globe-wait'); if (wait) wait.hidden = true;
      box.classList.add('ready');
      g.setData({ markers: marks.map((x) => { const n = names.get(x.key) || []; return { key: x.key, cc: '', rg: '', at: x.at, n: n.length, name: n.map((s) => townOf(s)).join(', ') }; }), scale: 6 });
      fit(true);
      box.querySelectorAll<HTMLElement>('[data-zoom]').forEach((b) => { b.addEventListener('click', () => { if (b.dataset.zoom === 'in') g.zoomBy(1.5); else if (b.dataset.zoom === 'out') g.zoomBy(1 / 1.5); else fit(); }); });
      const off = places.filter((p) => !p.cc).length, capEl = box.querySelector('.sto-map-cap');
      if (off && capEl) capEl.textContent += ' ' + (off === 1 ? 'One place in the list has no country on record and is not on the globe.' : off + ' places in the list have no country on record and are not on the globe.');
    });
  }, () => { boxes.forEach(drop); });
}

/* ---------- one story ---------- */
v.story = (slug, seq) => {
  sweep();
  u.whileLoading(u.main, 'Opening the story…', storiesApi.story(slug).then((doc) => gather(doc, false))).then((ctx) => {
    if (!A.current(seq)) return;
    show(articleHtml(ctx));
    const art = u.main.querySelector<HTMLElement>('.sto-art');
    if (art) wire(art, ctx, () => A.current(seq));
    u.title(ctx.doc.title);
  }, (e: StoreError) => { if (A.current(seq)) u.problem(e.status === 404 ? 'Story not found' : 'This story could not be opened', e.status === 404 ? { message: 'There is no story at this address. It may have been renamed.' } : e, e.status === 404 ? null : () => { A.route(); }); });
};

/* A draft, or any chapter, drawn into a box of another page (the review queue). Drawn at once from what
   is in memory; the places to visit and the sources it cites are added when they arrive. */
let previews = 0;
v.storyPreview = (story, box) => {
  const doc = toDoc(story), n = String(++previews);
  box.dataset.stoPreview = n;
  const alive = (): boolean => box.isConnected && box.dataset.stoPreview === n;
  const draw = (ctx: Ctx): void => {
    if (!alive()) return;
    try {
      box.innerHTML = articleHtml(ctx);
      const art = box.querySelector<HTMLElement>('.sto-art');
      if (art) wire(art, ctx, alive);
    } catch { box.innerHTML = '<p class="note">This draft could not be drawn as a story.</p>'; }
  };
  draw({ doc, visit: null, S: {}, places: [], figs: [], maps: [], globes: 0, preview: true, journeys: {} });
  gather(doc, true).then((ctx) => { if (ctx.places.length || Object.keys(ctx.S).length || Object.keys(ctx.journeys).length) draw(ctx); }, () => { });
};
v.storyDrafts = (root, list) => {
  const me = st.user ? st.user.sub : '';
  root.querySelectorAll<HTMLElement>('[data-story-draft]').forEach((box) => {
    const s = list.find((x) => x.id === box.dataset.storyDraft), draft = draftOf(s);
    if (!s || !draft) return;
    v.storyPreview(draft, box);
    /* the reader's own draft, while it waits or after it was turned down: changed in the form it was written in */
    const mine = !s.by || s.by.sub === me, open = s.status === 'pending' || (s.status === 'rejected' && !isWithdrawn(s));
    const next = box.nextElementSibling;
    if (next && next.classList.contains('sto-draft-acts')) next.remove();
    if (st.api && mine && open) box.insertAdjacentHTML('afterend', '<p class="sto-draft-acts"><a class="btn quiet small" href="#stories-write-' + esc(encodeURIComponent(s.id)) + '">Change and send again<span class="sr">: your story</span></a></p>');
  });
};

/* ---------- the two tabs ---------- */
type Tab = 'stories' | 'places';
function pageHead(tab: Tab): string {
  const t = (id: Tab, href: string, label: string): string => '<a href="#' + href + '"' + (tab === id ? ' aria-current="page"' : '') + '>' + label + '</a>';
  /* the heading says which of the two this is; the section they share is said by the header and by the tabs */
  return '<div class="page-h"><h1>' + (tab === 'stories' ? 'Stories' : 'Places to visit') + '</h1><p>' + (tab === 'stories' ? 'The family history, told one branch at a time. Each story is written from the records on the profiles it links to.' : 'Graves, monuments, buildings and museum pieces where this family’s history can be seen in person, nearest home first.') + '</p></div>' +
    '<nav class="sto-tabs" aria-label="Stories and places to visit">' + t('stories', 'stories', 'Stories') + t('places', 'stories-places', 'Places to visit') + '</nav>';
}
/* The page of either tab: on a change of tab the tabs stay where they are (only the chosen one is marked again),
   the heading is the new tab's, and only the panel under them is drawn again. → the panel. */
function tabPage(tab: Tab, body: string): HTMLElement {
  const page = u.main.querySelector<HTMLElement>(':scope > .sto-page'), panel = u.$('sto-body'), tabs = page && page.querySelector('.sto-tabs'), head = page && page.querySelector('.page-h');
  if (page && panel && tabs && head) {
    const t = u.h(pageHead(tab)), newHead = t.querySelector('.page-h');
    if (newHead) head.replaceWith(newHead);
    tabs.querySelectorAll('a').forEach((a) => { if (nav.routeOf(a.getAttribute('href')) === (tab === 'stories' ? 'stories' : 'stories-places')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    panel.innerHTML = body;
    return panel;
  }
  show('<div class="wrap sto-page">' + pageHead(tab) + '<div id="sto-body">' + body + '</div></div>');
  return u.el('sto-body');
}

/* ---------- every story ---------- */
function storyCard(s: Story): string {
  const m = s.hero ? st.M[s.hero] : undefined, filed = filedUnder(s);
  /* online the list says how long a read it is and which places are on its maps */
  const about = [s.minutes ? s.minutes + ' min read' : ''].concat((s.places || []).slice(0, 3).map((x) => townOf(x))).filter(Boolean).join(' · ');
  return '<a class="sto-card side-' + esc(s.side || 'p') + '" href="' + storyHref(s.slug) + '">' +
    (m ? '<span class="sto-card-img"><img src="' + esc(u.img(m)) + '" alt="" loading="lazy"></span>' : '<span class="sto-card-img none" aria-hidden="true">' + esc(String(s.title || '?').replace(/^(The|A|An)\s+/i, '').charAt(0).toUpperCase()) + '</span>') +
    '<span class="sto-card-b">' + (filed.length ? '<span class="eyebrow">' + esc(filed.join(' · ')) + '</span>' : '') + '<span class="sto-card-t">' + esc(s.title) + '</span>' +
    (s.dek ? '<span class="sto-card-d">' + esc(s.dek) + '</span>' : '') + '<span class="sto-card-m"' + (about ? '' : ' data-min="' + esc(s.slug) + '"') + '>' + esc(about) + '</span></span></a>';
}
v.stories = () => {
  const list = st.stories;
  tabPage('stories',
    (list.length ? '<div class="sto-list">' + list.map(storyCard).join('') + '</div>' : '<p class="note sto-empty">The stories are still being written. The places to visit are ready.</p>') +
    (st.api && st.user ? '<aside class="sto-invite"><div><h2>Do you know a story?</h2><p>Write it down as you would tell it. An administrator reads it and adds it to the stories here.</p></div><a class="btn" href="#stories-write">Write a story</a></aside>' : ''));
  u.title('Stories');
  /* the read-only build: its list says nothing of how long a read each is, so it is counted from the text (in memory) */
  if (list.length && !st.api) storiesApi.all().then((docs) => {
    if (st.stories !== list) return;
    const mins = new Map(docs.filter((d) => d.body.length).map((d): [string, number] => [d.slug, readMinutes(d.body)]));
    u.main.querySelectorAll<HTMLElement>('.sto-card-m[data-min]').forEach((at) => { const n = mins.get(at.dataset.min || ''); if (n) at.textContent = n + ' min read'; });
  }, () => { });
};

/* ---------- every place to visit ---------- */
const shown: Record<Relevance, boolean> = { names: true, unit: true, context: true };
function isRelevance(s: string | undefined): s is Relevance { return s === 'names' || s === 'unit' || s === 'context'; }
v.storiesPlaces = (seq) => {
  /* the heading and the tabs at once; the places wait in the panel under them */
  const panel = tabPage('places', '');
  u.title('Places to visit');
  sweep();
  u.whileLoading(panel, 'Finding the places to visit…', Promise.all([storiesApi.visit(), storiesApi.all().then((d) => d, (): StoryDoc[] => [])]), { shape: 'cards', count: 4 }).then((r) => {
    if (!A.current(seq)) return;
    if (!r[0]) { tabPage('places', '<p class="note sto-empty">The places to visit are not part of this copy of the family record yet.</p>'); return; }
    drawPlaces(r[0], r[1]);
  }, (e: StoreError) => {
    if (!A.current(seq) || !panel.isConnected) return;
    panel.innerHTML = '<p class="field-err" role="alert">The places to visit could not be read: ' + esc(e.message) + ' <button type="button" class="btn quiet small" id="sto-retry">Try again</button></p>';
    u.el('sto-retry').addEventListener('click', () => { A.route(); });
  });
};
function drawPlaces(d: VisitData, docs: StoryDoc[]): void {
  const regions = d.regions || [], graves = d.graves || [], entries = d.entries || [], figs: Media[] = [];
  /* the stories each place belongs to (the same rule the story page uses) */
  const inStories = new Map<string, { slug: string; title: string }[]>();
  docs.forEach((doc) => { placesOfStory(doc, d).forEach((sp) => { const l = inStories.get(sp.entry.id); if (l) l.push(doc); else inStories.set(sp.entry.id, [doc]); }); });
  const nearIds = new Set(regions.filter((r) => r.near).map((r) => r.id)), nearNames = regions.filter((r) => r.near).map((r) => r.label);
  const nearText = nearNames.length > 1 ? nearNames.slice(0, -1).join(', ') + ' and ' + nearNames[nearNames.length - 1] : nearNames[0] || '';
  const isNear = (x: { near_home?: 1; rg: string }): boolean => !!x.near_home || nearIds.has(x.rg);
  const count = (rel: Relevance): number => entries.filter((e) => e.relevance === rel).length;
  const nGraves = graves.reduce((t, g) => t + g.people.length, 0);
  tabPage('places',
    '<div class="sto-filter"><p class="sto-filter-l" id="sto-rel-l">Which places to show</p><div class="sto-chips" role="group" aria-labelledby="sto-rel-l">' +
    REL.map((r) => '<button type="button" class="sto-chip" data-rel="' + r[0] + '" aria-pressed="' + shown[r[0]] + '" title="' + esc(r[2]) + '"' + (count(r[0]) ? '' : ' disabled') + '>' + r[1] + ' <span>' + count(r[0]) + '</span></button>').join('') + '</div>' +
    '<p class="note" id="sto-n" aria-live="polite"></p></div><div id="sto-places"></div>');
  const people = (g: Grave): string => g.people.map((q) => (P(q.id) ? '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>' : esc(q.name))).join(', ');
  /* the burial grounds of a region, folded away until asked for (they name ancestors: shown with that choice) */
  function gravesOf(list: Grave[], label: string): string {
    if (!list.length || !shown.names) return '';
    const n = list.reduce((t, g) => t + g.people.length, 0);
    return '<details class="sto-graves"><summary>' + (label === 'Elsewhere' ? 'Family graves not yet sorted into a state' : 'Family graves in ' + esc(label)) + ': ' + plural(n, 'person', 'people') + ' in ' + plural(list.length, 'burial ground', 'burial grounds') + '</summary><ul>' +
      list.map((g) => '<li><b>' + esc(g.place) + '</b><span>' + people(g) + '</span></li>').join('') + '</ul></details>';
  }
  const card = (e: VisitEntry): string => placeCard({ figs }, e, { stories: inStories.get(e.id) });
  function draw(): void {
    figs.length = 0;
    const order: Record<string, number> = { names: 0, unit: 1, context: 2 };
    const list = entries.filter((e) => !isRelevance(e.relevance) || shown[e.relevance]);
    /* near home is one list: what names an ancestor first, context last (the sort is stable) */
    const near = list.filter(isNear).sort((a, b) => (order[a.relevance] ?? 3) - (order[b.relevance] ?? 3)), nearGraves = graves.filter(isNear);
    let html = '';
    if (nearIds.size || near.length || nearGraves.length) {
      const g = gravesOf(nearGraves, nearText || 'the places near home');
      html += '<section class="sto-near"><div class="sto-sec-h"><h2>Near home</h2><p class="note">Within a day’s drive' + (nearText ? ': ' + esc(nearText) : '') + ' · ' + plural(near.length, 'place', 'places') + '</p></div>' +
        (near.length ? '<div class="sto-places">' + near.map(card).join('') + '</div>' : '<p class="note">Nothing near home matches this choice.</p>') + g + '</section>';
    }
    const far = regions.filter((r) => !r.near).map((r) => {
      const cards = list.filter((e) => e.rg === r.id && !isNear(e)), g = gravesOf(graves.filter((x) => x.rg === r.id && !isNear(x)), r.label);
      if (!cards.length && !g) return '';
      return '<section class="sto-region"><h3>' + esc(r.label) + (r.country !== r.label && r.country !== 'United States' ? ', ' + esc(r.country) : '') + ' <span>' + (cards.length ? plural(cards.length, 'place', 'places') : 'graves only') + '</span></h3>' +
        (cards.length ? '<div class="sto-places">' + cards.map(card).join('') + '</div>' : '') + g + '</section>';
    }).join('');
    /* nothing is lost to a region the list of regions does not name */
    const ids = new Set(regions.map((r) => r.id)), strayCards = list.filter((e) => !ids.has(e.rg) && !isNear(e)), strayGraves = gravesOf(graves.filter((x) => !ids.has(x.rg) && !isNear(x)), 'Elsewhere');
    const stray = strayCards.length || strayGraves ? '<section class="sto-region"><h3>Elsewhere <span>' + (strayCards.length ? plural(strayCards.length, 'place', 'places') : 'graves only') + '</span></h3>' + (strayCards.length ? '<div class="sto-places">' + strayCards.map(card).join('') + '</div>' : '') + strayGraves + '</section>' : '';
    if (far || stray) html += '<div class="sto-sec-h"><h2>Further afield</h2><p class="note">By state, then other countries</p></div>' + far + stray;
    if (d.unplaced && shown.names) html += '<p class="note sto-foot">“Elsewhere” holds ' + plural(d.unplaced, 'burial place', 'burial places') + ' whose wording names no state or country and that nothing else in the record places; each is on the person’s own page under “Buried”.</p>';
    if (!shown.names && !shown.unit && !shown.context) html = '';
    u.el('sto-places').innerHTML = html || '<p class="note">Nothing is chosen. Choose at least one of the three above.</p>';
    u.el('sto-n').textContent = 'Showing ' + list.length + ' of ' + plural(entries.length, 'place', 'places') + (nGraves ? ', and the burial grounds of ' + plural(nGraves, 'more person', 'more people') + (shown.names ? '' : ' (shown with “Names an ancestor”)') : '') + '.';
  }
  u.main.querySelectorAll<HTMLButtonElement>('.sto-chip').forEach((b) => {
    b.addEventListener('click', () => { const rel = b.dataset.rel; if (!isRelevance(rel)) return; shown[rel] = !shown[rel]; b.setAttribute('aria-pressed', String(shown[rel])); draw(); });
  });
  u.el('sto-places').addEventListener('click', (e) => { const f = u.hit(e, '[data-fig]'); if (f) v.lightbox(figs, Number(f.dataset.fig)); });
  draw(); u.title('Places to visit');
}

/* ---------- write a story (api mode) ---------- */
/* A story is written as parts, in order. "Text" is typed as one would write it: an empty line ends a paragraph,
   a short line that starts with "#" is a heading, and only <b>, <i> and <em> stay as markup (any other angle
   bracket is written out). Every other part is one block of the common format with a small form of its own:
   a quotation with its source, a picture of the family's, a person, a place to visit, a few dated lines, a
   few places, a journey of the record. Parts move up and down. What is sent is a draft: a suggestion of kind
   `story` an administrator reads and publishes. A draft that still waits, or was turned down, is changed in
   the same form: the new version is sent, and the one that waited is withdrawn. */
function marked(text: string): string { return text.split(/(<\/?(?:b|i|em)>)/g).map((t, i) => (i % 2 ? t : t.replace(/</g, '&lt;').replace(/>/g, '&gt;'))).join(''); }
function blocksOfText(text: string): StoryBlock[] {
  return text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((x) => x.trim()).filter(Boolean).map((para): StoryBlock => {
    const h = /^#{1,3}\s*(\S.*)$/.exec(para);
    if (h && para.indexOf('\n') < 0) return { type: 'heading', text: h[1].replace(/[<>]/g, '').trim() };
    return { type: 'text', text: marked(para.replace(/\s*\n\s*/g, ' ')) };
  });
}
const noAngles = (x: string): string => x.replace(/[<>]/g, '').trim();
const typedBack = (x: string): string => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

interface PartLine { date: string; text: string }
interface PartPlace { name: string; cc: string; year: string; note: string }
/** One part of a story being written: what its small form holds, as typed. */
type Part =
  | { k: 'text'; id: string; text: string }
  | { k: 'quote'; id: string; text: string; source: string; n: string }
  | { k: 'figure'; id: string; media: string; caption: string; find: string }
  | { k: 'person'; id: string; person: LightPerson | null; note: string }
  | { k: 'place'; id: string; visit: string; note: string }
  | { k: 'timeline'; id: string; title: string; lines: PartLine[] }
  | { k: 'map'; id: string; title: string; places: PartPlace[] }
  | { k: 'journey'; id: string; journey: string; note: string };
type PartKind = Part['k'];
/* [what a part is called, what the button that adds one says] in the order they are offered */
const PARTS: [PartKind, string, string][] = [['text', 'Text', 'Text'], ['quote', 'Quotation', 'A quotation'], ['figure', 'Picture', 'A picture'], ['person', 'Person', 'A person'], ['place', 'Place to visit', 'A place to visit'], ['timeline', 'Timeline', 'A timeline'], ['map', 'Map', 'A map'], ['journey', 'Journey', 'A journey']];
function partWord(k: PartKind): string { const p = PARTS.find((x) => x[0] === k); return p ? p[1] : ''; }
/* the countries a place of a small map can be put in: those the globe can find by their code */
let countryList: [string, string][] | null = null;
function countries(): [string, string][] {
  if (countryList) return countryList;
  let name = (cc: string): string => cc;
  try { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); name = (cc) => dn.of(cc) || cc; } catch { /* the codes stand */ }
  const list = Object.keys(NUM).map((k): [string, string] => [NUM[k], name(NUM[k])]).sort((a, b) => a[1].localeCompare(b[1]));
  return (countryList = list);
}
/* a draft as parts: paragraphs and headings that follow one another are one "Text" part, as they were typed */
function partsOf(doc: StoryDoc, fresh: () => string): Part[] {
  const parts: Part[] = [];
  doc.body.forEach((b) => {
    const last = parts[parts.length - 1];
    switch (b.type) {
      case 'heading': case 'text': {
        const words = b.type === 'heading' ? '# ' + b.text : typedBack(b.text);
        if (last && last.k === 'text') last.text += '\n\n' + words; else parts.push({ k: 'text', id: fresh(), text: words });
        break;
      }
      case 'quote': parts.push({ k: 'quote', id: fresh(), text: b.text, source: b.source, n: b.n ? String(b.n) : '' }); break;
      case 'figure': parts.push({ k: 'figure', id: fresh(), media: b.media, caption: typedBack(b.caption || ''), find: '' }); break;
      case 'person': parts.push({ k: 'person', id: fresh(), person: P(b.id) || null, note: b.note || '' }); break;
      case 'place': parts.push({ k: 'place', id: fresh(), visit: b.visit, note: b.note || '' }); break;
      case 'timeline': parts.push({ k: 'timeline', id: fresh(), title: b.title || '', lines: b.items.map((it) => ({ date: it.date, text: typedBack(it.text) })) }); break;
      case 'map': parts.push({ k: 'map', id: fresh(), title: b.title || '', places: b.places.map((x) => ({ name: x.name, cc: x.cc || '', year: x.year != null ? String(x.year) : '', note: x.note || '' })) }); break;
      case 'journey': parts.push({ k: 'journey', id: fresh(), journey: b.id, note: b.note || '' }); break;
      default: break;
    }
  });
  return parts;
}

v.storyWrite = (seq, again) => {
  if (!again) { writeForm(seq, null); return; }
  u.loading('Opening your story…');
  store.mySuggestions().then((list) => {
    if (!A.current(seq)) return;
    const s = list.find((x) => x.id === again), draft = draftOf(s);
    if (!s || !draft || s.status === 'approved' || isWithdrawn(s)) {
      show('<div class="wrap narrow sto-write"><div class="page-h"><h1>This story cannot be changed here</h1><p>' + (s && s.status === 'approved' ? 'An administrator has published it. To change a published story, write to an administrator or suggest a change.' : 'It is not among the stories you have sent that still wait for an administrator.') + '</p></div><p class="actions"><a class="btn" href="#stories">Back to the stories</a><a class="btn quiet" href="#mine">My suggestions</a></p></div>');
      u.title('Write a story');
      return;
    }
    writeForm(seq, s);
  }, (e: StoreError) => { if (A.current(seq)) u.problem('Your story could not be opened', e, () => { A.route(); }); });
};

function writeForm(seq: number, old: Suggestion | null): void {
  const was = old ? toDoc(draftOf(old)) : null, waiting = !!old && old.status === 'pending';
  const chosen: LightPerson[] = was ? was.people.map(P).filter(known) : [];
  const branches = (st.meta.branches || []).filter((b) => b.count);
  let serial = 0;
  const fresh = (): string => 'b' + (++serial);
  let parts: Part[] = was ? partsOf(was, fresh) : [];
  if (!parts.length) parts = [{ k: 'text', id: fresh(), text: '' }];
  /* what the selects offer: read once, when the form opens */
  let visits: VisitEntry[] | null = null, journeys: JourneyBrief[] | null = null;
  const pickers: Record<string, Picker> = {};
  const src0 = old && old.sources[0] ? old.sources[0] : null;
  show('<div class="wrap narrow sto-write"><p class="sto-back"><a href="#stories"><span aria-hidden="true">←</span> All stories</a></p>' +
    '<div class="page-h"><h1>' + (old ? 'Change your story' : 'Write a story') + '</h1><p>' + (old ? (waiting ? 'This is the story you sent. Change what you like and send it again: the administrators then read the new version in place of the old one.' : 'An administrator did not publish this story as it was. Change what you like and send it again.') : 'Tell it as you would at the table. When you send it, an administrator reads it and publishes it with the other stories; until then only you and the administrators can see it.') + '</p>' +
    (old && old.note && !waiting ? '<p class="note"><b>The administrator’s note:</b> ' + esc(old.note) + '</p>' : '') + '</div>' +
    '<form id="sw-form" class="form panel" novalidate>' + u.formTop() +
    u.field({ id: 'sw-title', label: 'Title', required: true, value: was ? was.title : '', attrs: ' maxlength="' + DRAFT_LIMITS.title + '"' }) +
    u.field({ id: 'sw-dek', label: 'One line about it', optional: true, hint: 'Shown under the title, for example “Four generations on one street.”', value: was ? was.dek || '' : '', attrs: ' maxlength="' + DRAFT_LIMITS.dek + '"' }) +
    '<fieldset class="group sw-story"><legend>The story</legend><p class="hint">Written from top to bottom. Start with the text; a quotation, a picture, a person, a place, a timeline, a map or a journey can be added between its parts.</p>' +
    '<ol class="sw-parts" id="sw-parts"></ol>' +
    '<div class="sw-add" role="group" aria-labelledby="sw-add-l"><p class="sw-add-l" id="sw-add-l">Add to the story</p>' + PARTS.map((x) => '<button type="button" class="btn quiet small" data-add="' + x[0] + '">' + x[2] + '</button>').join('') + '</div></fieldset>' +
    '<fieldset class="group"><legend>Who is in it <span class="opt">(optional)</span></legend><p class="hint">Their pictures are shown under the title and the story is linked from their pages.</p><ul class="sto-write-people" id="sw-people"></ul><div class="field" id="sw-pick"></div></fieldset>' +
    (branches.length > 1 ? u.field({ id: 'sw-branch', label: 'Which part of the family', optional: true, value: was ? was.branch || '' : '', options: [['', 'Not sure']].concat(branches.map((b) => [b.id, b.label])).map((x): [string, string] => [x[0], x[1]]) }) : '') +
    '<fieldset class="group"><legend>Where the story comes from</legend>' +
    u.field({ id: 'sw-src', label: 'Who told it, or where is it written down', required: true, hint: 'For example “My grandmother, Edith” or “A letter kept in the family”.', value: src0 ? src0.title : '', attrs: ' maxlength="300"' }) +
    u.field({ id: 'sw-how', label: 'When and how you came by it', required: true, hint: 'For example “She told me at Christmas 1998”. A web address is fine too.', value: src0 ? src0.url || src0.citation || '' : '', attrs: ' maxlength="1000"' }) + '</fieldset>' +
    '<div class="actions"><button type="button" class="btn quiet" id="sw-preview">See how it will look</button><button type="submit" class="btn" id="sw-send">' + (old ? 'Send it again' : 'Send it for review') + '</button></div></form>' +
    '<section class="sto-write-preview" id="sw-out" aria-live="polite" hidden><h2 class="h3">How it will look</h2><div class="panel" id="sw-box"></div></section></div>');
  const form = u.el('sw-form', HTMLFormElement), list = u.el('sw-people'), box = u.el('sw-parts');
  let pk: Picker | null = null;
  const drawPeople = (): void => {
    list.innerHTML = chosen.map((p, i) => '<li>' + u.avatar(p) + '<span>' + esc(p.name) + '</span><button type="button" class="btn quiet small" data-rm="' + i + '">Remove<span class="sr"> ' + esc(p.name) + '</span></button></li>').join('');
  };
  pk = u.picker(u.el('sw-pick'), { id: 'sw-person', label: 'Add a person', optional: true, placeholder: 'Type a name', onChange: (p) => {
    const q = p ? P(p.id) : undefined;
    if (q && chosen.indexOf(q) < 0 && chosen.length < 60) { chosen.push(q); drawPeople(); }
    if (pk) { pk.set(null); pk.input.focus(); }
  } });
  list.addEventListener('click', (e) => { const b = u.hit(e, '[data-rm]'); if (!b) return; chosen.splice(Number(b.dataset.rm), 1); drawPeople(); if (pk) pk.input.focus(); });
  drawPeople();

  /* ---- the parts: drawn from what is held; what is typed is read back before anything is drawn again ---- */
  const raw = (id: string): string => { const e = u.$(id); return e instanceof HTMLTextAreaElement || e instanceof HTMLInputElement || e instanceof HTMLSelectElement ? e.value : ''; };
  const one = (id: string): string => raw(id).trim();
  function sync(): void {
    parts.forEach((p) => {
      const pre = 'sw-' + p.id;
      if (!u.$(pre)) return;
      switch (p.k) {
        case 'text': p.text = raw(pre + '-text'); break;
        case 'quote': p.text = raw(pre + '-q'); p.source = one(pre + '-src'); p.n = one(pre + '-n'); break;
        case 'figure': p.caption = one(pre + '-cap'); p.find = one(pre + '-find'); break;
        case 'person': p.note = one(pre + '-note'); break;
        /* a select is read once it has its choices: until then what is held stands */
        case 'place': if (visits) p.visit = raw(pre + '-visit'); p.note = one(pre + '-note'); break;
        case 'timeline': p.title = one(pre + '-title'); p.lines.forEach((l, i) => { l.date = one(pre + '-d' + i); l.text = one(pre + '-t' + i); }); break;
        case 'map': p.title = one(pre + '-title'); p.places.forEach((x, i) => { x.name = one(pre + '-n' + i); x.cc = raw(pre + '-c' + i); x.year = one(pre + '-y' + i); x.note = one(pre + '-o' + i); }); break;
        case 'journey': if (journeys) p.journey = raw(pre + '-journey'); p.note = one(pre + '-note'); break;
        default: break;
      }
    });
  }
  /* the pictures a picture part offers: the one chosen first, then those whose caption or people match what is typed */
  function picsHtml(p: Extract<Part, { k: 'figure' }>): string {
    const words = p.find.toLowerCase().split(/\s+/).filter(Boolean);
    const says = (m: Media): string => ((m.caption || '') + ' ' + (m.people || []).map((id) => { const q = P(id); return q ? q.name : ''; }).join(' ') + ' ' + (m.year || '')).toLowerCase();
    const pool = st.media.filter((m) => !m.hidden), on = pool.find((m) => m.id === p.media);
    const hits = pool.filter((m) => m !== on && words.every((w) => says(m).indexOf(w) >= 0)), shown = (on ? [on] : []).concat(hits.slice(0, on ? 11 : 12));
    if (!pool.length) return '<p class="note">The record has no pictures yet. Remove this part, or add pictures first.</p>';
    return (shown.length ? shown.map((m) => '<button type="button" class="sw-pic" data-pick="' + esc(m.id) + '" aria-pressed="' + (m.id === p.media) + '"><img src="' + esc(u.img(m)) + '" alt="" loading="lazy"><span>' + esc(m.caption || 'A picture without a caption') + '</span></button>').join('') : '<p class="note">No picture matches that.</p>') +
      (hits.length > shown.length - (on ? 1 : 0) ? '<p class="note sw-pics-more">' + (hits.length - (shown.length - (on ? 1 : 0))) + ' more match: type more of the caption or a name.</p>' : '');
  }
  function partHtml(p: Part, i: number): string {
    const pre = 'sw-' + p.id, word = partWord(p.k), nth = 'part ' + (i + 1) + ', ' + word;
    const note = (label: string, value: string): string => u.field({ id: pre + '-note', label, optional: true, value, attrs: ' maxlength="' + DRAFT_LIMITS.note + '"' });
    const rm = (attr: string, k: number, what: string): string => '<button type="button" class="btn quiet small" ' + attr + '="' + i + ':' + k + '">Remove<span class="sr"> ' + what + ' ' + (k + 1) + '</span></button>';
    let body = '';
    switch (p.k) {
      case 'text': body = u.field({ id: pre + '-text', label: 'Text', textarea: true, rows: i === 0 ? 12 : 6, value: p.text, hint: 'Leave an empty line between paragraphs. A line that starts with # becomes a heading.' }); break;
      case 'quote': body = u.field({ id: pre + '-q', label: 'The words, as they were said or written', textarea: true, rows: 3, value: p.text, attrs: ' maxlength="' + DRAFT_LIMITS.quote + '"', cls: 'sw-short' }) +
        u.field({ id: pre + '-src', label: 'Who said or wrote it, and where', value: p.source, hint: 'For example “Edith Thorne, in a letter of 1952”.', attrs: ' maxlength="' + DRAFT_LIMITS.quoteSource + '"' }) +
        u.field({ id: pre + '-n', label: 'Its number on the Sources page', optional: true, value: p.n, hint: 'When the words are in a source the record already has.', attrs: ' inputmode="numeric" maxlength="7" autocomplete="off"', cls: 'sw-num' }); break;
      case 'figure': body = u.field({ id: pre + '-find', label: 'Find one of the family’s pictures', type: 'search', value: p.find, hint: 'Type part of its caption or the name of someone in it, then choose the picture.', attrs: ' autocomplete="off"' }) +
        '<div class="sw-pics" id="' + pre + '-pics" role="group" aria-label="Pictures to choose from">' + picsHtml(p) + '</div>' +
        u.field({ id: pre + '-cap', label: 'Caption', optional: true, value: p.caption, hint: 'Left empty, the picture’s own caption is shown.', attrs: ' maxlength="' + DRAFT_LIMITS.caption + '"' }); break;
      case 'person': body = '<div class="field" id="' + pre + '-pick"></div>' + note('A line about them in this story', p.note); break;
      case 'place': body = (visits && !visits.length ? '<p class="note">The record has no places to visit yet. Remove this part.</p>' :
        u.field({ id: pre + '-visit', label: 'Which place', value: p.visit, options: [['', visits ? 'Choose a place' : 'Reading the places…']].concat((visits || []).map((e) => [e.id, [e.title, whereOf(e)].filter(Boolean).join(', ')])).map((x): [string, string] => [x[0], x[1]]) })) + note('Why it matters to this story', p.note); break;
      case 'timeline': body = u.field({ id: pre + '-title', label: 'Heading', optional: true, value: p.title, attrs: ' maxlength="' + DRAFT_LIMITS.listTitle + '"' }) +
        '<ol class="sw-lines">' + p.lines.map((l, k) => '<li class="sw-line">' + u.field({ id: pre + '-d' + k, label: 'Date', value: l.date, attrs: ' maxlength="' + DRAFT_LIMITS.lineDate + '" autocomplete="off"', cls: 'sw-date' }) + u.field({ id: pre + '-t' + k, label: 'What happened', value: l.text, attrs: ' maxlength="' + DRAFT_LIMITS.lineText + '"' }) + (p.lines.length > 1 ? rm('data-line-rm', k, 'line') : '') + '</li>').join('') + '</ol>' +
        (p.lines.length < DRAFT_LIMITS.list ? '<p><button type="button" class="btn quiet small" data-line-add="' + i + '">Add a line</button></p>' : '<p class="note">A timeline has at most ' + DRAFT_LIMITS.list + ' lines.</p>'); break;
      case 'map': body = u.field({ id: pre + '-title', label: 'Heading', optional: true, value: p.title, attrs: ' maxlength="' + DRAFT_LIMITS.listTitle + '"' }) + '<p class="hint">Towns at most, never a street address. A place with its country is shown on a small globe.</p>' +
        '<ol class="sw-lines">' + p.places.map((x, k) => '<li class="sw-line sw-where">' + u.field({ id: pre + '-n' + k, label: 'Place', value: x.name, attrs: ' maxlength="' + DRAFT_LIMITS.place + '" autocomplete="off"' }) +
          u.field({ id: pre + '-c' + k, label: 'Country', optional: true, value: x.cc, options: [['', 'Not sure']].concat(countries()).map((c): [string, string] => [c[0], c[1]]) }) +
          u.field({ id: pre + '-y' + k, label: 'Year', optional: true, value: x.year, attrs: ' inputmode="numeric" maxlength="4" autocomplete="off"', cls: 'sw-num' }) +
          u.field({ id: pre + '-o' + k, label: 'A word about it', optional: true, value: x.note, attrs: ' maxlength="' + DRAFT_LIMITS.note + '"' }) + (p.places.length > 1 ? rm('data-place-rm', k, 'place') : '') + '</li>').join('') + '</ol>' +
        (p.places.length < DRAFT_LIMITS.list ? '<p><button type="button" class="btn quiet small" data-place-add="' + i + '">Add a place</button></p>' : '<p class="note">A map has at most ' + DRAFT_LIMITS.list + ' places.</p>'); break;
      case 'journey': body = (journeys && !journeys.length ? '<p class="note">The record has no journeys yet. Remove this part.</p>' :
        u.field({ id: pre + '-journey', label: 'Which journey', value: p.journey, hint: 'One of the journeys on record. It is shown with a small map of its route and who travelled.', options: [['', journeys ? 'Choose a journey' : 'Reading the journeys…']].concat((journeys || []).map((j) => [j.id, j.title])).map((x): [string, string] => [x[0], x[1]]) })) + note('What it is to this story', p.note); break;
      default: break;
    }
    return '<li class="sw-part" id="' + pre + '" data-kind="' + p.k + '"><div class="sw-part-h"><h3>' + esc(word) + '</h3><span class="sw-part-acts">' +
      '<button type="button" class="btn quiet small" data-up="' + i + '"' + (i === 0 ? ' disabled' : '') + '>Move up<span class="sr"> ' + esc(nth) + '</span></button>' +
      '<button type="button" class="btn quiet small" data-down="' + i + '"' + (i === parts.length - 1 ? ' disabled' : '') + '>Move down<span class="sr"> ' + esc(nth) + '</span></button>' +
      '<button type="button" class="btn quiet small" data-part-rm="' + i + '"' + (parts.length === 1 ? ' disabled' : '') + '>Remove<span class="sr"> ' + esc(nth) + '</span></button></span></div>' + body + '</li>';
  }
  function drawParts(): void {
    box.innerHTML = parts.map(partHtml).join('');
    parts.forEach((p) => {
      if (p.k !== 'person') return;
      pickers[p.id] = u.picker(u.el('sw-' + p.id + '-pick'), { id: 'sw-' + p.id + '-person', label: 'Who', placeholder: 'Type a name', value: p.person, onChange: (x) => { p.person = x ? P(x.id) || null : null; } });
    });
  }
  /* where the keyboard goes after a part was added, moved or taken away */
  function focusPart(i: number, sel: string): void {
    const li = box.children[i], at = li ? li.querySelector<HTMLElement>(sel) : null;
    if (at && !at.hasAttribute('disabled')) at.focus(); else if (li) { const any = li.querySelector<HTMLElement>('button:not([disabled]), input, textarea, select'); if (any) any.focus(); }
    if (li) li.scrollIntoView({ block: 'nearest', behavior: u.reduced() ? 'auto' : 'smooth' });
  }
  const FIRST = 'textarea, input, select';
  function blank(k: PartKind): Part {
    const id = fresh();
    switch (k) {
      case 'quote': return { k, id, text: '', source: '', n: '' };
      case 'figure': return { k, id, media: '', caption: '', find: '' };
      case 'person': return { k, id, person: null, note: '' };
      case 'place': return { k, id, visit: '', note: '' };
      case 'timeline': return { k, id, title: '', lines: [{ date: '', text: '' }, { date: '', text: '' }] };
      case 'map': return { k, id, title: '', places: [{ name: '', cc: '', year: '', note: '' }] };
      case 'journey': return { k, id, journey: '', note: '' };
      default: return { k: 'text', id, text: '' };
    }
  }
  form.addEventListener('click', (e) => {
    const add = u.hit(e, '[data-add]'), up = u.hit(e, '[data-up]'), down = u.hit(e, '[data-down]'), gone = u.hit(e, '[data-part-rm]');
    const lineAdd = u.hit(e, '[data-line-add]'), lineRm = u.hit(e, '[data-line-rm]'), placeAdd = u.hit(e, '[data-place-add]'), placeRm = u.hit(e, '[data-place-rm]'), pick = u.hit(e, '[data-pick]');
    if (!add && !up && !down && !gone && !lineAdd && !lineRm && !placeAdd && !placeRm && !pick) return;
    sync();
    /* the parts are drawn again: what was said about them is said again when the story is next looked over */
    if (!pick) u.clearErrors(form);
    if (add) {
      const k = PARTS.find((x) => x[0] === add.dataset.add);
      if (!k || parts.length >= 60) return;
      parts.push(blank(k[0])); drawParts(); focusPart(parts.length - 1, FIRST);
      return;
    }
    const at = (b: HTMLElement | null, name: string): number => (b ? Number((b.dataset[name] || '').split(':')[0]) : -1), sub = (b: HTMLElement, name: string): number => Number((b.dataset[name] || '').split(':')[1]);
    if (up || down) {
      const i = up ? at(up, 'up') : at(down, 'down'), j = up ? i - 1 : i + 1;
      if (!parts[i] || !parts[j]) return;
      const moved = parts[i]; parts[i] = parts[j]; parts[j] = moved;
      drawParts(); focusPart(j, up ? '[data-up]' : '[data-down]');
      say(partWord(moved.k) + ' moved ' + (up ? 'up' : 'down') + ': now part ' + (j + 1) + ' of ' + parts.length + '.');
    } else if (gone) {
      const i = at(gone, 'partRm');
      if (!parts[i] || parts.length < 2) return;
      const removed = parts[i]; parts.splice(i, 1); drawParts(); focusPart(Math.min(i, parts.length - 1), FIRST);
      say(partWord(removed.k) + ' removed.');
    } else if (lineAdd || lineRm) {
      const i = lineAdd ? at(lineAdd, 'lineAdd') : at(lineRm, 'lineRm'), p = parts[i];
      if (!p || p.k !== 'timeline') return;
      if (lineRm) p.lines.splice(sub(lineRm, 'lineRm'), 1); else if (p.lines.length < DRAFT_LIMITS.list) p.lines.push({ date: '', text: '' });
      drawParts(); focusPart(i, lineRm ? '[data-line-add]' : '#sw-' + p.id + '-d' + (p.lines.length - 1));
    } else if (placeAdd || placeRm) {
      const i = placeAdd ? at(placeAdd, 'placeAdd') : at(placeRm, 'placeRm'), p = parts[i];
      if (!p || p.k !== 'map') return;
      if (placeRm) p.places.splice(sub(placeRm, 'placeRm'), 1); else if (p.places.length < DRAFT_LIMITS.list) p.places.push({ name: '', cc: '', year: '', note: '' });
      drawParts(); focusPart(i, placeRm ? '[data-place-add]' : '#sw-' + p.id + '-n' + (p.places.length - 1));
    } else if (pick) {
      const li = pick.closest<HTMLElement>('.sw-part'), p = parts.find((x) => li !== null && 'sw-' + x.id === li.id);
      if (!p || p.k !== 'figure') return;
      p.media = p.media === pick.dataset.pick ? '' : pick.dataset.pick || '';
      u.el('sw-' + p.id + '-pics').innerHTML = picsHtml(p);
      const on = u.el('sw-' + p.id + '-pics').querySelector<HTMLElement>('[aria-pressed="true"]') || u.$('sw-' + p.id + '-find');
      if (on) on.focus();
    }
  });
  /* typing in a picture part's search box narrows its pictures */
  box.addEventListener('input', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || !/-find$/.test(t.id)) return;
    const p = parts.find((x) => 'sw-' + x.id + '-find' === t.id);
    if (p && p.k === 'figure') { p.find = t.value.trim(); u.el('sw-' + p.id + '-pics').innerHTML = picsHtml(p); }
  });
  function say(text: string): void { u.el('sw-live').textContent = text; }
  form.insertAdjacentHTML('beforeend', '<p class="sr" id="sw-live" role="status"></p>');
  drawParts();
  /* the places and the journeys a part can name arrive once; a part that offers them is drawn again with them
     (what is typed is read back first, while the select still has no choices to lose) */
  storiesApi.visit().then((d) => {
    if (!A.current(seq) || !box.isConnected) return;
    const redraw = parts.some((p) => p.k === 'place');
    if (redraw) sync();
    visits = d ? d.entries : [];
    if (redraw) drawParts();
  });
  journeysApi.list().then((l) => l, (): JourneyBrief[] => []).then((l) => {
    if (!A.current(seq) || !box.isConnected) return;
    const redraw = parts.some((p) => p.k === 'journey');
    if (redraw) sync();
    journeys = l;
    if (redraw) drawParts();
  });

  /* the draft as the form stands, and what is wrong with it */
  function read(sending: boolean): { draft: StoryDraft; errs: FormError[] } {
    sync();
    const title = noAngles(u.val('sw-title')), dek = noAngles(u.val('sw-dek')), body: StoryBlock[] = [], errs: FormError[] = [];
    if (title.length < DRAFT_LIMITS.titleMin) errs.push({ id: 'sw-title', msg: 'Give the story a title.' });
    const plainText = (id: string, what: string, s: string, max: number): boolean => {
      if (/[<>]/.test(s)) { errs.push({ id, msg: what + ' must be plain text: leave out < and >.' }); return false; }
      if (s.length > max) { errs.push({ id, msg: what + ' can be at most ' + max + ' characters (it has ' + s.length + ').' }); return false; }
      return true;
    };
    parts.forEach((p) => {
      const pre = 'sw-' + p.id;
      switch (p.k) {
        case 'text': {
          const bs = blocksOfText(p.text);
          if (bs.some((b) => b.type === 'text' && b.text.length > DRAFT_LIMITS.text)) errs.push({ id: pre + '-text', msg: 'One paragraph is very long. Break it up with an empty line.' });
          else if (bs.some((b) => b.type === 'heading' && b.text.length > DRAFT_LIMITS.heading)) errs.push({ id: pre + '-text', msg: 'A heading (a line that starts with #) is very long. Shorten it, or take the # away.' });
          bs.forEach((b) => { body.push(b); });
          break;
        }
        case 'quote': {
          const words = p.text.replace(/\r\n?/g, '\n').trim(), n = p.n ? Number(p.n) : 0;
          if (!words) errs.push({ id: pre + '-q', msg: 'Write the words that are quoted, or remove this quotation.' }); else plainText(pre + '-q', 'A quotation', words, DRAFT_LIMITS.quote);
          if (p.source.length < DRAFT_LIMITS.quoteSourceMin) errs.push({ id: pre + '-src', msg: 'Say who said or wrote these words, and where: a quotation needs its source.' }); else plainText(pre + '-src', 'The source of the quotation', p.source, DRAFT_LIMITS.quoteSource);
          if (p.n && (!/^\d{1,7}$/.test(p.n) || n < 1)) errs.push({ id: pre + '-n', msg: 'A source number is a whole number, as on the Sources page. Leave it empty if you are not sure.' });
          const b: StoryBlock = { type: 'quote', text: words, source: p.source };
          if (n >= 1) b.n = n;
          body.push(b);
          break;
        }
        case 'figure': {
          if (!p.media || !st.M[p.media]) { errs.push({ id: pre + '-find', msg: 'Choose the picture, or remove this part.' }); break; }
          const b: StoryBlock = { type: 'figure', media: p.media };
          if (p.caption.length > DRAFT_LIMITS.caption) errs.push({ id: pre + '-cap', msg: 'The caption can be at most ' + DRAFT_LIMITS.caption + ' characters (it has ' + p.caption.length + ').' });
          if (p.caption) b.caption = marked(p.caption);
          body.push(b);
          break;
        }
        case 'person': {
          if (!p.person) { errs.push({ id: pre + '-person', msg: 'Find the person, or remove this part.' }); break; }
          const b: StoryBlock = { type: 'person', id: p.person.id };
          if (p.note && plainText(pre + '-note', 'The line about them', p.note, DRAFT_LIMITS.note)) b.note = p.note;
          body.push(b);
          break;
        }
        case 'place': {
          if (!p.visit) { errs.push({ id: pre + '-visit', msg: 'Choose the place, or remove this part.' }); break; }
          const b: StoryBlock = { type: 'place', visit: p.visit };
          if (p.note && plainText(pre + '-note', 'Why it matters', p.note, DRAFT_LIMITS.note)) b.note = p.note;
          body.push(b);
          break;
        }
        case 'timeline': {
          const items: StoryTimelineItem[] = [];
          p.lines.forEach((l, k) => {
            if (!l.date && !l.text) return;
            if (!l.date) errs.push({ id: pre + '-d' + k, msg: 'Give this line its date, or a year.' }); else plainText(pre + '-d' + k, 'The date', l.date, DRAFT_LIMITS.lineDate);
            if (!l.text) errs.push({ id: pre + '-t' + k, msg: 'Say what happened then.' }); else if (l.text.length > DRAFT_LIMITS.lineText) errs.push({ id: pre + '-t' + k, msg: 'A line can be at most ' + DRAFT_LIMITS.lineText + ' characters (it has ' + l.text.length + ').' });
            items.push({ date: l.date, text: marked(l.text) });
          });
          if (!items.length) { errs.push({ id: pre + '-d0', msg: 'Write at least one dated line, or remove this timeline.' }); break; }
          const b: StoryBlock = { type: 'timeline', items };
          if (p.title && plainText(pre + '-title', 'The heading', p.title, DRAFT_LIMITS.listTitle)) b.title = p.title;
          body.push(b);
          break;
        }
        case 'map': {
          const places: StoryMapPlace[] = [];
          p.places.forEach((x, k) => {
            if (!x.name && !x.year && !x.note && !x.cc) return;
            const place: StoryMapPlace = { name: x.name }, year = Number(x.year);
            if (x.name.length < DRAFT_LIMITS.placeMin) errs.push({ id: pre + '-n' + k, msg: 'Name the place: the town, and its state or country.' });
            else if (plainText(pre + '-n' + k, 'The place', x.name, DRAFT_LIMITS.place) && /^\s*\d+[a-z]?[\s,]+\S/i.test(x.name)) errs.push({ id: pre + '-n' + k, msg: 'Town or city only. Please do not enter street addresses.' });
            /* a place written with its American state is put in that state, as the record's own places are */
            const state = US_CODE[(x.name.split(',').pop() || '').trim()];
            if (state && (!x.cc || x.cc === 'US')) { place.cc = 'US'; place.rg = state; } else if (x.cc) place.cc = x.cc;
            if (x.year) { if (!/^\d{3,4}$/.test(x.year) || year < 100 || year > 2100) errs.push({ id: pre + '-y' + k, msg: 'The year must be a year, for example 1900.' }); else place.year = year; }
            if (x.note && plainText(pre + '-o' + k, 'The word about it', x.note, DRAFT_LIMITS.note)) place.note = x.note;
            places.push(place);
          });
          if (!places.length) { errs.push({ id: pre + '-n0', msg: 'Name at least one place, or remove this map.' }); break; }
          const b: StoryBlock = { type: 'map', places };
          if (p.title && plainText(pre + '-title', 'The heading', p.title, DRAFT_LIMITS.listTitle)) b.title = p.title;
          body.push(b);
          break;
        }
        case 'journey': {
          if (!p.journey) { errs.push({ id: pre + '-journey', msg: 'Choose the journey, or remove this part.' }); break; }
          const b: StoryBlock = { type: 'journey', id: p.journey };
          if (p.note && plainText(pre + '-note', 'What it is to this story', p.note, DRAFT_LIMITS.note)) b.note = p.note;
          body.push(b);
          break;
        }
        default: break;
      }
    });
    const text0 = parts.find((p) => p.k === 'text');
    if (!body.some((b) => b.type === 'text')) errs.push({ id: text0 ? 'sw-' + text0.id + '-text' : '', msg: text0 ? 'Write the story: at least one paragraph.' : 'A story needs at least one paragraph: add a “Text” part.' });
    else if (body.length > DRAFT_LIMITS.blocks) errs.push({ id: '', msg: 'The story has more than ' + DRAFT_LIMITS.blocks + ' paragraphs, headings and other parts. Send it in two.' });
    if (sending && !u.val('sw-src')) errs.push({ id: 'sw-src', msg: 'Say who told the story, or where it is written down.' });
    if (sending && !u.val('sw-how')) errs.push({ id: 'sw-how', msg: 'Say when and how you came by it.' });
    const draft: StoryDraft = { title, body }, branch = u.$('sw-branch') ? u.val('sw-branch') : '';
    if (dek) draft.dek = dek;
    if (branch && st.GROUP[branch]) { draft.branch = branch; const side = st.GROUP[branch].side; if (side === 'p' || side === 'm') draft.side = side; draft.kicker = st.GROUP[branch].label.slice(0, 80); }
    if (chosen.length) draft.people = chosen.map((p) => p.id);
    return { draft, errs };
  }
  u.el('sw-preview').addEventListener('click', () => {
    const r = read(false);
    if (u.showErrors(form, r.errs)) return;
    u.el('sw-out').hidden = false;
    v.storyPreview(r.draft, u.el('sw-box'));
    u.el('sw-out').scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' });
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const r = read(true), btn = u.el('sw-send');
    if (u.showErrors(form, r.errs)) return;
    const how = u.val('sw-how'), link = u.safeUrl(how), source: StoryDraftSource = link ? { title: u.val('sw-src'), url: link } : { title: u.val('sw-src'), citation: how };
    u.busy(btn, true, 'Sending…');
    storiesApi.sendDraft(r.draft, source).then((sent) => {
      /* a change: the new version is with the administrators, so the one that waited is taken back */
      const taken: Promise<string> = old && waiting ? proposeApi.withdraw(old.id).then(() => '', (err: StoreError) => (err.code === 'already_decided' ? 'An administrator had already decided the earlier version, so it stands as it was; this one was sent as a new story.' : 'The earlier version could not be withdrawn (' + (err.message || 'try again') + '): the administrators have both.')) : Promise.resolve('');
      return taken.then((left) => {
        if (!A.current(seq)) return;
        show('<div class="wrap narrow sto-write"><div class="page-h"><h1>Thank you</h1><p>“' + esc(r.draft.title) + '” is with the administrators. Nothing is published until one of them has read it. Until then you can change it and send it again, here or under My suggestions.</p>' + (left ? '<p class="note">' + esc(left) + '</p>' : '') + '</div>' +
          '<p class="actions"><a class="btn" href="#stories">Back to the stories</a><a class="btn quiet" href="#stories-write-' + esc(encodeURIComponent(sent.id)) + '">Change it and send it again</a><a class="btn quiet" href="#mine">My suggestions</a></p></div>');
        u.main.focus({ preventScroll: true });
      });
    }, (err: StoreError) => { u.busy(btn, false); if (A.current(seq)) u.showErrors(form, [{ id: '', msg: err.message || 'The story could not be sent. Try again.' }]); });
  });
  u.title(old ? 'Change your story' : 'Write a story');
}

/* ---------- on a profile: the stories this person is in ---------- */
/* From each story's own list of people (the list of stories in memory carries it in both modes). */
v.storiesOf = (personId) => {
  const list = st.stories.filter((s) => (s.people || []).indexOf(personId) >= 0);
  if (!list.length) return '';
  return '<section class="sto-of"><h2 class="h3">' + (list.length === 1 ? 'In the story' : 'In the stories') + '</h2><ul>' + list.map((s) => '<li><a href="' + storyHref(s.slug) + '">' + esc(s.title) + '</a>' + (s.dek ? '<span>' + esc(s.dek) + '</span>' : '') + '</li>').join('') + '</ul></section>';
};

/* ---------- routes (both modes) ---------- */
addRoute({ match: 'stories', view: () => { v.stories(); }, nav: 'stories', static: true });
addRoute({ match: 'stories-places', view: (n) => { v.storiesPlaces(n); }, nav: 'stories', static: true });
addRoute({ match: /^s-(.+)$/, view: (n, m) => { v.story(m ? m[1] : '', n); }, nav: 'stories', static: true });
/* other spellings of the same pages land on them */
addRoute({ match: /^story-(.+)$/, view: (_n, m) => { nav.go('s-' + (m ? m[1] : ''), { replace: true }); }, nav: 'stories', static: true });
addRoute({ match: 'visit', view: () => { nav.go('stories-places', { replace: true }); }, nav: 'stories', static: true });
/* writing is for the online site only */
if (st.api) {
  addRoute({ match: 'stories-write', view: (n) => { v.storyWrite(n); }, nav: 'stories' });
  /* a draft of the reader's own, by the id of the suggestion that carries it: changed and sent again */
  addRoute({ match: /^stories-write-(.+)$/, view: (n, m) => { v.storyWrite(n, m ? decodeURIComponent(m[1]) : ''); }, nav: 'stories' });
}
