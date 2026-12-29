/* The Stories section: stories and places to see, together.

     #stories          every story, as large cards
     #s-<slug>         one story, as a designed article (the address chapters have always had; #story-<slug>
                       is accepted too and lands on it)
     #stories-places   every place to visit, near home first (the old "Places to see" page; #visit lands here)

   One page draws every story: from its document (story-md.ts), or, for a draft sent before stories were documents
   and in the read-only build, from the older list of blocks (stories-api.ts). It never throws on a text it does not
   understand and never prints one raw: what it does not know is left out.

   Both modes: the read-only build draws the same pages from data/stories.json, data/visit.json and the
   people index. Online, the list draws its covers from the list itself, and every other page asks for the people and
   pictures it names, by id, before it draws them (story-needs.ts). Nothing here writes: story-edit.ts does. */
import './ui.ts';
import { grownOnSite } from './grown.ts';
import { reloadIfUpdated } from './fresh.ts';
import './start.ts';
import type { Topology } from 'topojson-specification';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { anyPage, approveFirst } from './hand.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { townOf } from './places.ts';
import { shareButton } from './share.ts';
import { BLOCK_MARK, draftOf, marksOfDoc, placesOfStory, proposedOf, readMinutes, refsOf, storiesApi, storyPeople, toDoc } from './stories-api.ts';
import { withoutTwins } from './story-sources.ts';
import { arrived, citesFrom, marksHtml, sourcesHtml } from './story-cites.ts';
import type { Cites } from './story-cites.ts';
import { REL, cap, concerned, drawHooks, drawJourneys, figureOf, globeLeft, journeysNamed, mediaOf, pairs, personCard, placeCard, relOf, storyHref, whereOf } from './story-draw.ts';
import { pictureOf } from './photos-api.ts';
import { canDraw, needDrawing } from './story-needs.ts';
import type { Drawing, Relevance } from './story-draw.ts';
import { ELSEWHERE, NEAR, inPageOrder } from './visit-list.ts';
import type { PlaceListing } from './stories-api.ts';
import { isWithdrawn } from './propose.ts';
import { renderStory } from './story-md.ts';
import { PERSON_LINK, allowInline } from './inline.ts';
import { goesTo, newLink } from './review-links.ts';
import type { SourceMark } from './story-md.ts';
import type { StoryBlock, StoryDoc, StoryMapPlace, StoryTimelineItem } from './stories-api.ts';
import type { Globe, GlobeFeature, GlobeTarget, GlobeTopology, LonLat } from './globe.ts';
import type { Grave, LightPerson, Media, Source, StoreError, Story, VisitData, VisitEntry } from './types.ts';
import { journeyCard } from './journey.ts';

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
        chapter or draft, or what a suggestion proposes (`{story, pictures}`). Never throws; what it cannot
        read is left out. Safe for text nobody has checked yet: everything is escaped. */
    storyPreview(story: unknown, box: HTMLElement, newStory?: boolean): void;
    /** Draws the story each suggestion of `list` carries as a draft into its placeholder under `root`
        (`[data-story-draft="<suggestion id>"]`, which `A.suggestionBody` writes): the review queue and "My suggestions".
        Under a draft of the reader's own that was turned down stands the way to change it and send it again. */
    storyDrafts(root: ParentNode, list: readonly { id: string; kind?: string; status?: string; note?: string; by?: { sub: string }; proposed?: Record<string, unknown> }[]): void;
    /** The block for a profile: the stories this person is in, by title ('' when there are none). */
    storiesOf(personId: string): string;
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

/* ---------- inline markup: <b>, <i>, <em>, <strong> and [[person-id|words]], and nothing else ---------- */
/* the three tags and no other markup (inline.ts), then the links to people */
function inline(text: string): string {
  return allowInline(text).replace(PERSON_LINK, (_m, id: string, words: string) => (A.absent(id) ? words : '<a href="#p-' + id + '">' + words + '</a>'));
}
/* the same text with the markup taken out, for an alt text or a label */
function plain(text: string | undefined): string { return String(text || '').replace(BLOCK_MARK, '').replace(PERSON_LINK, '$2').replace(/<\/?(?:b|i|em|strong)>/gi, ''); }

/* ---------- what one article is drawn from ---------- */
interface Ctx extends Drawing {
  doc: StoryDoc;
  /** the places of each map block, in order */
  maps: StoryMapPlace[][];
  /** a draft shown for review, not a page of its own: no way to other stories */
  preview: boolean;
  /** a new story under review: each of its links is new */
  newLinks?: boolean;
}

/* the words of a block as HTML, with the marks in them (`[^12]`) and those of the whole block after them */
function cited(ctx: Ctx, html: string, src?: readonly number[]): string {
  const mark = BLOCK_MARK.source, group = new RegExp('\\s*(' + mark + '(?:\\s*' + mark + ')*)', 'g');
  return (html + (src || []).map((n) => '[^' + n + ']').join('')).replace(group, (_m, marks: string) => marksHtml(ctx.cites, Array.from(marks.matchAll(BLOCK_MARK), (x): SourceMark => Number(x[1]))));
}

