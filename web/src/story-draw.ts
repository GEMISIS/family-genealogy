/* How the document of a story, or of a life story, is drawn on a page: its pictures, its cards of people, places to visit
   and journeys, its links and its numbers. The Stories section (stories.ts), a person's page (life-story.ts), and the
   cards in the editor (story-desk.ts) all draw with this; story-md.ts has the walk through the document. Both modes;
   nothing here writes.

   Whoever draws asks first for the people and pictures a text names (story-needs.ts). A link is taken off only when
   the server knows nobody by its id; a card or a place's picture that was not asked for is filled in when it arrives. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { drawRoutes, journeyCard, journeyPlans, journeysApi } from './journey.ts';
import type { JourneyBrief } from './journey.ts';
import { shareButton } from './share.ts';
import { marksHtml } from './story-cites.ts';
import type { Cites } from './story-cites.ts';
import { needPictures, pictureOf, pictureSaid } from './photos-api.ts';
import { later, personSlot } from './story-needs.ts';
import { held, looking } from './people-cache.ts';
import type { StoryHooks } from './story-md.ts';
import type { Media, VisitEntry } from './types.ts';

const esc = u.esc;
export function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
function out(url: string | undefined, text: string, cls?: string): string { const href = u.safeUrl(url); return href ? '<a' + (cls ? ' class="' + cls + '"' : '') + ' href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>' : ''; }
/** What someone is to the starting person, as start.ts words it ('' when no link is on record). */
export function relOf(id: string, short?: boolean): string { return typeof A.rel === 'function' ? A.rel(id, short ? { short: true } : undefined) : ''; }
export function storyHref(slug: string): string { return '#s-' + esc(slug); }

/** What one document is drawn from, and what drawing it gathers. */
export interface Drawing {
  /** its sources: the numbers in the text and the list of them (story-cites.ts) */
  cites: Cites;
  /** the places to visit that belong to it (for a story, stories-api.ts has the rule) */
  places: { entry: VisitEntry; note?: string }[];
  /** the journeys its cards name, by id (those that are in the record) */
  journeys: Record<string, JourneyBrief>;
  /** pictures that are not in the gallery read with the app: new ones that wait with a draft */
  waiting?: Record<string, Media>;
  /** every picture drawn, in order: what the lightbox pages through */
  figs: Media[];
  /** how many of its maps were given a globe */
  globes: number;
}

/* ---------- words for the kinds of place and how closely they touch the family ---------- */
const KIND: Record<string, string> = { 'museum object': 'Museum object', manuscript: 'Manuscript', monument: 'Monument', flag: 'Flag', battlefield: 'Battlefield', cemetery: 'Cemetery or grave', building: 'Building', marker: 'Marker' };
export type Relevance = 'names' | 'unit' | 'context';
export const REL: [Relevance, string, string][] = [['names', 'Names an ancestor', 'An ancestor is named here'], ['unit', 'Their community', 'Their unit or community'], ['context', 'Context', 'Sets the scene only']];
const REL_LABEL: Record<string, string> = {};
REL.forEach((r) => { REL_LABEL[r[0]] = r[1]; });
function kindLabel(k: string): string { return KIND[k] || cap(k); }
export function whereOf(e: VisitEntry): string { return [e.town, e.region && e.region !== e.country ? e.region : '', e.country && e.country !== 'United States' ? e.country : ''].filter(Boolean).join(', '); }

/* ---------- pictures ---------- */
/** `words`: the caption as HTML; `alt`: the same without looks. */
export function figureOf(ctx: Pick<Drawing, 'figs'>, m: Media, words: string, alt: string, cls?: string): string {
  const i = ctx.figs.push(m) - 1;
  return '<figure class="sto-fig' + (cls ? ' ' + cls : '') + '"><button type="button" class="sto-fig-btn" data-fig="' + i + '" aria-label="Enlarge' + (alt ? ': ' + esc(alt) : ' the picture') + '">' +
    '<img src="' + esc(u.full(m)) + '" alt="' + esc(alt) + '"' + (m.w && m.h ? ' width="' + esc(m.w) + '" height="' + esc(m.h) + '" style="--nw:' + Number(m.w) + 'px;--ar:' + (Number(m.w) / Number(m.h)).toFixed(4) + '"' : '') + ' loading="lazy"></button>' +
    (words || m.credit ? '<figcaption>' + words + (m.credit ? ' <span class="sto-credit">' + esc(m.credit) + '</span>' : '') + '</figcaption>' : '') + '</figure>';
}
/** A very wide picture keeps the whole measure to itself; two others in a row share it. */
export function pairs(m: Media): boolean { return !(m.w && m.h && m.w / m.h > 1.7); }

/** The picture of the gallery, or one that waits with this draft. */
export function mediaOf(ctx: Pick<Drawing, 'waiting'>, id: string): Media | undefined { return pictureOf(id) || (ctx.waiting || {})[id]; }

