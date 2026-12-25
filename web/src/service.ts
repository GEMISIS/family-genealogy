/* Military service and the places to visit (museums, monuments and graves): the two blocks they add to a
   profile, and the pieces of a service record that "Places and times" (times.ts) draws war by war. The
   pages themselves are times.ts (the wars) and stories.ts (the places to visit). */
import './ui.ts';
import { st, u, v } from './core.ts';
import { yearIn } from './year.ts';
import type { LightPerson, ServiceEntry, ServiceView, Source, VisitEntry, War } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** the block on a profile; cites(list) turns source numbers into links to the profile's own source list */
    serviceBlock(list: ServiceEntry[], cites: (list?: number[]) => string): string;
    /** the block on a profile: the places that relate to this person */
    visitBlock(list: VisitEntry[]): string;
  }
}

const esc = u.esc;
function P(id: string): LightPerson | undefined { return st.P[id]; }
function cap(s: string | undefined): string { const t = String(s || ''); return t.charAt(0).toUpperCase() + t.slice(1); }
function out(url: string | undefined, text: string, cls?: string): string { const href = u.safeUrl(url); return href ? '<a' + (cls ? ' class="' + cls + '"' : '') + ' href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>' : ''; }

/* ================= service ================= */
/* a date as the roster gives it, without the researcher's bracketed notes: "8 Aug 1862 (Bates)" → "8 Aug 1862" */
function shortDate(s: string | undefined): string { const t = String(s || '').replace(/\s*\([^)]*\)/g, '').replace(/\s*;.*$/, '').trim(); return /^(unknown|\?)$/i.test(t) ? '' : t; }
function served(e: ServiceEntry): string { const a = shortDate(e.from), b = shortDate(e.to); return a && b ? (a === b ? a : a + ' – ' + b) : a ? 'From ' + a : b ? 'To ' + b : ''; }
function servedFull(e: ServiceEntry): string { return [e.from, e.to].filter((x) => x && !/^\?$/.test(x)).join(' – '); }
/* an unproven identification, or a man who is himself only a lead to the family: shown only with leads switched on */
export function isLead(e: ServiceEntry): boolean { return e.grade === 'lead' || !!e.unproven; }
export function warYears(w: War): string { return w.from ? w.from + (w.to ? (w.to === w.from ? '' : '–' + w.to) : ' to the present') : ''; }
function ul(list: string[]): string { return '<ul class="svc-ul">' + list.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>'; }
/* the rows of one entry's record; head: also give unit, rank and dates (a profile has no row above them) */
function serviceFacts(e: ServiceEntry, head: boolean, sources: string): string {
  const rows: [string, string][] = [], engagements = e.engagements || [], files = e.files || [];
  if (head && e.unit) rows.push(['Unit', esc(e.unit)]);
  if (head && e.rank) rows.push(['Rank', esc(e.rank)]);
  if (servedFull(e) && (head || servedFull(e) !== served(e))) rows.push(['Served', esc(servedFull(e))]);
  if (e.side) rows.push(['Side', esc(e.side)]);
  if (e.branch && !/^not (stated|yet found)$/i.test(e.branch)) rows.push(['Branch', esc(e.branch)]);
  if (engagements.length) rows.push(['Engagements', ul(engagements)]);
  if (e.fate) rows.push(['Fate', esc(e.fate)]);
  if (e.ties) rows.push([e.grade === 'confirmed' ? 'Identified by' : 'What ties him to it', esc(e.ties)]);
  if (files.length) rows.push(['Record files still unread', ul(files)]);
  if (sources) rows.push(['Sources', sources]);
  return rows.length ? '<dl class="facts small svc-facts">' + rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl>' : '';
}
function gradePill(e: ServiceEntry): string { return u.pill({ status: e.grade }); }

/* the block on a profile; cites(list) turns source numbers into links to the profile's own source list */
v.serviceBlock = (list, cites) => {
  return '<section><h2 class="h3">Service</h2><div class="svc-cards">' + list.map((e) => {
    const c = cites(e.src);
    return '<div class="svc-card' + (isLead(e) ? ' lead' : '') + '"><p class="svc-card-h">' + (e.person ? '' : '<span class="svc-kin">' + esc(e.name) + (e.years ? ' (' + esc(e.years) + ')' : '') + (e.rel ? ', ' + esc(e.rel) : '') + '</span>') +
      '<b>' + esc(e.label || 'Service') + '</b>' + gradePill(e) + '</p>' + (e.detail ? '<p class="note">' + esc(e.detail) + '</p>' : '') +
      serviceFacts(e, true, c ? '<span class="svc-cites">' + c + '</span>' : '') + '</div>';
  }).join('') + '</div><p class="note"><a href="#service">Everyone in the family who served, war by war</a></p></section>';
};

/* ---------- what "Places and times" (times.ts) draws of the service records ---------- */
/* the first year written in a date ("Aug 1862", "c. 1435"), 100 to 2029: year.ts */
export { yearIn };
/** The years a service record covers, read from its dates as written, else the years of its war
    (the API's `serviceYears`, services/api/src/db/notebooks.ts). Either may be null when nothing says. */
export function serviceYears(e: Pick<ServiceEntry, 'from' | 'to'>, war: Pick<War, 'from' | 'to'> | undefined): { from: number | null; to: number | null } {
  let from = yearIn(e.from), to = yearIn(e.to);
  if (from !== null && to === null) {
    /* "1917–18": the end is in the same text */
    const m = /(\d{4})\s*[–-]\s*(\d{2,4})(?!\d)/.exec(e.from || '');
    if (m) { const end = m[2].length === 2 ? Math.floor(Number(m[1]) / 100) * 100 + Number(m[2]) : Number(m[2]); if (end >= Number(m[1]) && end - Number(m[1]) < 60) to = end; }
  }
  if (from === null && to === null) return { from: war ? war.from : null, to: war ? (war.to ?? war.from) : null };
  if (from === null) from = to;
  if (to === null) to = from;
  if (from !== null && to !== null && to < from) to = from;
  return { from, to };
}
/** A war's entries under the sides the family stood on (one unnamed group when it stood on one). */
export function bySide(w: War, list: ServiceEntry[]): [label: string, entries: ServiceEntry[]][] {
  if (!w.sides) return [['', list]];
  const none: [string, ServiceEntry[]][] = [['Side not recorded', list.filter((e) => !e.sg)]];
  return w.sides.map((s): [string, ServiceEntry[]] => [s.label, list.filter((e) => e.sg === s.id)]).concat(none).filter((g) => g[1].length);
}
/** One service record as a row: who, rank and unit, when, the grade, and (closed) the engagements, fate,
    record files and sources. `sources`: the source records by number; `rel`: what a person with a profile is
    to the starting person (the page asks start.ts). */
export function serviceRow(e: ServiceEntry, sources: Record<number, Source>, rel: (id: string) => string): string {
  const p = e.person ? P(e.person) : undefined, who: { side?: string } = p || (e.via ? P(e.via) : undefined) || {}, lead = isLead(e);
  const sub = [e.unproven ? 'Unproven lead' : '', p ? u.when(p) || e.years : e.years, p && e.person ? rel(e.person) : cap(e.rel)].filter(Boolean).join(' · ');
  const srcs = (e.src || []).map((n) => sources[n]).filter(Boolean);
  const facts = serviceFacts(e, false, srcs.length ? '<ol class="srclist">' + srcs.map((s) => v.srcItem(s, '', true)).join('') + '</ol>' : '');
  return '<article class="svc ' + u.sideClass(who) + (lead ? ' lead' : '') + '"><div class="svc-head">' + (p ? u.avatar(p) : '<span class="avatar ' + u.sideClass(who) + '" aria-hidden="true">' + esc(u.initials({ name: e.name })) + '</span>') +
    '<div class="nm">' + (p ? '<a href="#p-' + esc(e.person) + '"><b>' + esc(e.name) + '</b></a>' : '<b>' + esc(e.name) + '</b>') + '<span>' + esc(sub) + (!p && e.via ? (sub ? ' · ' : '') + 'on the profile of <a href="#p-' + esc(e.via) + '">' + esc(e.viaName || e.via) + '</a>' : '') + '</span></div>' +
    '<div class="svc-what">' + (e.rank ? '<b>' + esc(e.rank) + '</b>' : '') + (e.unit ? '<span>' + esc(e.unit) + '</span>' : '') + (!e.rank && !e.unit ? '<span class="none">Unit and rank not yet found</span>' : '') + (e.detail ? '<span class="svc-detail">' + esc(e.detail) + '</span>' : '') + '</div>' +
    '<div class="svc-dates">' + esc(served(e) || 'Dates not yet found') + '</div>' + gradePill(e) + '</div>' +
    (facts ? '<details class="svc-more"><summary>Engagements, fate, records and sources<span class="sr"> for ' + esc(e.name) + '</span></summary>' + facts + '</details>' : '') + '</article>';
}
/** "Records still to pull" and "Possible likenesses, not yet proved", as the In uniform page ended ('' when there are none). */
export function serviceExtras(d: ServiceView): string {
  const open = d.open || [], likeness = d.likeness || [];
  return (open.length ? '<details class="svc-open"><summary>Records still to pull (' + open.length + ')</summary><ul>' + open.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></details>' : '') +
    (likeness.length ? '<section class="likeness"><div class="section-h"><h2>Possible likenesses, not yet proved</h2></div><p class="note">Leads to follow, not portraits: none of these is shown as a picture of the person until the identification is proved.</p><ul class="like-list">' +
      likeness.map((l) => '<li><a class="like-who" href="#p-' + esc(l.id) + '">' + esc(l.name) + '</a><span class="chip-y">' + esc([u.whenOf(l.id, l.years), u.relOf(l)].filter(Boolean).join(' · ')) + '</span><p>' + esc(l.description || '') + '</p>' + (l.why ? '<p class="like-why"><b>Why it is unproved.</b> ' + esc(l.why) + '</p>' : '') + (out(l.url, 'See the lead', 'like-link') ? '<p>' + out(l.url, 'See the lead', 'like-link') + '</p>' : '') + '</li>').join('') + '</ul></section>' : '');
}
/** Remembers the viewer's choice to see unproven leads (st.showLeads). */
export function keepLeads(on: boolean): void { st.showLeads = on; /* st.showLeads keeps it, under the member's own key (ui.ts) */ }

/* ================= places to see ================= */
/* a kind of place: [one, many] */
const KIND: Record<string, [string, string]> = { 'museum object': ['Museum object', 'Museum objects'], manuscript: ['Manuscript', 'Manuscripts'], monument: ['Monument', 'Monuments'], flag: ['Flag', 'Flags'], battlefield: ['Battlefield', 'Battlefields'], cemetery: ['Cemetery or grave', 'Cemeteries and graves'], building: ['Building', 'Buildings'], marker: ['Marker', 'Markers'] };
function kindLabel(k: string): string { return (KIND[k] || [cap(k)])[0]; }
function whereOf(e: VisitEntry): string { return [e.town, e.region && e.region !== e.country ? e.region : '', e.country && e.country !== 'United States' ? e.country : ''].filter(Boolean).join(', '); }
/* the block on a profile: the places that relate to this person */
v.visitBlock = (list) => {
  return '<section><h2 class="h3">See it in person</h2><ul class="see-list">' + list.map((e) => {
    return '<li class="rel-' + esc(e.relevance) + '"><b>' + esc(e.title) + '</b><span class="see-where">' + esc([kindLabel(e.kind), e.institution, whereOf(e)].filter(Boolean).join(' · ')) + '</span>' + (e.what ? '<span>' + esc(e.what) + '</span>' : '') +
      (e.visit_note ? '<span class="see-note">' + esc(e.visit_note) + '</span>' : '') + (out(e.url, 'Open its page <span aria-hidden="true">↗</span>') ? '<span>' + out(e.url, 'Open its page <span aria-hidden="true">↗</span>') + '</span>' : '') + '</li>';
  }).join('') + '</ul><p class="note"><a href="#stories-places">All the places to visit</a></p></section>';
};
