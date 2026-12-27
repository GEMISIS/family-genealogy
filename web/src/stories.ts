/* The Stories section: stories and places to see, together.

     #stories          every story, as large cards
     #s-<slug>         one story, as a designed article (the address chapters have always had; #story-<slug>
                       is accepted too and lands on it)
     #stories-places   every place to visit, near home first (the old "Places to see" page; #visit lands here)

   One page draws every story: from its document (story-md.ts), or, for a draft sent before stories were documents
   and in the read-only build, from the older list of blocks (stories-api.ts). It never throws on a text it does not
   understand and never prints one raw: what it does not know is left out.

   Both modes: the read-only build draws the same pages from data/stories.json, data/visit.json and the
   people index. Nothing here writes: story-edit.ts does. */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import './start.ts';
import type { Topology } from 'topojson-specification';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { townOf } from './places.ts';
import { shareButton } from './share.ts';
import { BLOCK_MARK, draftOf, marksOfDoc, placesOfStory, proposedOf, readMinutes, refsOf, storiesApi, storyPeople, toDoc } from './stories-api.ts';
import { withoutTwins } from './story-sources.ts';
import { arrived, citesFrom, marksHtml, sourcesHtml } from './story-cites.ts';
import type { Cites } from './story-cites.ts';
import { isWithdrawn } from './propose.ts';
import { renderStory } from './story-md.ts';
import type { SourceMark, StoryHooks } from './story-md.ts';
import type { StoryBlock, StoryDoc, StoryMapPlace, StoryPlace, StoryTimelineItem } from './stories-api.ts';
import type { Globe, GlobeFeature, GlobeTarget, GlobeTopology, LonLat } from './globe.ts';
import type { Grave, LightPerson, Media, Source, StoreError, Story, VisitData, VisitEntry } from './types.ts';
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
        chapter or draft, or what a suggestion proposes (`{story, pictures}`). Never throws; what it cannot
        read is left out. Safe for text nobody has checked yet: everything is escaped. */
    storyPreview(story: unknown, box: HTMLElement): void;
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
function plain(text: string | undefined): string { return String(text || '').replace(BLOCK_MARK, '').replace(LINK, '$2').replace(/<\/?(?:b|i|em)>/gi, ''); }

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
  /** its sources: the numbers in the text and the list at the end (story-cites.ts) */
  cites: Cites;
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

/* the words of a block as HTML, with the marks in them (`[^12]`) and those of the whole block after them */
function cited(ctx: Ctx, html: string, src?: readonly number[]): string {
  const mark = BLOCK_MARK.source, group = new RegExp('\\s*(' + mark + '(?:\\s*' + mark + ')*)', 'g');
  return (html + (src || []).map((n) => '[^' + n + ']').join('')).replace(group, (_m, marks: string) => marksHtml(ctx.cites, Array.from(marks.matchAll(BLOCK_MARK), (x): SourceMark => Number(x[1]))));
}

/* ---------- figures ---------- */
function figure(ctx: Ctx, m: Media, caption?: string, cls?: string, src?: number[]): string { return figureOf(ctx, m, caption || src ? cited(ctx, inline(caption || m.caption || ''), src) : esc(m.caption || ''), plain(caption || m.caption), cls); }
/* `words`: the caption as HTML; `alt`: the same without looks */
function figureOf(ctx: Ctx, m: Media, words: string, alt: string, cls?: string): string {
  const i = ctx.figs.push(m) - 1;
  return '<figure class="sto-fig' + (cls ? ' ' + cls : '') + '"><button type="button" class="sto-fig-btn" data-fig="' + i + '" aria-label="Enlarge' + (alt ? ': ' + esc(alt) : ' the picture') + '">' +
    '<img src="' + esc(u.full(m)) + '" alt="' + esc(alt) + '"' + (m.w && m.h ? ' width="' + esc(m.w) + '" height="' + esc(m.h) + '" style="--nw:' + Number(m.w) + 'px;--ar:' + (Number(m.w) / Number(m.h)).toFixed(4) + '"' : '') + ' loading="lazy"></button>' +
    (words || m.credit ? '<figcaption>' + words + (m.credit ? ' <span class="sto-credit">' + esc(m.credit) + '</span>' : '') + '</figcaption>' : '') + '</figure>';
}
/* a very wide picture keeps the whole measure to itself; two others in a row share it */
function pairs(m: Media): boolean { return !(m.w && m.h && m.w / m.h > 1.7); }

/** The picture of the gallery, or one that waits with this draft. */
function mediaOf(doc: StoryDoc, id: string): Media | undefined { return st.M[id] || (doc.waiting || {})[id]; }