/* ---------- person cards ---------- */
export function personCard(id: string, note?: string): string {
  return personSlot(id, (p) => {
    if (!p) return '';
    const when = u.when(p), rel = relOf(id);
    return '<a class="sto-person ' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + u.avatar(p) + '<span class="sto-person-t"><b>' + esc(p.name) + '</b>' +
      (when ? '<span class="sto-person-y">' + esc(when) + '</span>' : '') + (rel ? '<span class="sto-person-r">' + esc(cap(rel)) + '</span>' : '') +
      (note ? '<span class="sto-person-n">' + esc(note) + '</span>' : '') + '</span></a>';
  });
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
/** Someone a place or a burial ground names, by the name the record of places has for them. */
export const concerned = (q: { id: string; name: string }): string => (A.absent(q.id) ? esc(q.name) : '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>');
/* The picture of a place ('' when the record has none). For a caller that did not ask for it first, its frame stands
   at once, with its place among the pictures, and the picture comes into it. */
function placePicture(figs: Media[], e: VisitEntry, id: string): string {
  const button = (i: number, m: Media): string => '<button type="button" class="sto-place-img" data-fig="' + i + '" aria-label="Enlarge: ' + esc(m.caption || e.title) + '"><img src="' + esc(u.img(m)) + '" alt="' + esc(m.caption || '') + '" loading="lazy"></button>';
  const m = pictureOf(id);
  if (m || pictureSaid(id)) return m ? button(figs.push(m) - 1, m) : '';
  const i = figs.push({ id, file: '' }) - 1;
  return later(needPictures([id]), () => { const got = pictureOf(id); if (!got) return ''; figs[i] = got; return button(i, got); }, (mark) => '<span class="sto-place-img" ' + mark + '></span>');
}
export function placeCard(ctx: { figs: Media[] }, e: VisitEntry, o: PlaceCardOptions = {}): string {
  const rows: [string, string][] = [], h = o.h || 'h3', pic = e.media ? placePicture(ctx.figs, e, e.media) : '';
  if (e.visit_note) rows.push(['Visiting', esc(e.visit_note)]);
  if (e.catalogue) rows.push(['Reference', esc(e.catalogue)]);
  const who = (e.people || []).map(concerned).join(', ');
  const link = out(e.url, 'Open its page <span aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span>', 'btn quiet small');
  const share = o.share ? shareButton('place', e.id, e.title, 'small') : '';
  return '<article class="sto-place rel-' + esc(e.relevance) + (pic ? ' has-img' : '') + '">' + pic +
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

/* ---------- the document ---------- */
function phone(): boolean { return !!window.matchMedia && window.matchMedia('(max-width: 600px)').matches; }
/* a globe while the article has globes to give (a phone gets one) */
export function globeLeft(ctx: Drawing): boolean { const yes = ctx.globes < (phone() ? 1 : 4); if (yes) ctx.globes++; return yes; }
/* The card of a journey, with its travellers. For a caller that did not ask for them first it comes once they are
   here, with its map: the card names only those who are held. */
function storyJourney(j: JourneyBrief, note: string, noMap: boolean): string {
  const card = (): string => journeyCard(j, { note, noMap });
  if (held.ready(j.people, looking.as)) return card();
  return later(A.need(j.people), () => { setTimeout(() => { drawJourneys(document, { journeys: { [j.id]: j } }, () => true); }); return card(); });
}
/** How a document is drawn on a page (story-md.ts has the walk through it). */
export function drawHooks(ctx: Drawing): StoryHooks {
  return {
    person: (id) => (A.absent(id) ? '' : '#p-' + id),
    sources: (marks) => marksHtml(ctx.cites, marks),
    picture: (ref, caption, words) => {
      const m = mediaOf(ctx, ref.replace(/^picture:/, ''));
      return m ? figureOf(ctx, m, caption, words || m.caption || '', pairs(m) ? 'pairs' : '') : '';
    },
    card: (kind, id, note) => {
      if (kind === 'person') return personCard(id, note);
      if (kind === 'place') { const sp = ctx.places.find((x) => x.entry.id === id); return sp ? placeCard(ctx, sp.entry, { note }) : ''; }
      const j = ctx.journeys[id];
      return j ? storyJourney(j, note, !globeLeft(ctx)) : '';
    },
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
/** The journeys a text names, by id: only those are read, unless they came with it (`came`). */
export function journeysNamed(ids: readonly string[], came?: Record<string, unknown>): Promise<Record<string, JourneyBrief>> {
  if (!ids.length) return Promise.resolve({});
  return journeysApi.named(ids, came).then((l) => Object.fromEntries(l.map((j) => [j.id, j])), () => ({}));
}
/** The routes on the cards of journeys, once they are on the page. */
export function drawJourneys(root: ParentNode, ctx: Pick<Drawing, 'journeys'>, alive: () => boolean): void { drawRoutes(root, journeyPlans(Object.values(ctx.journeys)), alive); }