/* ---------- figures ---------- */
function figure(ctx: Ctx, m: Media, caption?: string, cls?: string, src?: number[]): string { return figureOf(ctx, m, caption || src ? cited(ctx, inline(caption || m.caption || ''), src) : esc(m.caption || ''), plain(caption || m.caption), cls); }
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
    b.items.map((it) => '<li><span class="when">' + esc(it.date) + '</span><span class="what">' + cited(ctx, inline(it.text), it.src) + who(it) + '</span></li>').join('') + '</ol></section>';
}

/* ---------- the small map: a list of the places always, and a globe when it can be drawn ---------- */
const TOOLS: [string, string, string, boolean][] = [['in', 'Zoom in', 'M6 1.5v9M1.5 6h9', false], ['out', 'Zoom out', 'M1.5 6h9', false], ['home', 'Show every place', 'M6 .6v2.2M6 9.2v2.2M.6 6h2.2M9.2 6h2.2', true]];
function mapBlock(ctx: Ctx, b: Extract<StoryBlock, { type: 'map' }>): string {
  const k = ctx.maps.push(b.places) - 1;
  /* a globe needs the map geometry and at least one place with a country; a phone gets one per article */
  const globe = FH.geo === true && b.places.some((p) => p.cc) && globeLeft(ctx);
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
/* the opening paragraph gets its large first letter when it is long enough to carry one */
function firstClass(words: string): string { return words.length > 220 && /^[A-Za-zÀ-ÿ]/.test(words) ? 'first' : ''; }
function bodyHtml(ctx: Ctx): string {
  /* under review a link says where it goes (review-links.ts) */
  if (ctx.doc.text) return renderStory(ctx.doc.text, { ...drawHooks(ctx), first: firstClass, ...(ctx.preview ? { link: ctx.newLinks ? newLink : goesTo } : {}) });
  const body = ctx.doc.body;
  let html = '', first = true;
  for (let i = 0; i < body.length; i++) {
    const b = body[i];
    switch (b.type) {
      case 'heading': html += '<h2>' + cited(ctx, esc(b.text)) + '</h2>'; break;
      case 'text': {
        const drop = first && firstClass(plain(b.text)) !== '';
        first = false;
        html += '<p' + (drop ? ' class="first"' : '') + '>' + cited(ctx, inline(b.text), b.src) + '</p>';
        break;
      }
      case 'quote': {
        const s = b.n ? ctx.cites.known[b.n] : undefined, said = b.source || (s ? s.title : '');
        html += '<figure class="sto-quote"><blockquote><p>' + cited(ctx, esc(b.text), b.src) + '</p></blockquote>' + (said || b.n ? '<figcaption>' + cited(ctx, esc(said), b.n ? [b.n] : []) + '</figcaption>' : '') + '</figure>';
        break;
      }
      case 'figure': {
        /* figures in a row: two that fit side by side share the measure (and stack on a phone) */
        const m = mediaOf(ctx, b.media), nx = body[i + 1], m2 = nx && nx.type === 'figure' ? mediaOf(ctx, nx.media) : undefined;
        /* the marks of one that is not drawn are counted all the same */
        if (!m) { cited(ctx, esc(b.caption || ''), b.src); break; }
        if (nx && nx.type === 'figure' && m2 && pairs(m) && pairs(m2)) { html += '<div class="sto-pair">' + figure(ctx, m, b.caption, '', b.src) + figure(ctx, m2, nx.caption, '', nx.src) + '</div>'; i++; }
        else html += figure(ctx, m, b.caption, '', b.src);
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
        const j = ctx.journeys[b.id];
        if (j) html += journeyCard(j, { note: b.note, noMap: !globeLeft(ctx) });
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
  const d = ctx.doc, m = d.hero ? mediaOf(ctx, d.hero) : undefined, mins = d.minutes || readMinutes(d), written = !!(d.text || d.body).length;
  const tall = !!m && !!m.w && !!m.h && m.w / m.h < 1.25;
  const everyone = storyPeople(d).map(P).filter(known), listed = d.people.map(P).filter(known), faces = (listed.length ? listed : everyone).slice(0, FACES);
  const i = ctx.preview ? -1 : st.stories.findIndex((x) => x.slug === d.slug), prev = i > 0 ? st.stories[i - 1] : undefined, next = i >= 0 ? st.stories[i + 1] : undefined;
  const head = '<div class="sto-hero-t"><p class="eyebrow">' + esc(filedUnder(d).concat(written ? [mins + ' min read'] : []).join(' · ') || 'Story') + '</p>' +
    '<h1' + (d.title.length > 48 ? ' class="long"' : '') + '>' + esc(d.title || 'Untitled story') + '</h1>' + (d.dek ? '<p class="sto-dek">' + esc(d.dek) + '</p>' : '') +
    (faces.length ? '<ul class="sto-faces" aria-label="The people in this story">' + faces.map((p) => '<li><a class="' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + u.avatar(p) + '<span>' + esc(p.name) + '</span></a></li>').join('') +
      (everyone.length > faces.length ? '<li><button type="button" class="sto-faces-more" data-to="people">and ' + (everyone.length - faces.length) + ' more</button></li>' : '') + '</ul>' : '') + '</div>';
  const body = bodyHtml(ctx);
  /* the cards the story names itself stand in its text; at the end, every place that belongs to it */
  return '<article class="sto-art side-' + esc(d.side || 'p') + (ctx.preview ? ' sto-preview' : '') + '">' +
    (ctx.preview ? '' : '<p class="sto-back"><a href="#stories"><span aria-hidden="true">←</span> All stories</a><span class="sto-acts">' + (anyPage() && d.version ? '<a class="btn quiet small sto-edit" href="#stories-edit-' + esc(d.slug) + '">' + (approveFirst() ? 'Suggest a change to this story' : 'Edit this story') + '</a>' : '') + shareButton('story', d.slug, d.title || 'this story', 'small') + '</span></p>') +
    '<header class="sto-hero' + (m ? (tall ? ' tall' : ' wide') : '') + '">' + head + (m ? figure(ctx, m, undefined, 'sto-hero-fig') : '') + '</header>' +
    '<div class="sto-body">' + (body || '<p class="note">This story has no text yet.</p>') + '</div>' +
    '<footer class="sto-end">' +
    (everyone.length ? '<section data-part="people" tabindex="-1"><h2>People in this story</h2><div class="sto-cast">' + everyone.map((p) => u.chip(p, [u.when(p), relOf(p.id, true)].filter(Boolean).join(' · '))).join('') + '</div></section>' : '') +
    (ctx.places.length ? '<section data-part="places"><h2>See it in person</h2><div class="sto-places">' + ctx.places.map((sp) => placeCard(ctx, sp.entry, { note: sp.note })).join('') + '</div>' +
      (ctx.preview ? '' : '<p class="note"><a href="#stories-places">All the places to visit</a></p>') + '</section>' : '') +
    sourcesHtml(ctx.cites, body) +
    (prev || next ? '<nav class="sto-nav" aria-label="Other stories">' + (prev ? navCard(prev, 'Previous story', 'prev') : '<span></span>') + (next ? navCard(next, 'Next story', 'next') : '') + '</nav>' : '') +
    '</footer></article>';
}
function navCard(s: Story, label: string, cls: string): string {
  return '<a class="sto-nav-a ' + cls + ' side-' + esc(s.side || 'p') + '" href="' + storyHref(s.slug) + '"><span>' + label + '</span><b>' + esc(s.title) + '</b></a>';
}

/* What an article needs besides its own text: the places to visit, and the source records it cites. A chapter
   of the API arrives with its sources; a draft, and the read-only build, have them looked up by number. */
function citesOfDoc(doc: StoryDoc, known: Record<number, Source>, preview: boolean): Cites {
  const marks = marksOfDoc(doc), general = doc.general || [], fresh = withoutTwins(doc.fresh || [], [...marks, ...general], known);
  return citesFrom(marks, { general: [...general, ...fresh.map((d) => d.ref)], known, fresh, preview, route: 's-' + doc.slug });
}
function gather(doc: StoryDoc, preview: boolean): Promise<Ctx> {
  const refs = refsOf(doc);
  return Promise.all([storiesApi.placesOf(doc), doc.sources ? Promise.resolve(doc.sources) : storiesApi.sources(refs.sources.concat(doc.general || [])), st.api && !st.loaded ? {} : journeysNamed(refs.journeys, doc.journeys)]).then((r) => {
    const ctx: Ctx = { doc, cites: citesOfDoc(doc, r[1], preview), places: r[0], waiting: doc.waiting, figs: [], maps: [], globes: 0, preview, journeys: r[2] };
    return needDrawing([doc], { places: ctx.places, journeys: ctx.journeys, pictures: doc.gallery, waiting: doc.waiting }).then(() => ctx);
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
  drawJourneys(root, ctx, alive);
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
    /* an address the story had before its title changed: the current one takes its place, without a step in the history */
    if (ctx.doc.slug && ctx.doc.slug !== slug) nav.set('s-' + ctx.doc.slug);
    const said = st.flash; st.flash = null;
    show((said ? '<p class="flash sto-said" role="status">' + esc(said) + '</p>' : '') + articleHtml(ctx));
    const art = u.main.querySelector<HTMLElement>('.sto-art');
    if (art) wire(art, ctx, () => A.current(seq));
    u.title(ctx.doc.title);
    arrived();
  }, (e: StoreError) => { if (A.current(seq)) u.problem(e.status === 404 ? 'Story not found' : 'This story could not be opened', e.status === 404 ? { message: 'There is no story at this address. It may have been renamed.' } : e, e.status === 404 ? null : () => { A.route(); }); });
};

/* A draft, or any chapter, drawn into a box of another page (the review queue). Drawn at once from what
   is in memory; the places to visit and the sources it cites are added when they arrive. */
let previews = 0;
const atOnce = (doc: StoryDoc): Ctx => ({ doc, cites: citesOfDoc(doc, doc.sources || {}, true), places: [], waiting: doc.waiting, figs: [], maps: [], globes: 0, preview: true, journeys: {} });
/** The same as HTML, from what is in memory (story-review.ts `storyDraftPreview`). */
export function previewOf(story: unknown): string {
  try { return articleHtml(atOnce(toDoc(story))); }
  catch { return '<p class="note">This draft could not be drawn as a story.</p>'; }
}
/* The stories of a long list of suggestions are not all read before any is drawn: from this many on, each reads what it
   shows when it is drawn. */
const DRAFTS_AT_ONCE = 20;
/** What the stories among some suggestions, as they were drafted, show: whoever draws their cards asks first, and each
    draft is then drawn at once. */
export function needDrafts(list: readonly { kind?: string; proposed?: Record<string, unknown> }[]): Promise<void> {
  const docs = st.loaded ? list.filter((s) => draftOf(s)).slice(0, DRAFTS_AT_ONCE).map((s) => toDoc(proposedOf(s))) : [];
  return docs.length ? needDrawing(docs, { waiting: Object.assign({}, ...docs.map((d) => d.waiting)) as Record<string, Media> }).catch(() => undefined) : Promise.resolve();
}
v.storyPreview = (story, box, newStory) => {
  const doc = toDoc(story), n = String(++previews);
  box.dataset.stoPreview = n;
  const alive = (): boolean => box.isConnected && box.dataset.stoPreview === n;
  const draw = (ctx: Ctx): void => {
    if (!alive()) return;
    try {
      box.innerHTML = articleHtml({ ...ctx, newLinks: newStory });
      const art = box.querySelector<HTMLElement>('.sto-art');
      if (art) wire(art, ctx, alive);
    } catch { box.innerHTML = '<p class="note">This draft could not be drawn as a story.</p>'; }
  };
  /* at once when everyone and every picture it names are here; else they are read first */
  const beside = { pictures: doc.gallery, waiting: doc.waiting }, ready = canDraw([doc], beside);
  if (ready) draw(atOnce(doc));
  else box.innerHTML = '<p class="note" role="status">Reading the draft…</p>';
  (ready ? Promise.resolve() : needDrawing([doc], beside).then(null, () => { }).then(() => { draw(atOnce(doc)); }))
    .then(() => gather(doc, true)).then((ctx) => { if (ctx.places.length || Object.keys(ctx.cites.known).length || Object.keys(ctx.journeys).length) draw(ctx); }, () => { });
};
v.storyDrafts = (root, list) => {
  const me = st.user ? st.user.sub : '';
  root.querySelectorAll<HTMLElement>('[data-story-draft]').forEach((box) => {
    const s = list.find((x) => x.id === box.dataset.storyDraft), draft = draftOf(s);
    if (!s || !draft) return;
    v.storyPreview(proposedOf(s), box, s.status === 'pending' && typeof s.proposed?.base !== 'string');
    /* what the draft was kept with (the version it is of, its waiting pictures) is not for reading: the page that
       drew the card listed it under the story as it came */
    const raw = draft && typeof draft === 'object' && 'markdown' in draft ? box.nextElementSibling : null;
    if (raw && raw.matches('dl.facts')) raw.remove();
    /* the reader's own draft after it was turned down: changed where it was written (one that waits has this on its card) */
    const mine = !s.by || s.by.sub === me, open = s.status === 'rejected' && !isWithdrawn(s);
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
  const m = s.heroMedia || (s.hero ? pictureOf(s.hero) : undefined), filed = filedUnder(s);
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
    (list.length ? '<div class="sto-list">' + list.map(storyCard).join('') + '</div>' : '<p class="note sto-empty">' + (grownOnSite(st.meta) ? 'No story has been written yet. Yours can be the first.' : 'The stories are still being written. The places to visit are ready.') + '</p>') +
    (anyPage() ? '<aside class="sto-invite"><div><h2>Do you know a story?</h2><p>Write it down as you would tell it. ' + (approveFirst() ? 'An administrator reads it and adds it to the stories here.' : 'It joins the stories here as soon as you save it.') + '</p></div><a class="btn" href="#stories-write">Write a story</a></aside>' : ''));
  u.title('Stories');
  /* the read-only build: its list says nothing of how long a read each is, so it is counted from the text (in memory) */
  if (list.length && !st.api) storiesApi.all().then((docs) => {
    if (st.stories !== list) return;
    const mins = new Map(docs.filter((d) => d.body.length).map((d): [string, number] => [d.slug, readMinutes(d)]));
    u.main.querySelectorAll<HTMLElement>('.sto-card-m[data-min]').forEach((at) => { const n = mins.get(at.dataset.min || ''); if (n) at.textContent = n + ' min read'; });
  }, () => { });
};

/* ---------- every place to visit ---------- */
const shown: Record<Relevance, boolean> = { names: true, unit: true, context: true };
function isRelevance(s: string | undefined): s is Relevance { return s === 'names' || s === 'unit' || s === 'context'; }
const allShown = (): boolean => shown.names && shown.unit && shown.context;
/* places drawn at a time, online, when the record has more than these; and how many a search for one place asks for */
const PLACES_AT_ONCE = 24, PLACES_AT_MOST = 200;

/* one section of the page (visit-list.ts), by what it holds */
interface SectionCount { key: string; places: number; grounds: number; buried: number }
/* The places as they are shown with one choice of kinds. `entries` is what has been read of them, in the page's order:
   all of them at once for a small record and the read-only build; for a large one online, a page at a time (`more`). */
interface PlacesView {
  total: number;
  buried: number;
  sections: SectionCount[];
  entries: VisitEntry[];
  stories(id: string): readonly { slug: string; title: string }[] | undefined;
  /** the next of them, added to `entries` and ready to be drawn */
  more(limit: number): Promise<void>;
  /** the burial grounds of a section: those here at once, or a page of them from `offset` */
  grounds(key: string): Grave[] | null;
  groundsFrom(key: string, offset: number): Promise<{ total: number; graves: Grave[] }>;
}
/* the record of places as the page knows it: what does not change with the choice of kinds */
interface PlacesRecord {
  all: number;
  counts: Record<Relevance, number>;
  regions: VisitData['regions'];
  unplaced: number;
  view(): PlacesView | Promise<PlacesView>;
}

/* The pictures of the places, and the people they name: a name is a link by the id the record of places has, so the
   page reads and works without them; they are asked for so that each link carries the person's name, while that is a
   few requests (the burial grounds of a large family name thousands). A failure leaves the links by id. */
const NAMES_ASKED = 400;
function drawable(entries: readonly VisitEntry[], graves: readonly Grave[]): Promise<void> {
  const buried = graves.flatMap((g) => g.people.map((q) => q.id));
  const named = buried.length + entries.reduce((n, e) => n + (e.people || []).length, 0);
  return needDrawing([{ people: named > NAMES_ASKED ? [] : buried }], { places: entries.map((entry) => ({ entry: named > NAMES_ASKED ? { media: entry.media } : entry })) }).then(null, () => { });
}
/* everything is here: the choice of kinds only lays it out again */
function wholeRecord(d: VisitData, stories: (id: string) => readonly { slug: string; title: string }[] | undefined): PlacesRecord {
  const entries = d.entries || [], graves = d.graves || [];
  const count = (rel: Relevance): number => entries.filter((e) => e.relevance === rel).length;
  return {
    all: entries.length, counts: { names: count('names'), unit: count('unit'), context: count('context') }, regions: d.regions || [], unplaced: d.unplaced || 0,
    view: () => {
      const sections = inPageOrder<VisitEntry, Grave>({ regions: d.regions, entries, graves }, shown), list = sections.flatMap((x) => x.entries);
      return {
        total: list.length, buried: graves.reduce((n, g) => n + g.people.length, 0), entries: list, stories,
        sections: sections.map((x) => ({ key: x.key, places: x.entries.length, grounds: x.grounds.length, buried: x.grounds.reduce((n, g) => n + g.people.length, 0) })),
        more: () => Promise.resolve(), grounds: (key) => sections.find((x) => x.key === key)?.grounds || [], groundsFrom: () => Promise.resolve({ total: 0, graves: [] }),
      };
    },
  };
}
/* online, more than one answer holds: each choice of kinds is read from its first page on. `first`: the page read already, of every kind */
function pagedRecord(first: PlaceListing): PlacesRecord {
  const known: Record<string, { slug: string; title: string }[]> = {};
  const rel = (): string | undefined => (allShown() ? undefined : REL.map((r) => r[0]).filter((k) => shown[k]).join(','));
  const viewOf = (from: PlaceListing): PlacesView => {
    const entries: VisitEntry[] = [];
    const take = (a: PlaceListing): void => { Object.assign(known, a.stories); entries.push(...a.entries); view.total = a.total; };
    const view: PlacesView = {
      total: from.total, buried: from.buried, sections: from.sections, entries, stories: (id) => known[id],
      more: (limit) => storiesApi.placeListing({ offset: entries.length, limit, rel: rel() }).then((a) => {
        if (!a) return;
        return drawable(a.entries, []).then(() => { take(a); if (!a.entries.length) view.total = entries.length; });
      }),
      grounds: (key) => (first.graves ? inPageOrder<VisitEntry, Grave>({ regions: first.regions, entries: [], graves: first.graves }, shown).find((x) => x.key === key)?.grounds || [] : null),
      groundsFrom: (key, offset) => storiesApi.placeGrounds(key, offset),
    };
    take(from);
    return view;
  };
  return {
    all: first.all, counts: first.counts, regions: first.regions, unplaced: first.unplaced,
    view: () => {
      if (allShown()) return drawable(first.entries, first.graves || []).then(() => viewOf(first));
      return storiesApi.placeListing({ offset: 0, limit: PLACES_AT_ONCE, rel: rel() }).then((a) => { const x = a || { ...first, total: 0, entries: [], sections: [] }; return drawable(x.entries, []).then(() => viewOf(x)); });
    },
  };
}
/* The places to visit, ready to be drawn; null when this copy of the record has none. Online one answer brings the first
   of them in the page's order, with everything when the record is small; the read-only build has them all in memory. */
function readPlaces(): Promise<PlacesRecord | null> {
  if (!st.api) {
    return Promise.all([storiesApi.visit(), storiesApi.all().then((d) => d, (): StoryDoc[] => [])]).then(([d, docs]) => {
      if (!d) return null;
      /* the stories each place belongs to (the same rule the story page uses) */
      const inStories = new Map<string, { slug: string; title: string }[]>();
      docs.forEach((doc) => { placesOfStory(doc, d).forEach((sp) => { const l = inStories.get(sp.entry.id); if (l) l.push(doc); else inStories.set(sp.entry.id, [doc]); }); });
      return drawable(d.entries || [], d.graves || []).then(() => wholeRecord(d, (id) => inStories.get(id)));
    });
  }
  return storiesApi.placeListing({ offset: 0, limit: PLACES_AT_ONCE }).then((a) => {
    if (!a) return null;
    if (a.entries.length < a.all || !a.graves) return drawable(a.entries, a.graves || []).then(() => pagedRecord(a));
    return drawable(a.entries, a.graves).then(() => wholeRecord({ regions: a.regions, entries: a.entries, graves: a.graves || [], unplaced: a.unplaced }, (id) => a.stories[id]));
  });
}

v.storiesPlaces = (seq) => {
  /* the heading and the tabs at once; the places wait in the panel under them */
  const panel = tabPage('places', '');
  u.title('Places to visit');
  sweep();
  /* (the choice of kinds as it was left is applied when the page is drawn) */
  const read = readPlaces().then((r) => (r ? Promise.resolve(r.view()).then((first) => ({ r, first })) : null));
  u.whileLoading(panel, 'Finding the places to visit…', read, { shape: 'cards', count: 4 }).then((got) => {
    if (!A.current(seq)) return;
    if (!got) { tabPage('places', '<p class="note sto-empty">The places to visit are not part of this copy of the family record yet.</p>'); return; }
    if (!got.r.all && grownOnSite(st.meta)) { tabPage('places', '<p class="note sto-empty">There are no places to visit yet. The list comes from research files, when a family keeps them; graves and homes are on each person’s page, and on <a href="#times">Places and times</a>.</p>'); return; }
    drawPlaces(got.r, got.first, seq);
  }, (e: StoreError) => {
    if (!A.current(seq) || !panel.isConnected) return;
    panel.innerHTML = '<p class="field-err" role="alert">The places to visit could not be read: ' + esc(e.message) + ' <button type="button" class="btn quiet small" id="sto-retry">Try again</button></p>';
    u.el('sto-retry').addEventListener('click', () => { A.route(); });
  });
};
function drawPlaces(rec: PlacesRecord, initial: PlacesView, seq: number): void {
  const regions = rec.regions, figs: Media[] = [];
  const nearNames = regions.filter((r) => r.near).map((r) => r.label);
  const nearText = nearNames.length > 1 ? nearNames.slice(0, -1).join(', ') + ' and ' + nearNames[nearNames.length - 1] : nearNames[0] || '';
  const count = (rel: Relevance): number => rec.counts[rel];
  tabPage('places',
    '<div class="sto-filter"><p class="sto-filter-l" id="sto-rel-l">Which places to show</p><div class="sto-chips" role="group" aria-labelledby="sto-rel-l">' +
    REL.map((r) => '<button type="button" class="sto-chip" data-rel="' + r[0] + '" aria-pressed="' + shown[r[0]] + '" title="' + esc(r[2]) + '"' + (count(r[0]) ? '' : ' disabled') + '>' + r[1] + ' <span>' + count(r[0]) + '</span></button>').join('') + '</div>' +
    '<p class="note" id="sto-n" aria-live="polite"></p></div><div id="sto-places"></div><div id="sto-more"></div>');
  const box = u.el('sto-places'), foot = u.el('sto-more');
  const alive = (): boolean => A.current(seq) && box.isConnected;
  let view = initial, turn = 0, reading = false, sought = '';
  const people = (g: Grave): string => g.people.map(concerned).join(', ');
  const ground = (g: Grave): string => '<li><b>' + esc(g.place) + '</b><span>' + people(g) + '</span></li>';
  const labelOf = (key: string): string => (key === NEAR ? nearText || 'the places near home' : key === ELSEWHERE ? 'Elsewhere' : regions.find((r) => r.id === key)?.label || key);
  /* the burial grounds of a section, folded away until asked for (they name ancestors: shown with that choice) */
  function gravesOf(s: SectionCount): string {
    if (!s.grounds) return '';
    const label = labelOf(s.key), here = view.grounds(s.key);
    return '<details class="sto-graves" data-graves="' + esc(s.key) + '"><summary>' + (label === 'Elsewhere' ? 'Family graves not yet sorted into a state' : 'Family graves in ' + esc(label)) + ': ' + plural(s.buried, 'person', 'people') + ' in ' + plural(s.grounds, 'burial ground', 'burial grounds') + '</summary><ul>' +
      (here ? here.map(ground).join('') : '') + '</ul>' + (here ? '' : '<div class="sto-graves-more"></div>') + '</details>';
  }
  /* a section's frame: its heading says how many it has, whether or not they are all here yet */
  function frame(s: SectionCount, k: number): string {
    const cards = s.places ? '<div class="sto-places"></div>' : '';
    if (s.key === NEAR) return '<section class="sto-near" data-sec="' + k + '"><div class="sto-sec-h"><h2>Near home</h2><p class="note">Within a day’s drive' + (nearText ? ': ' + esc(nearText) : '') + ' · ' + plural(s.places, 'place', 'places') + '</p></div>' + (cards || '<p class="note">Nothing near home matches this choice.</p>') + '</section>';
    const r = regions.find((x) => x.id === s.key);
    const name = s.key === ELSEWHERE || !r ? 'Elsewhere' : esc(r.label) + (r.country !== r.label && r.country !== 'United States' ? ', ' + esc(r.country) : '');
    return '<section class="sto-region" data-sec="' + k + '"><h3>' + name + ' <span>' + (s.places ? plural(s.places, 'place', 'places') : 'graves only') + '</span></h3>' + cards + '</section>';
  }
  /* Lays out what has been read and is not on the page yet, at the end of what is there: nothing above moves. A section's
     graves follow once all its places have come. */
  function lay(): void {
    const sections = view.sections, have = view.entries.length;
    let start = 0;
    for (let k = 0; k < sections.length; k++) {
      const s = sections[k];
      if (s.places && start >= have) break;
      let sec = box.querySelector<HTMLElement>('[data-sec="' + k + '"]');
      if (!sec) {
        if (s.key !== NEAR && !box.querySelector('.sto-far')) box.insertAdjacentHTML('beforeend', '<div class="sto-sec-h sto-far"><h2>Further afield</h2><p class="note">By state, then other countries</p></div>');
        box.insertAdjacentHTML('beforeend', frame(s, k));
        sec = box.lastElementChild as HTMLElement;
      }
      const cards = sec.querySelector<HTMLElement>(':scope > .sto-places');
      if (cards) cards.insertAdjacentHTML('beforeend', view.entries.slice(start + cards.childElementCount, Math.min(start + s.places, have)).map((e) => placeCard({ figs }, e, { stories: view.stories(e.id)?.slice(), share: true })).join(''));
      start += s.places;
      if (start > have) break;
      if (!sec.dataset.whole) { sec.dataset.whole = '1'; sec.insertAdjacentHTML('beforeend', gravesOf(s)); }
    }
    if (have >= view.total && rec.unplaced && shown.names && !box.querySelector('.sto-foot')) box.insertAdjacentHTML('beforeend', '<p class="note sto-foot">“Elsewhere” holds ' + plural(rec.unplaced, 'burial place', 'burial places') + ' whose wording names no state or country and that nothing else in the record places; each is on the person’s own page under “Buried”.</p>');
    more();
  }
  function more(failed?: string): void {
    const left = view.total - view.entries.length;
    foot.innerHTML = left > 0 ? '<p class="actions">' + (failed ? '<span class="note" role="alert">' + esc(failed) + '</span><br>' : '') + '<button type="button" class="btn quiet" id="sto-more-b">Show more places (' + left + ' left)</button></p>' : '';
    const b = u.$('sto-more-b'); if (b) b.addEventListener('click', () => { grow(b); });
  }
  /* the next page goes in under what is there, and the focus to the first of it */
  function grow(btn: HTMLElement): void {
    if (reading) return;
    const t = turn, from = view.entries.length;
    reading = true;
    u.busy(btn, true, 'Fetching more places…');
    view.more(PLACES_AT_ONCE).then(() => {
      if (t !== turn || !alive()) return;
      reading = false;
      lay();
      const next = box.querySelectorAll<HTMLElement>('article.sto-place')[from]; if (next) { next.tabIndex = -1; next.focus({ preventScroll: true }); }
    }, (e: StoreError) => { if (t === turn && alive()) { reading = false; if (e.code !== 'signin') more(e.message); } });
  }
  /* a place that was shared is read up to, when it is not among those drawn yet (share.ts asks for it) */
  function seek(): void {
    if (!sought || reading || !alive()) return;
    if (view.entries.some((e) => e.id === sought) || view.entries.length >= view.total) { sought = ''; return; }
    const t = turn, had = view.entries.length;
    reading = true;
    view.more(PLACES_AT_MOST).then(() => { if (t !== turn || !alive()) return; reading = false; lay(); if (view.entries.length > had) seek(); }, () => { if (t === turn) { reading = false; sought = ''; more(); } });
  }
  function draw(): void {
    figs.length = 0;
    box.innerHTML = '';
    const nothing = !shown.names && !shown.unit && !shown.context;
    if (nothing || !view.sections.length) { box.innerHTML = '<p class="note">Nothing is chosen. Choose at least one of the three above.</p>'; foot.innerHTML = ''; }
    else lay();
    u.el('sto-n').textContent = 'Showing ' + (nothing ? 0 : view.total) + ' of ' + plural(rec.all, 'place', 'places') + (view.buried ? ', and the burial grounds of ' + plural(view.buried, 'more person', 'more people') + (shown.names ? '' : ' (shown with “Names an ancestor”)') : '') + '.';
  }
  /* the graves of a section, when it is opened: read a page at a time */
  function openGraves(d: HTMLDetailsElement): void {
    const at = d.querySelector<HTMLElement>(':scope > .sto-graves-more'), ul = d.querySelector('ul');
    if (!at || !ul || !d.open || d.dataset.read) return;
    d.dataset.read = '1';
    const read = (offset: number): void => {
      u.whileLoading(at, 'Reading the burial grounds…', view.groundsFrom(d.dataset.graves || '', offset), { shape: 'rows', count: 3 }).then((r) => {
        if (!d.isConnected) return;
        ul.insertAdjacentHTML('beforeend', r.graves.map(ground).join(''));
        const left = r.total - ul.childElementCount;
        at.innerHTML = left > 0 && r.graves.length ? '<p class="actions"><button type="button" class="btn quiet small">Show more burial grounds (' + left + ' left)</button></p>' : '';
        const b = at.querySelector('button'); if (b) b.addEventListener('click', () => { u.busy(b, true, 'Reading more…'); read(ul.childElementCount); });
      }, (e: StoreError) => {
        if (!d.isConnected || e.code === 'signin') return;
        at.innerHTML = '<p class="field-err" role="alert">' + esc(e.message) + ' <button type="button" class="btn quiet small">Try again</button></p>';
        at.querySelector('button')?.addEventListener('click', () => { at.innerHTML = ''; read(offset); });
      });
    };
    read(0);
  }
  u.main.querySelectorAll<HTMLButtonElement>('.sto-chip').forEach((b) => {
    b.addEventListener('click', () => {
      const rel = b.dataset.rel; if (!isRelevance(rel)) return;
      shown[rel] = !shown[rel]; b.setAttribute('aria-pressed', String(shown[rel]));
      const t = ++turn, got = rec.view();
      reading = false;
      /* a small record is laid out again at once; a large one is asked for, and the list is as tall as it was meanwhile */
      if (!('then' in got)) { view = got; draw(); return; }
      foot.innerHTML = '';
      u.whileLoading(box, 'Finding the places to visit…', got, { shape: 'cards', count: 4, height: box.offsetHeight }).then((next) => {
        if (t !== turn || !alive()) return;
        view = next; draw(); seek();
      }, (e: StoreError) => { if (t === turn && alive() && e.code !== 'signin') box.innerHTML = '<p class="field-err" role="alert">The places to visit could not be read: ' + esc(e.message) + '</p>'; });
    });
  });
  box.addEventListener('click', (e) => { const f = u.hit(e, '[data-fig]'); if (f) v.lightbox(figs, Number(f.dataset.fig)); });
  /* (`toggle` does not bubble: caught on the way down) */
  box.addEventListener('toggle', (e) => { if (e.target instanceof HTMLDetailsElement) openGraves(e.target); }, true);
  box.addEventListener('sto-find', (e) => { if (!sought && e instanceof CustomEvent && typeof e.detail === 'string') { sought = e.detail; seek(); } });
  draw(); u.title('Places to visit');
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