/* ---------- person cards ---------- */
export function personCard(id: string, note?: string): string {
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
  /** with a Share button: on the Places tab, where the card is the place's own page */
  share?: boolean;
}
export function placeCard(ctx: { figs: Media[] }, e: VisitEntry, o: PlaceCardOptions = {}): string {
  const m = e.media ? st.M[e.media] : undefined, rows: [string, string][] = [], h = o.h || 'h3';
  if (e.visit_note) rows.push(['Visiting', esc(e.visit_note)]);
  if (e.catalogue) rows.push(['Reference', esc(e.catalogue)]);
  const who = (e.people || []).map((q) => (P(q.id) ? '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>' : esc(q.name))).join(', ');
  const link = out(e.url, 'Open its page <span aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span>', 'btn quiet small');
  const share = o.share ? shareButton('place', e.id, e.title, 'small') : '';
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
    (link || share ? '<p class="sto-place-link">' + link + share + '</p>' : '') + '</div></article>';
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
    b.items.map((it) => '<li><span class="when">' + esc(it.date) + '</span><span class="what">' + cited(ctx, inline(it.text), it.src) + who(it) + '</span></li>').join('') + '</ol></section>';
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
/* the opening paragraph gets its large first letter when it is long enough to carry one */
function firstClass(words: string): string { return words.length > 220 && /^[A-Za-zÀ-ÿ]/.test(words) ? 'first' : ''; }
/* a globe while the article has globes to give (a phone gets one) */
function globeLeft(ctx: Ctx): boolean { const yes = ctx.globes < (phone() ? 1 : 4); if (yes) ctx.globes++; return yes; }
/* how the story's document is drawn here (story-md.ts has the walk through it) */
function hooks(ctx: Ctx): StoryHooks {
  return {
    person: (id) => (P(id) ? '#p-' + id : ''),
    sources: (marks) => marksHtml(ctx.cites, marks),
    picture: (ref, caption, words) => {
      const m = mediaOf(ctx.doc, ref.replace(/^picture:/, ''));
      return m ? figureOf(ctx, m, caption, words || m.caption || '', pairs(m) ? 'pairs' : '') : '';
    },
    card: (kind, id, note) => {
      if (kind === 'person') return personCard(id, note);
      if (kind === 'place') { const sp = ctx.places.find((x) => x.entry.id === id); return sp ? placeCard(ctx, sp.entry, { note }) : ''; }
      const j = ctx.journeys[id];
      return j ? journeyCard(j, { note, noMap: !globeLeft(ctx) }) : '';
    },
    first: firstClass,
    row: (kind, html) => {
      if (kind === 'person') return '<div class="sto-people">' + html.join('') + '</div>';
      /* two pictures that fit side by side share the measure (and stack on a phone) */
      let out = '';
      for (let i = 0; i < html.length; i++) {
        const two = i + 1 < html.length && [html[i], html[i + 1]].every((x) => x.startsWith('<figure class="sto-fig pairs"'));
        out += two ? '<div class="sto-pair">' + html[i] + html[++i] + '</div>' : html[i];
      }
      return out;
    },
  };
}
function bodyHtml(ctx: Ctx): string {
  if (ctx.doc.text) return renderStory(ctx.doc.text, hooks(ctx));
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
        const m = st.M[b.media], nx = body[i + 1], m2 = nx && nx.type === 'figure' ? st.M[nx.media] : undefined;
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
  const d = ctx.doc, m = d.hero ? mediaOf(d, d.hero) : undefined, mins = d.minutes || readMinutes(d), written = !!(d.text || d.body).length;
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
    (ctx.preview ? '' : '<p class="sto-back"><a href="#stories"><span aria-hidden="true">←</span> All stories</a><span class="sto-acts">' + (st.api && st.user && d.version ? '<a class="btn quiet small sto-edit" href="#stories-edit-' + esc(d.slug) + '">' + (st.user.isAdmin ? 'Edit this story' : 'Suggest a change to this story') + '</a>' : '') + shareButton('story', d.slug, d.title || 'this story', 'small') + '</span></p>') +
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
  return citesFrom(marks, { general: [...general, ...fresh.map((d) => d.ref)], known, fresh, preview, slug: doc.slug });
}
function gather(doc: StoryDoc, preview: boolean): Promise<Ctx> {
  const refs = refsOf(doc);
  /* the journeys are read only for a story that names one */
  const journeys = refs.journeys.length ? journeysApi.list().then((l) => l, (): JourneyBrief[] => []) : Promise.resolve<JourneyBrief[]>([]);
  return Promise.all([storiesApi.visit(), doc.sources ? Promise.resolve(doc.sources) : storiesApi.sources(refs.sources.concat(doc.general || [])), journeys]).then((r): Ctx => {
    const J: Record<string, JourneyBrief> = {};
    r[2].forEach((j) => { if (refs.journeys.indexOf(j.id) >= 0) J[j.id] = j; });
    return { doc, visit: r[0], cites: citesOfDoc(doc, r[1], preview), places: placesOfStory(doc, r[0]), figs: [], maps: [], globes: 0, preview, journeys: J };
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
const atOnce = (doc: StoryDoc): Ctx => ({ doc, visit: null, cites: citesOfDoc(doc, doc.sources || {}, true), places: [], figs: [], maps: [], globes: 0, preview: true, journeys: {} });
/** The same as HTML, from what is in memory (story-review.ts `storyDraftPreview`). */
export function previewOf(story: unknown): string {
  try { return articleHtml(atOnce(toDoc(story))); }
  catch { return '<p class="note">This draft could not be drawn as a story.</p>'; }
}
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
  draw(atOnce(doc));
  gather(doc, true).then((ctx) => { if (ctx.places.length || Object.keys(ctx.cites.known).length || Object.keys(ctx.journeys).length) draw(ctx); }, () => { });
};
v.storyDrafts = (root, list) => {
  const me = st.user ? st.user.sub : '';
  root.querySelectorAll<HTMLElement>('[data-story-draft]').forEach((box) => {
    const s = list.find((x) => x.id === box.dataset.storyDraft), draft = draftOf(s);
    if (!s || !draft) return;
    v.storyPreview(proposedOf(s), box);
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
    const mins = new Map(docs.filter((d) => d.body.length).map((d): [string, number] => [d.slug, readMinutes(d)]));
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
  const card = (e: VisitEntry): string => placeCard({ figs }, e, { stories: inStories.get(e.id), share: true });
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
