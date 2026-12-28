/* On a profile, online only: "A life over time" (everything dated on record for one person in year order:
   their own dates, homes, work, military service with its battles, milestones, journeys and pictures; the
   undated ones apart; and a path through the places that have coordinates, on the globe of the Places page,
   which follows each journey through its stops), the sources cited for each family link beside the parent,
   child or partner it joins, and the files of a source (its scans in page order and its saved copies), asked
   for when they are opened.
   The data comes through life-api.ts. The static site has none of this: views.ts draws these blocks only
   in api mode, and nothing here asks the server before one of them is on the page. */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import type { Topology } from 'topojson-specification';
import { A, FH, st, u, v } from './core.ts';
import { store } from './store.ts';
import { nav } from './nav.ts';
import { placeSaid, townOf } from './places.ts';
import { lifeApi, pictureOf } from './life-api.ts';
import type { FamilyLink, Life, LifeEntry, LifeJourney, LifeMilestone, LifeOccupation, LifePlace, LifeService, LifeType, PartnerLink, PersonLinks, SourceDetail, SourceFile, SourceFiles } from './life-api.ts';
import type { JourneyPlace } from './journeys-api.ts';
import type { Globe, GlobeTarget, GlobeTopology, LonLat } from './globe.ts';
import type { LightPerson, Media, Person, Source, StoreError } from './types.ts';
import { iconForEntry, lifeIcon, lineMark } from './life-icons.ts';
import { endedAfter, entryKey, lifeKey, marriedWhen } from './profile-core.ts';
import type { IconName } from './life-icons.ts';

type GlobeModule = typeof import('./globe.ts');

/** What the life view needs of the profile it sits on. */
export interface LifeOptions {
  person: Person;
  /** source numbers as the profile's small links to its own source list (numbers it does not list are left out) */
  cites(list?: number[]): string;
  /** the page being drawn (A.current) */
  seq: number;
  /** the record's own timeline as HTML ('' when there is none): what stands when the life cannot be read */
  fallback(): string;
}
/** What the family block needs of the profile to show the sources of each link. */
export interface LinkOptions {
  person: Person;
  /** the sources the profile lists, by number */
  sources: Record<number, Source>;
  cites(list?: number[]): string;
  seq: number;
}

declare module './core.ts' {
  interface Views {
    /** a profile's "A life over time": fills the section it is given (api mode) */
    life(box: HTMLElement, o: LifeOptions): void;
    /** a profile's family block: under each parent, child and partner, the sources cited for that link (api mode) */
    linkEvidence(box: HTMLElement, o: LinkOptions): void;
    /** asks for the links before the page is drawn, for `linkEvidence` to use; settles, never fails, once they are here.
        On a phone the family stands above the story, which would move down as their sources came in. `page`: the
        reading of the page's own people, under way (here and below). */
    linksAhead(id: string, page?: Promise<unknown>): Promise<void>;
    /** after a change made on the page (profile-edit.ts): reads the life and the links again, without a loading line,
        and answers with what draws them where they stand. What did not change is not touched. */
    lifeAgain(id: string, page?: Promise<unknown>): Promise<(life: HTMLElement | null, fam: HTMLElement | null, o: LifeOptions & LinkOptions) => void>;
    /** a closed disclosure that lists the files of these sources when it is opened; label says whose they are (api mode).
        `heads`: each source's files under its number and title. `rests`: also what else rests on each source (the
        family links, journeys, work and service it is cited for), from `GET /api/sources/{n}`. */
    filesBox(sources: number[], label: string, heads?: boolean, rests?: boolean): string;
  }
  interface App {
    /** the globe of the life view while it is shown (for tests and the console) */
    lifeGlobe?: Globe | null;
  }
}

const esc = u.esc;
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function firstName(name: string): string { return name.replace(/[“"(][^”")]*[”")]\s*/g, '').replace(/^(Dr\.|Rev\.|Capt\.|Judge|Gov\.)\s+/i, '').trim().split(/\s+/)[0] || name; }
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

/* ================= the files of a source ================= */
const TYPE_WORD: Record<string, string> = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/tiff': 'TIFF', 'application/pdf': 'PDF', 'text/html': 'Web page', 'text/plain': 'Plain text' };
const ROLE_WORD: Record<string, string> = { 'saved-page': 'Saved page', 'page-text': 'Text of the page', 'printed-pdf': 'PDF of the page', 'archive-capture': 'Archived capture' };
function size(n: number): string { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
function typeWord(f: SourceFile): string { const ext = /\.([a-z0-9]{2,5})$/i.exec(f.name); return TYPE_WORD[f.type] || (ext ? ext[1].toUpperCase() : ''); }
/* The titles of the sources of the profile being shown: those its own list has, those its life cites, and any
   other as it is asked for by its number (`GET /api/sources/{n}`). They head a source's files, and name a
   source the profile's own list does not have. */
let titles: Record<number, string> = {}, titlesOf = -1;
function profile(seq: number): void { if (titlesOf !== seq) { titles = {}; titlesOf = seq; } }
/** Writes the title of each source into the elements under `root` that wait for one (`data-src-title="<n>"`,
    holding "Source n" until then): at once when the profile knows it, else when the source has been read. One
    the record does not have keeps its number. */
export function nameSources(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-src-title]').forEach((at) => {
    const n = Number(at.dataset.srcTitle);
    if (titles[n]) { at.textContent = titles[n]; return; }
    lifeApi.source(n).then((d) => { if (d && d.source.title) { titles[n] = d.source.title; if (at.isConnected) at.textContent = d.source.title; } }, () => { /* the number stands */ });
  });
}

v.filesBox = (sources, label, heads, rests) =>
  '<details class="src-files" data-files="' + esc(sources.join(',')) + '"' + (heads ? ' data-heads="1"' : '') + (rests ? ' data-rests="1"' : '') + '><summary><span class="src-files-w">' + (rests ? 'Files and what it is cited for' : 'Files') + '</span><span class="sr"> ' + esc(label) + '</span></summary><div class="src-files-b"></div></details>';

/* the files of one source: its scans as "Page 1", "Page 2"… in page order, then the saved copies */
interface FilesOf extends SourceFiles {
  /** the record has no source of this number (any more) */
  missing?: boolean;
  /** the whole answer for the source, when what rests on it is shown too */
  detail?: SourceDetail;
}
/* What rests on a source beside the people who cite it: the family links, journeys, work and service it is
   cited for, by name, and how many other records. Only people who are in the record as the reader sees it are named. */
function restsCount(d: SourceDetail): number { return d.links.length + d.partnerships.length + d.journeys.length + d.occupations.length + d.service.length + d.names + d.alternates + d.associations + d.enslaved; }
/* the people it names, who are asked for before it is drawn */
function restsOn(d: SourceDetail): (string | null)[] {
  return [...d.links.flatMap((l) => [l.childId, l.parentId]), ...d.partnerships.flatMap((x) => [x.a, x.b]), ...d.occupations.map((x) => x.personId), ...d.service.map((x) => x.personId)];
}
function restsHtml(d: SourceDetail): string {
  const who = (id: string | null): string => { const p = id ? st.P[id] : undefined; return p ? '<a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a>' : 'someone not shown here'; };
  const row = (k: string, html: string): string => '<li><span class="src-rests-k">' + k + ':</span> ' + html + '</li>';
  const items = d.links.map((l) => row('Parent and child', who(l.childId) + ', child of ' + who(l.parentId)))
    .concat(d.partnerships.map((x) => row('Marriage or partnership', who(x.a) + ' and ' + who(x.b))))
    .concat(d.journeys.map((id) => row('Journey', '<a href="#journey-' + esc(encodeURIComponent(id)) + '">Open the journey</a>')))
    .concat(d.occupations.map((x) => row('Work', esc(x.title || 'Work') + ' · ' + who(x.personId))))
    .concat(d.service.map((x) => row('Military service', who(x.personId))));
  const more = [d.names ? plural(d.names, 'other name', 'other names') : '', d.alternates ? plural(d.alternates, 'record that disagrees', 'records that disagree') : '', d.associations ? plural(d.associations, 'tie between people', 'ties between people') : '', d.enslaved ? plural(d.enslaved, 'record of an enslaved person', 'records of enslaved people') : ''].filter(Boolean);
  if (more.length) items.push(row('Also', esc(more.join(' · ')) + ' (on the pages of the people it is cited for)'));
  return '<p class="src-files-h">Cited for</p>' + (items.length ? '<ul class="src-rests">' + items.join('') + '</ul>' : '<p class="note">No family link, journey, work or service is cited to this source' + (d.citedCount ? ': only the people named above.' : '.') + '</p>');
}
function filesHtml(f: FilesOf, head: boolean): string {
  const scans = f.files.filter((x) => x.role === 'scan'), copies = f.files.filter((x) => x.role !== 'scan'), title = titles[f.source];
  const row = (x: SourceFile, name: string): string => '<li><a href="' + esc(lifeApi.fileHref(f.source, x.id)) + '" target="_blank" rel="noopener" data-copy>' + esc(name) + '<span class="sr"> of source ' + esc(f.source) + '</span></a><span class="up-s">' + esc([typeWord(x), x.bytes ? size(x.bytes) : ''].filter(Boolean).join(' · ')) + '</span></li>';
  if (f.missing) return '<p class="src-files-h">Source ' + esc(f.source) + '</p><p class="note">This source is no longer in the record.</p>';
  return (head ? '<p class="src-files-h">Source ' + esc(f.source) + (title ? ': ' + esc(title) : '') + '</p>' : '') +
    (f.files.length ? '<ul class="up-list plain">' + scans.map((x, i) => row(x, 'Page ' + (x.page != null && x.page > 0 ? x.page : i + 1))).join('') + copies.map((x) => row(x, ROLE_WORD[x.role] || x.name || 'File')).join('') + '</ul>'
      : '<p class="note">No scan or saved copy is kept for this source yet.</p>') +
    (f.detail ? restsHtml(f.detail) : '');
}
function loadFiles(d: HTMLDetailsElement): void {
  const body = d.querySelector<HTMLElement>('.src-files-b'), word = d.querySelector<HTMLElement>('.src-files-w');
  if (!body || !d.open || d.dataset.state === 'loading' || d.dataset.state === 'ok') return;
  const ns = (d.dataset.files || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  d.dataset.state = 'loading';
  /* a source whose title the profile does not have (one cited only for a family link) is asked for whole, by its
     number: the answer carries its title and its files together */
  const heads = ns.length > 1 || d.dataset.heads === '1', rests = d.dataset.rests === '1';
  const one = (n: number): Promise<FilesOf> => (rests || (heads && !titles[n])
    ? lifeApi.source(n).then((got): FilesOf => { if (!got) return { source: n, files: [], missing: true }; titles[n] = got.source.title; return rests ? { source: n, files: got.files, detail: got } : { source: n, files: got.files }; })
    : lifeApi.files(n));
  u.whileLoading(body, 'Looking for the files…', Promise.all(ns.map(one)).then((list) => A.need(list.flatMap((f) => (f.detail ? restsOn(f.detail) : []))).then(() => list)), { shape: 'note' }).then((list) => {
    if (!body.isConnected) return;
    const total = list.reduce((t, f) => t + f.files.length, 0), cited = list.reduce((t, f) => t + (f.detail ? restsCount(f.detail) : 0), 0);
    d.dataset.state = 'ok';
    body.innerHTML = list.map((f) => filesHtml(f, heads)).join('') + (total ? '<p class="note">Each file opens as a download, in a new tab.</p>' : '');
    if (word) word.textContent = (total ? plural(total, 'file', 'files') : 'No files yet') + (rests ? ' · ' + (cited ? 'cited for ' + plural(cited, 'link or record', 'links and records') : 'no family link cites it') : '');
  }, (e: StoreError) => {
    if (!body.isConnected) return;
    d.dataset.state = 'failed';
    body.innerHTML = '<p class="note" role="alert">' + esc(e.message) + ' <button type="button" class="btn quiet small" data-files-retry>Try again</button></p>';
  });
}
if (st.api) {
  /* toggle does not bubble: it is caught on its way down */
  u.main.addEventListener('toggle', (e) => { if (e.target instanceof HTMLDetailsElement && e.target.classList.contains('src-files')) loadFiles(e.target); }, true);
  u.main.addEventListener('click', (e) => {
    const again = u.hit(e, '[data-files-retry]'), d = again ? again.closest('details') : null;
    if (d) { d.dataset.state = ''; loadFiles(d); const s = d.querySelector('summary'); if (s) s.focus(); return; }
    /* a source number the profile does not list: its files are under the link it was cited for */
    const b = u.hit(e, '[data-files-open]'), ev = b ? b.closest('.fam-ev, .lf, .rec-item') : null, box = ev ? ev.querySelector<HTMLDetailsElement>('details.src-files') : null;
    if (box) { box.open = true; const s = box.querySelector('summary'); if (s) s.focus(); }
  });
}

/** Source numbers as a profile shows them: a source the profile lists is the numbered link to it in the profile's
    own list; one it does not list is a button that opens that source's files (`files`, to put inside the same
    `.lf`, `.rec-item` or `.fam-ev`). `about` says whose sources they are, for a screen reader. */
export function sourceLinks(ns: number[], about: string, cites: (list?: number[]) => string): { links: string; files: string } {
  const seen = ns.filter((n, i) => ns.indexOf(n) === i), unlisted = seen.filter((n) => !cites([n]));
  return {
    links: seen.map((n) => cites([n]) || '<button type="button" class="cite" data-files-open aria-label="Source ' + esc(n) + (titles[n] ? ', ' + esc(titles[n]) : '') + ': show its files"' + (titles[n] ? ' title="' + esc(titles[n]) + '"' : '') + '>' + esc(n) + '</button>').join(''),
    files: unlisted.length ? v.filesBox(unlisted, 'of the ' + plural(unlisted.length, 'source', 'sources') + ' for ' + about, true) : '',
  };
}

/* ================= the children, and the reader's own line through them ================= */
/* The children of a person as the Family block finds them: those whose `parents` name the person (st.KIDS),
   and those who name the person only as a possible parent (`leadParents`): a lead, shown as one. */
interface ChildOf { id: string; lead: boolean }
function childrenOf(pid: string): ChildOf[] {
  const proven = (st.KIDS[pid] || []).filter((k) => !!st.P[k]);
  const leads = A.leadKids(pid).filter((k) => !!st.P[k] && proven.indexOf(k) < 0);
  return proven.map((id) => ({ id, lead: false })).concat(leads.map((id) => ({ id, lead: true })));
}
/* How the signed-in reader comes down through a child: they are the child (`you`), they descend from the child
   by proven links (`yours`), or only if a lead holds (`you-lead`, `lead`). A reader who is not a descendant,
   or has no person, has none. */
type LineWord = 'you' | 'you-lead' | 'yours' | 'lead';
const LINE_SAY: Record<LineWord, string> = { you: 'You', 'you-lead': 'You, if the lead holds', yours: 'Your line', lead: 'Your line, if the lead holds' };
function linesThrough(kids: ChildOf[]): Record<string, LineWord> {
  const me = st.user && st.user.personId, out: Record<string, LineWord> = {};
  /* the page looks from the reader's own person when they have one in the record (start.ts) */
  if (!me || !A.startIsMe()) return out;
  kids.forEach((k) => {
    if (k.id === me) { out[k.id] = k.lead ? 'you-lead' : 'you'; return; }
    const from = A.descentFrom(k.id);
    if (from) out[k.id] = from === 'proven' && !k.lead ? 'yours' : 'lead';
  });
  return out;
}
function lineHtml(w: LineWord): string {
  return '<span class="lf-line' + (w === 'lead' || w === 'you-lead' ? ' if-lead' : '') + '">' + lineMark() + esc(LINE_SAY[w]) + '</span>';
}
/* the year of a child's birth as written ("12 Feb 1915", "c. 1910"): none without a birth date */
function bornYear(q: LightPerson): number | null { const m = /\b(1[0-9]\d\d|20\d\d)\b/.exec((q.born && q.born.d) || ''); return m ? Number(m[1]) : null; }
function bornQualifier(d: string): string | undefined {
  return /^\s*(abt\.?|about|c\.|ca\.?|circa|est\.?)/i.test(d) ? 'about' : /^\s*bef/i.test(d) ? 'before' : /^\s*aft/i.test(d) ? 'after' : undefined;
}
/** A child's birth, for the person's life over time. `entry` is the record's own line when it has one. */
interface ChildBirth { child: LightPerson; lead: boolean; line?: LineWord; other: string }

/* ================= the sources of each family link ================= */
type Side = 'parent' | 'child' | 'partner';
const GRADE_WORD: Record<string, string> = { probable: 'Probable', lead: 'Lead only', alternative: 'An alternative reading', rejected: 'Rejected' };
const LINK_WORD: Record<Side, Record<string, string>> = { parent: { adoptive: 'Adoptive parent', foster: 'Foster parent' }, child: { adoptive: 'Adopted child', foster: 'Foster child' }, partner: {} };
function isPartner(l: FamilyLink | PartnerLink): l is PartnerLink { return 'partnershipId' in l; }
/* said: the list the chip stands in already says the link is not proven */
function evidenceHtml(l: FamilyLink | PartnerLink, side: Side, o: LinkOptions, said?: boolean): string {
  const words: string[] = [];
  let when = '';
  if (isPartner(l)) {
    /* a place of its own is one an administrator entered: then their date and place stand; otherwise the marriage
       as the record words it (date and place together), else the date alone */
    const written = marriedWhen(l.written, l.startDate, l.startPlace);
    if (l.kind && l.kind !== 'marriage') words.push(cap(l.kind));
    when = [written ? (l.kind && l.kind !== 'marriage' ? 'From ' : 'Married ') + written : '', l.endDate || l.endReason ? 'ended ' + [l.endDate, l.endReason ? '(' + l.endReason + ')' : ''].filter(Boolean).join(' ') : ''].filter(Boolean).join(' · ');
  } else {
    if (LINK_WORD[side][l.kind]) words.push(LINK_WORD[side][l.kind]);
    if (l.possible && !said && l.grade !== 'lead') words.push('Not proven');
  }
  if (GRADE_WORD[l.grade] && !(said && l.grade === 'lead')) words.push(GRADE_WORD[l.grade]);
  const ns = l.sources.filter((n, i) => l.sources.indexOf(n) === i);
  const cited = ns.map((n) => (o.sources[n] ? o.cites([n]) : '<button type="button" class="cite" data-files-open aria-label="Source ' + esc(n) + ': show its files">' + esc(n) + '</button>')).join('');
  return (words.length ? '<span class="fam-say">' + esc(words.join(' · ')) + '</span>' : '') + (when ? '<span class="fam-when">' + esc(when) + '</span>' : '') + (l.evidence ? '<span class="fam-why">' + esc(l.evidence) + '</span>' : '') +
    (ns.length ? '<span class="fam-src"><span class="fam-src-l">' + (ns.length === 1 ? 'Source' : 'Sources') + (l.basis === 'child' ? (side === 'child' ? ' of ' + esc(l.name) + '’s entry' : ' of this entry') : '') + '</span>' + cited + '</span>' + v.filesBox(ns, 'of the ' + plural(ns.length, 'source', 'sources') + ' for the link with ' + l.name, true)
      : '<span class="fam-none">No source yet<span class="sr"> for the link with ' + esc(l.name) + '</span></span>');
}
/* writes a part only when it says something else than before (what a reader opened in it stays open) */
const written = new WeakMap<HTMLElement, string>();
function fill(el: HTMLElement, html: string): void { if (written.get(el) === html) return; written.set(el, html); el.innerHTML = html; }
function drawLinks(box: HTMLElement, o: LinkOptions, links: PersonLinks): void {
  const by: Record<Side, (FamilyLink | PartnerLink)[]> = { parent: links.parents, child: links.children, partner: links.partners }, seen: Record<string, 1> = {};
  box.querySelectorAll<HTMLElement>('.fam-link').forEach((row) => {
    const side = row.dataset.link, ev = row.querySelector<HTMLElement>('.fam-ev');
    if (!ev || (side !== 'parent' && side !== 'child' && side !== 'partner')) return;
    const l = by[side].filter((x) => x.id === row.dataset.id)[0];
    seen[side + ' ' + row.dataset.id] = 1;
    if (l) fill(ev, evidenceHtml(l, side, o, !isPartner(l) && l.possible && side === 'parent'));
  });
  marriedRows(box, links.partners);
  /* links the record holds that the block does not list by itself: adoptive and foster ones, and children who are only possible */
  const rest = (which: 'parents' | 'children', side: 'parent' | 'child', label: (all: boolean) => string): void => {
    const slot = box.querySelector<HTMLElement>('[data-more="' + which + '"]'), list = links[which].filter((l) => !seen[side + ' ' + l.id] && st.P[l.id]);
    if (!slot) return;
    slot.hidden = !list.length;
    fill(slot, !list.length ? '' : '<p class="fam-label">' + label(list.every((l) => l.kind === 'adoptive' || l.kind === 'foster')) + '</p>' + list.map((l) => '<div class="fam-link" data-link="' + side + '" data-id="' + esc(l.id) + '">' + u.chip(st.P[l.id]) + '<div class="fam-ev">' + evidenceHtml(l, side, o) + '</div></div>').join(''));
  };
  rest('parents', 'parent', (all) => (all ? 'Adoptive and foster parents' : 'Other parents on record'));
  rest('children', 'child', (all) => (all ? 'Adopted and foster children' : 'Other children on record'));
  onceEach(box, links.parents.concat(links.children));
}
/* someone with a link of their own (an adopted child, say) is not listed again as a stepchild or a parent's other
   marriage, which the index works out from the birth links alone */
function onceEach(box: HTMLElement, links: FamilyLink[]): void {
  /* a chip's address is rewritten to the clean path once it is on the page (nav.ts) */
  const theirs = new Set(links.filter((l) => (l.kind === 'adoptive' || l.kind === 'foster') && st.P[l.id]).map((l) => nav.href('p-' + l.id)));
  Array.from(box.querySelectorAll<HTMLAnchorElement>(':scope > a.chip')).forEach((a) => {
    if (!theirs.has(a.getAttribute('href') || '')) return;
    const label = a.previousElementSibling, next = a.nextElementSibling;
    a.remove();
    if (label && label.classList.contains('fam-label') && (!next || next.classList.contains('fam-label') || !next.classList.contains('chip'))) label.remove();
  });
}
/* The record's "Married" lines are drawn from the index's wording (views.ts): they are made to say what the links say,
   so a date or a place changed on the site stands in both, and a marriage added there gets its line. */
function marriedRows(box: HTMLElement, partners: PartnerLink[]): void {
  const page = box.closest('article'), dl = page ? page.querySelector('dl.facts') : null;
  if (!page || !dl) return;
  /* a line put here for a link that is gone goes with it */
  dl.querySelectorAll<HTMLElement>('dd[data-added]').forEach((x) => { if (!partners.some((l) => 'married:' + l.id === x.dataset.factV && (l.startDate || l.startPlace))) { if (x.previousElementSibling) x.previousElementSibling.remove(); x.remove(); } });
  partners.forEach((l) => {
    if (!st.P[l.id] || l.grade === 'rejected') return;
    const when = marriedWhen(l.written, l.startDate, l.startPlace), key = 'married:' + l.id;
    let dd = Array.from(dl.querySelectorAll<HTMLElement>('dd')).filter((x) => x.dataset.factV === key)[0];
    if (!dd) {
      if (!l.startDate && !l.startPlace) return;
      const dt = document.createElement('dt'), before = dl.querySelector('dt[data-fact="evidence"]');
      dd = document.createElement('dd');
      dt.dataset.fact = dd.dataset.factV = key; dd.dataset.added = '1';
      dd.innerHTML = '<a href="#p-' + esc(l.id) + '">' + esc(st.P[l.id].name) + '</a>';
      dl.insertBefore(dt, before); dl.insertBefore(dd, before);
    }
    const dt = dd.previousElementSibling, a = dd.querySelector('a');
    if (dt) dt.textContent = l.kind === 'partnership' ? 'Partner' : 'Married';
    if (!a) return;
    /* only the words after the name: the editor's button beside them stays */
    const said = [when, endedAfter(when, l.endReason, l.endDate)].filter(Boolean).join('; '), words = said ? ', ' + said : '', node = a.nextSibling;
    if (node && node.nodeType === Node.TEXT_NODE) node.textContent = words; else a.after(words);
  });
}
/* the child of the Family block that the reader descends through: the same mark as in the life over time */
function markLine(box: HTMLElement, pid: string): void {
  const lines = linesThrough(childrenOf(pid));
  box.querySelectorAll<HTMLElement>('.fam-link[data-link="child"]').forEach((row) => {
    const w = lines[row.dataset.id || ''], ev = row.querySelector('.fam-ev');
    if (!w || row.querySelector('.lf-line')) return;
    const span = document.createElement('span');
    span.innerHTML = lineHtml(w);
    const mark = span.firstElementChild;
    if (mark) row.insertBefore(mark, ev);
  });
}
/* The links, once everyone in them is held: the record may have some that no list of the page has (adoptive, foster).
   `page`: the page's own people, who are not asked for again while they are on their way. */
const linksOf = (id: string, page?: Promise<unknown>): Promise<PersonLinks> => Promise.all([lifeApi.links(id), page]).then(([l]) => A.need([...l.parents, ...l.children, ...l.partners].map((x) => x.id)).then(() => l));
/* the life, once those it names are held: of the travellers of a journey, the ones `withWhom` names */
const lifeOf = (id: string, page?: Promise<unknown>): Promise<Life> => Promise.all([lifeApi.life(id), page]).then(([life]) => A.need(life.entries.concat(life.undated).flatMap((e) => (e.journey ? e.journey.companionIds.slice(0, MATES) : []))).then(() => life));
let ahead: { id: string; links: Promise<PersonLinks> } | null = null;
v.linksAhead = (id, page) => { const links = linksOf(id, page); ahead = { id, links }; return links.then(() => undefined, () => undefined); };
v.linkEvidence = (box, o) => {
  profile(o.seq);
  Object.keys(o.sources).forEach((n) => { titles[Number(n)] = o.sources[Number(n)].title; });
  markLine(box, o.person.id);
  const ask = (): void => {
    const links = ahead && ahead.id === o.person.id ? ahead.links : linksOf(o.person.id);
    ahead = null;
    /* the family is drawn already, from the index: a short line under it says its sources are on their way */
    const wait = document.createElement('div');
    wait.className = 'fam-wait';
    box.appendChild(wait);
    u.whileLoading(wait, 'Fetching the sources of these links…', links, { shape: 'note' }).then((links) => { wait.remove(); if (A.current(o.seq) && box.isConnected) { drawLinks(box, o, links); markLine(box, o.person.id); } }, (e: StoreError) => {
      wait.remove();
      if (!A.current(o.seq) || !box.isConnected) return;
      const note = document.createElement('p');
      note.className = 'note'; note.setAttribute('role', 'alert');
      note.innerHTML = 'The sources of these links could not be read. ' + esc(e.message) + ' <button type="button" class="btn quiet small">Try again</button>';
      const btn = note.querySelector('button');
      if (btn) btn.addEventListener('click', () => { note.remove(); ask(); });
      box.appendChild(note);
    });
  };
  ask();
};

/* ================= a life over time ================= */
/* One dated list of everything on record: the person's own dates, the research's lines, homes, work, military
   service with its side and battles, offices and other milestones, journeys (each one item), and pictures.
   Every item says what kind of thing it is in a quiet word before its text; a long life is grouped by decade.
   The list is the API's, in the API's order: nothing is merged, sorted or left out here (the record's own
   birth or death and the research's line for the same event arrive as one entry). */
const KIND_WORD: Record<string, string> = { birth: 'Born', baptism: 'Baptised', work: 'Work', military: 'Military service', migration: 'Moved', marriage: 'Married', 'marriage-end': 'Marriage ended', death: 'Died', burial: 'Buried', picture: 'Photograph' };
const EVENT_LABEL: Record<string, string> = { child: 'Child born', birth: 'Birth', baptism: 'Baptism', residence: 'Home', work: 'Work', military: 'Military service', migration: 'Move', marriage: 'Marriage', 'marriage-end': 'End of a marriage', death: 'Death', burial: 'Burial' };
const MILESTONE_LABEL: Record<string, string> = { education: 'Education', election: 'Election', office: 'Office', religious: 'Church', legal: 'Court', property: 'Land and property', honour: 'Honour', census: 'Census', membership: 'Member', work: 'Work', military: 'Military service', migration: 'Move', residence: 'Home' };
const GRADE_NOTE: Record<string, string> = { probable: 'Probable', lead: 'A lead, not proven', rejected: 'Rejected' };
const JOURNEY_KIND: Record<string, string> = { emigration: 'Emigration', migration: 'Migration', relocation: 'A move of home', voyage: 'Sea voyage', military: 'Movement under orders', return: 'Return' };
const MEANS: Record<string, string> = { ship: 'by ship', wagon: 'by wagon', rail: 'by train', road: 'by road', air: 'by plane', foot: 'on foot', river: 'by river boat' };
const ROLE: Record<string, string> = { head: 'Head of the party', 'born-on-the-way': 'Born on the way', 'died-on-the-way': 'Died on the way', crew: 'One of the crew' };
const ENDED: Record<string, string> = { 'mustered-out': 'Mustered out', discharged: 'Discharged', deserted: 'Deserted', captured: 'Captured', died: 'Died in service', 'changed-sides': 'Changed sides' };
const PRESENCE: Record<string, string> = { present: 'Present', 'probably-present': 'Probably present', absent: 'Not present' };
const OUTCOME: Record<string, string> = { unharmed: 'unharmed', wounded: 'wounded', captured: 'captured', killed: 'killed', missing: 'missing', 'died-of-disease': 'died of disease' };
const DETAIL_LABEL: Record<string, string> = { office: 'Office', party: 'Party', opponent: 'Opponent', votes: 'Votes' };
/* a long life is grouped by decade from this many dated items */
const DECADES_FROM = 8;
/* this many of those who travelled with someone are named */
const MATES = 4;

function lonLat(lat: unknown, lon: unknown): LonLat | null {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) return null;
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}
function at(p: LifePlace | null): LonLat | null { return p ? lonLat(p.latitude, p.longitude) : null; }
/* the years of an item, as the list's first column: "1942–1945", "about 1910", "before 1790" */
function years(e: LifeEntry): string {
  if (e.year == null) return '';
  const q = e.qualifier, first = (q === 'about' || q === 'calculated' ? 'about ' : q === 'before' ? 'before ' : q === 'after' ? 'after ' : '') + e.year;
  if (e.endYear != null && e.endYear !== e.year) return first + '–' + e.endYear;
  return q === 'between' && e.yearTo != null && e.yearTo !== e.year ? e.year + '–' + e.yearTo : first;
}
/* a date as written says more than its year alone does ("12 Feb 1915", not "1915" or "c. 1910") */
function fuller(date: string): boolean { return !!date && !/^\D{0,14}\d{3,4}\D{0,2}$/.test(date); }
function span(from: string, to: string): string { return fuller(from) || fuller(to) ? (from && to ? from + ' – ' + to : from ? 'From ' + from : 'Until ' + to) : ''; }
function labelOf(e: LifeEntry, t: LifeType): string {
  if (t === 'home') return 'Home';
  if (t === 'picture') return 'Picture';
  if (t === 'journey') return 'Journey';
  if (t === 'occupation') return 'Work';
  if (t === 'service') return 'Military service';
  return t === 'milestone' ? MILESTONE_LABEL[e.kind] || 'Milestone' : EVENT_LABEL[e.kind] || '';
}
function sentence(list: string[], more: number, one: string, many: string): string {
  const all = more > 0 ? list.concat([plural(more, one, many)]) : list;
  return all.length < 2 ? all.join('') : all.slice(0, -1).join(', ') + ' and ' + all[all.length - 1];
}
/* what a milestone's own detail says: an election's office, party, opponent and votes; a sentence; any other plain value */
function detailLines(detail: unknown): string[] {
  if (typeof detail === 'string') return detail ? [detail] : [];
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return [];
  const out: string[] = [], pairs: string[] = [];
  Object.entries(detail).forEach(([k, x]) => {
    if (typeof x !== 'string' && typeof x !== 'number') return;
    if (x === '') return;
    if (k === 'text') out.push(String(x));
    else pairs.push((DETAIL_LABEL[k] || cap(k.replace(/[_-]+/g, ' '))) + ': ' + (typeof x === 'number' ? x.toLocaleString('en-US') : x));
  });
  /* an election reads office, party, opponent, votes, whatever order the record kept them in */
  const rank = (x: string): number => { const i = ['Office', 'Party', 'Opponent', 'Votes'].indexOf(x.split(':')[0]); return i < 0 ? 9 : i; };
  pairs.sort((a, b) => rank(a) - rank(b));
  return (pairs.length ? [pairs.join(' · ')] : []).concat(out);
}

/* a place on the path: where it is, the years the person is found there, and what happened */
interface Stop {
  id: string;
  name: string;
  at: LonLat;
  from: number | null;
  to: number | null;
  what: string[];
}
function stopSpan(s: Stop): string { return s.from == null ? 'undated' : s.to != null && s.to !== s.from ? s.from + '–' + s.to : String(s.from); }
/* the middle of a set of points, and how far the furthest lies from it (radians) */
function middle(points: LonLat[], distance: (a: LonLat, b: LonLat) => number): { c: LonLat; far: number } {
  const R = Math.PI / 180;
  let x = 0, y = 0, z = 0, far = 0;
  points.forEach((p) => { const l = p[0] * R, f = p[1] * R, c = Math.cos(f); x += c * Math.cos(l); y += c * Math.sin(l); z += Math.sin(f); });
  const len = Math.sqrt(x * x + y * y + z * z), c: LonLat = len > 1e-9 ? [Math.atan2(y, x) / R, Math.asin(z / len) / R] : points[0];
  points.forEach((p) => { far = Math.max(far, distance(c, p)); });
  return { c, far };
}

/* The globe and the map libraries, fetched when a life first has a place to show (as places.ts does it:
   the same chunk, the same geometry files, and the same answer when either is missing: no map). */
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
/* the globe of the life on the page; it goes when the page does */
let G: Globe | null = null, onGlobe: { label(t: GlobeTarget, pinned: boolean): string; pick(t: GlobeTarget | null): void; home(): void } | null = null, gone: MutationObserver | null = null, sized: (() => void) | null = null;
/* what each life view was drawn from, and the stops its globe shows */
const drawnFrom = new WeakMap<HTMLElement, string>();
let stopsDrawn = '';
function closeMap(): void {
  if (G) { G.destroy(); G = null; A.lifeGlobe = null; }
  onGlobe = null;
  if (gone) { gone.disconnect(); gone = null; }
  if (sized) { window.removeEventListener('resize', sized); sized = null; }
}

v.life = (box, o) => {
  closeMap();
  profile(o.seq);
  const ask = (): void => {
    /* the heading stays; the years wait under it */
    u.whileLoading(box.querySelector<HTMLElement>('.life-years') || box, 'Reading the years…', lifeOf(o.person.id), { shape: 'lines', count: 5 }).then((life) => {
      if (!A.current(o.seq) || !box.isConnected) return;
      /* the sources the entries cite come with their titles (those of journeys, work, service and milestones too) */
      Object.keys(life.sources).forEach((n) => { titles[Number(n)] = life.sources[n].title; });
      drawLife(box, o, life);
    }, (e: StoreError) => {
      if (!A.current(o.seq) || !box.isConnected) return;
      /* the record's own timeline stands in; without one, the section says what happened */
      const stands = o.fallback();
      box.innerHTML = (stands || '<h2 class="h3">A life over time</h2>') + '<p class="note" role="alert">' + (stands ? 'The fuller life over time could not be read. ' : '') + esc(e.message) + ' <button type="button" class="btn quiet small" id="life-retry">Try again</button></p>';
      u.el('life-retry').addEventListener('click', () => { box.innerHTML = '<h2 class="h3">A life over time</h2><div class="life-years"></div>'; ask(); });
    });
  };
  ask();
};

v.lifeAgain = (id, page) => Promise.all([lifeOf(id, page).then((x): Life | null => x, () => null), linksOf(id, page).then((x): PersonLinks | null => x, () => null)]).then(([life, links]) => (box, fam, o) => {
  if (life && box) { Object.keys(life.sources).forEach((n) => { titles[Number(n)] = life.sources[n].title; }); drawLife(box, o, life, true); }
  if (fam) { if (links) drawLinks(fam, o, links); markLine(fam, id); }
});

/* The births of the person's children, each at its year among the life's own entries
   (after what the record has for that year). A child whose birth the record's own timeline already tells (a
   line of that year naming the child's birth or baptism) is not said twice: that line gets the link and the
   mark instead. A child with no birth date is left to the Family block, which lists every child. */
function withChildren(person: Person, life: Life): { entries: LifeEntry[]; kids: Map<LifeEntry, ChildBirth> } {
  const kids = new Map<LifeEntry, ChildBirth>(), entries = life.entries.slice(), list = childrenOf(person.id), lines = linesThrough(list);
  const others = (q: LightPerson): string[] => (q.parents || []).concat(q.leadParents || []).filter((x) => x !== person.id && !!st.P[x]);
  const partners = new Set<string>();
  list.forEach((k) => { others(st.P[k.id]).forEach((x) => partners.add(x)); });
  (person.spouses || []).forEach((s) => partners.add(s.id));
  const many = partners.size > 1;
  list.forEach((k) => {
    const q = st.P[k.id], year = bornYear(q), d = (q.born && q.born.d) || '';
    if (year == null) return;
    const info: ChildBirth = { child: q, lead: k.lead, other: many ? (others(q).map((x) => st.P[x].name)[0] || '') : '' };
    if (lines[k.id]) info.line = lines[k.id];
    const first = firstName(q.name).toLowerCase();
    const told = life.entries.filter((e) => e.year === year && !kids.has(e) && /\b(born|birth|bapti[sz]|christen)/i.test(e.text) && e.text.toLowerCase().indexOf(first) >= 0)[0];
    if (told) { kids.set(told, info); return; }
    const e: LifeEntry = { type: 'event', kind: 'child', year, date: d, text: '', placeText: (q.born && q.born.p) || '', place: null, sources: [], origin: 'record' };
    const sure = bornQualifier(d);
    if (sure) e.qualifier = sure;
    kids.set(e, info);
    const at = entries.findIndex((x) => x.year != null && x.year > year);
    if (at < 0) entries.push(e); else entries.splice(at, 0, e);
  });
  return { entries, kids };
}
/* the picture beside an entry */
function iconOf(e: LifeEntry, kid: boolean): IconName {
  if (kid && e.kind === 'child') return 'child';
  return iconForEntry({ kind: e.kind, text: [e.text, e.milestone ? e.milestone.title : ''].join(' '), means: e.journey ? e.journey.means : '', journeyKind: e.journey ? e.journey.kind : '' });
}

/* the server's key of an entry, as the profile answer's `facts` have it ('' for a home or a line, which the answer
   of the life gives no id): the editor puts each entry's button by it (profile-life-edit.ts) */
function entryId(e: LifeEntry, childId: string): string {
  if (e.journey) return 'journey:' + e.journey.id;
  if (e.service) return 'service:' + e.service.id;
  if (e.type === 'picture') { const m = pictureOf(e); return m ? 'picture:' + m.id : ''; }
  if (childId) return 'derived:child:' + childId;
  if (e.marriage) return 'derived:' + (e.kind === 'marriage-end' ? 'marriage-end:' : 'marriage:') + e.marriage.partnerId;
  return e.type === 'fact' ? 'derived:' + e.kind : '';
}

/* again: the life was drawn here before and has been read again after a change: nothing is done when it says the
   same; otherwise the list is written anew under its heading, and a globe that is there stays and is told the new path */
function drawLife(box: HTMLElement, o: LifeOptions, life: Life, again = false): void {
  const merged = withChildren(o.person, life), kids = merged.kids;
  const from = JSON.stringify([life, childrenOf(o.person.id).map((k) => [k, st.P[k.id].name, st.P[k.id].born])]);
  if (again && drawnFrom.get(box) === from) return;
  drawnFrom.set(box, from);
  const entries = merged.entries, undated = life.undated, first = firstName(life.person.name || o.person.name);
  const own = !!st.user && st.user.personId === o.person.id;
  if (!entries.length && !undated.length) {
    closeMap();
    box.innerHTML = '<h2 class="h3">A life over time</h2><p class="note">' + (own ? 'Nothing in your life has a date or a place in the record yet.' : 'Nothing with a date or a place is on record for ' + esc(first) + ' yet.') + '</p>';
    return;
  }

  /* ---------- the places that have coordinates: one marker each, and the path through them ----------
     The path goes from item to item in year order. A journey is followed from where it left, through its stops
     in their order, to where it arrived; a service record through its battles. A place without coordinates is
     left out of the path: it is never put somewhere by guess. */
  const stops = new Map<string, Stop>(), path: LonLat[] = [];
  let lastStop = '';
  function visit(name: string, ll: LonLat | null, e: LifeEntry, what: string, lineTo: boolean): string {
    if (!name || !ll) return '';
    const key = name.trim().toLowerCase();
    let s = stops.get(key);
    if (!s) { s = { id: 's' + stops.size, name, at: ll, from: null, to: null, what: [] }; stops.set(key, s); }
    if (e.year != null) {
      const end = e.endYear != null ? e.endYear : e.year;
      s.from = s.from == null ? e.year : Math.min(s.from, e.year); s.to = s.to == null ? end : Math.max(s.to, end);
      if (lineTo && lastStop !== key) { path.push(s.at); lastStop = key; }
    }
    if (what && s.what.indexOf(what) < 0) s.what.push(what);
    return s.id;
  }
  /* the stops of each item, in its own order (what its line in the list answers to on the globe) */
  const stopsOf = new Map<LifeEntry, string[]>();
  entries.concat(undated).forEach((e) => {
    const ids: string[] = [], t = e.type, note = (id: string): void => { if (id && ids.indexOf(id) < 0) ids.push(id); };
    if (e.journey) {
      const j = e.journey, ends = [j.from ? j.from.name : '', j.to ? j.to.name : ''].filter(Boolean).join(' → ');
      [j.from].concat(j.via, [j.to]).forEach((p) => { if (p) note(visit(p.name, lonLat(p.lat, p.lon), e, 'Journey: ' + ends, true)); });
    } else if (e.service) {
      e.service.battles.forEach((b) => { if (b.presence !== 'absent' && b.place) note(visit(b.place.name, at(b.place), e, b.name, true)); });
    } else if (e.place) note(visit(e.place.name, at(e.place), e, e.text || labelOf(e, t) || KIND_WORD[e.kind] || '', true));
    if (ids.length) stopsOf.set(e, ids);
  });
  const stopByPlace = (name: string): Stop | undefined => stops.get(name.trim().toLowerCase());
  const mapped = FH.geo === true && stops.size > 0;

  /* a man with two records in one war on different sides changed sides: each record says so */
  const services = entries.concat(undated).map((e) => e.service).filter((x): x is LifeService => !!x);

  /* the pictures of the life, in the order shown, for the lightbox */
  const pictures: Media[] = [];
  let live = false;
  function placeBtn(name: string): string {
    const s = live ? stopByPlace(name) : undefined;
    return s ? '<button type="button" class="lf-place" data-stop="' + s.id + '" aria-pressed="false" title="Find it on the globe">' + esc(name) + '</button>' : '<span>' + esc(name) + '</span>';
  }
  function line(html: string, cls?: string): string { return html ? '<span class="lf-d' + (cls ? ' ' + cls : '') + '">' + html + '</span>' : ''; }
  function where(written: string, place: string): string {
    return written || place ? '<span class="lf-where">' + [written ? '<span class="lf-date">' + esc(written) + '</span>' : '', place ? placeBtn(place) : ''].filter(Boolean).join('<span aria-hidden="true">·</span>') + '</span>' : '';
  }
  /* the numbered links to the profile's own source list; a source the profile does not list opens its files here */
  function cited(ns: number[], about: string): { links: string; files: string } { return sourceLinks(ns, about, o.cites); }
  /* who else travelled: the first few by name, and how many more */
  function withWhom(j: LifeJourney): string {
    if (j.companions < 1) return '';
    const shown = j.companionIds.slice(0, MATES).filter((id) => st.P[id]);
    return 'With ' + sentence(shown.map((id) => '<a href="#p-' + esc(id) + '">' + esc(st.P[id].name) + '</a>'), j.companions - shown.length, shown.length ? 'other' : 'other person', shown.length ? 'others' : 'other people');
  }

  /* ---------- what each kind of item says ---------- */
  interface Parts { title: string; lines: string; where: string; grade: string; sources: number[]; about: string; /** after the date and the place */ tail?: string }
  function journeyParts(e: LifeEntry, j: LifeJourney): Parts {
    const name = (p: JourneyPlace): string => placeSaid(p.name, p.cc, p.rg);
    const ends = (e.placeText || '').split(' → ').map((s) => placeSaid(s)).join(' → ') || [j.from ? name(j.from) : '', j.to ? name(j.to) : ''].filter(Boolean).join(' → ') || j.title || 'A journey';
    const one = !j.from && j.to ? 'To ' + name(j.to) : j.from && !j.to ? 'From ' + name(j.from) : ends;
    /* the journey's own title, unless it only says the two ends again */
    const said = (p: JourneyPlace | null): boolean => !p || j.title.toLowerCase().indexOf(p.name.split(',')[0].trim().toLowerCase()) >= 0;
    const title = j.title && j.title !== ends && !(said(j.from) && said(j.to) && j.from && j.to) ? j.title : '';
    const how = MEANS[j.means] ? MEANS[j.means] + (j.vessel ? ' (' + j.vessel + ')' : '') : j.vessel ? 'on the ' + j.vessel.replace(/^the\s+/i, '') : '';
    const via = j.via.length ? 'via ' + sentence(j.via.slice(0, 3).map(name), j.via.length - 3, 'more stop', 'more stops') : '';
    const bits = esc([JOURNEY_KIND[j.kind] || '', how, via].filter(Boolean).join(' · '));
    const dates = fuller(e.date) || fuller(j.arrive.date) ? [e.date && e.date !== j.arrive.date ? 'Left ' + e.date : '', j.arrive.date ? 'arrived ' + j.arrive.date : ''].filter(Boolean).join(', ') : '';
    const me = [ROLE[j.role] || '', j.age ? 'aged ' + j.age : ''].filter(Boolean).join(', '), mate = withWhom(j);
    /* the two ends on the globe, when it knows where they are */
    const ends2 = live ? [j.from, j.to].filter((p): p is JourneyPlace => !!p && !!stopByPlace(p.name)) : [];
    return {
      title: '<a class="lf-j" href="#journey-' + esc(encodeURIComponent(j.id)) + '">' + esc(one) + '</a>',
      lines: line(esc(title)) + line(bits ? cap(bits) : ''),
      where: where(cap(dates), ''), grade: j.grade, sources: e.sources, about: 'this journey',
      tail: line([me ? esc(cap(me)) : '', mate ? (me ? mate.charAt(0).toLowerCase() + mate.slice(1) : mate) : ''].filter(Boolean).join(' · ')) + (ends2.length ? line('<span>On the globe:</span>' + ends2.map((p) => placeBtn(p.name)).join(''), 'lf-globe') : ''),
    };
  }
  function occupationParts(e: LifeEntry, w: LifeOccupation): Parts {
    return {
      title: esc(w.title || e.text || 'Work'),
      lines: line(esc([w.organization ? w.organization.name : '', w.sector].filter(Boolean).join(' · '))) + line(esc(w.note)),
      where: where(span(w.from.text, w.to.text), w.placeText || (w.place ? w.place.name : '')), grade: w.grade, sources: e.sources.length ? e.sources : w.sources, about: 'this work',
    };
  }
  function serviceParts(e: LifeEntry, sv: LifeService): Parts {
    const same = sv.conflict ? services.filter((x) => x !== sv && x.conflict && sv.conflict && x.conflict.id === sv.conflict.id && x.side && sv.side && x.side.id !== sv.side.id) : [];
    const other = same[0], later = other && (sv.sequence || 0) > (other.sequence || 0);
    const changed = other && other.side ? (later ? 'Changed sides: served earlier on the side of ' + other.side.name + '.' : 'Later changed sides, to ' + other.side.name + '.') : '';
    const unit = [sv.rank, sv.unit, sv.organization && sv.organization.name !== sv.unit ? sv.organization.name : ''].filter(Boolean).join(' · ');
    const ended = [sv.endedAs ? ENDED[sv.endedAs] || '' : '', sv.ended ? '“' + sv.ended + '”' : ''].filter(Boolean).join(': ');
    const n = sv.battles.length, plainBattles = sv.battles.every((b) => b.kind === 'battle' || !b.kind);
    const battles = n ? '<details class="lf-battles"' + (n <= 2 ? ' open' : '') + '><summary>' + esc(plainBattles ? plural(n, 'battle', 'battles') : plural(n, 'battle or other action', 'battles and other actions')) + '<span class="lf-battles-n">: ' + esc(sentence(sv.battles.slice(0, 3).map((b) => b.name), n - 3, 'more', 'more')) + '</span></summary><ul>' +
      sv.battles.map((b) => {
        const say = [PRESENCE[b.presence] || '', OUTCOME[b.outcome] || ''].filter(Boolean).join(', '), pl = b.placeText || (b.place ? b.place.name : '');
        /* a battle, siege or raid has the crossed swords; a march, a prison, a garrison none */
        const fight = !b.kind || ['battle', 'siege', 'raid', 'surrender', 'other'].indexOf(b.kind) >= 0;
        return '<li data-entry="battle:' + esc(sv.id) + '/' + esc(b.id) + '"' + (fight ? ' class="lf-fight"' : '') + '><span class="lf-bn">' + (fight ? '<span class="lf-bi">' + lifeIcon('battle', 16) + '</span>' : '') + '<b>' + esc(b.name) + '</b>' + (b.kind && b.kind !== 'battle' && b.kind !== 'other' ? ' <span class="lf-bk">' + esc(b.kind) + '</span>' : '') + '</span>' +
          (b.date.text || pl ? '<span class="lf-where">' + [b.date.text ? '<span class="lf-date">' + esc(b.date.text) + '</span>' : '', pl ? placeBtn(b.place ? b.place.name : pl) : ''].filter(Boolean).join('<span aria-hidden="true">·</span>') + '</span>' : '') +
          (say || GRADE_NOTE[b.grade] ? '<span class="lf-d">' + esc([say, GRADE_NOTE[b.grade] || ''].filter(Boolean).join(' · ')) + '</span>' : '') + (b.note ? '<span class="lf-d">' + esc(b.note) + '</span>' : '') + '</li>';
      }).join('') + '</ul></details>' : '';
    return {
      title: esc(sv.conflict ? sv.conflict.name : e.text || 'Military service'),
      lines: (sv.side ? '<span class="lf-d lf-side"><span class="lf-side-k">Side</span> ' + esc(sv.side.name) + '</span>' : '') + line(esc(changed)) + line(esc(unit)) + line(esc(ended)) + line(esc(sv.fate)) + battles,
      where: where(span(sv.from.text, sv.to.text), ''), grade: sv.grade, sources: e.sources.length ? e.sources : sv.sources, about: 'this service',
    };
  }
  function milestoneParts(e: LifeEntry, m: LifeMilestone): Parts {
    const end = fuller(m.end.text) ? 'Until ' + m.end.text : '';
    return {
      title: esc(m.title || e.text || labelOf(e, 'milestone')),
      lines: line(esc(m.organization ? m.organization.name : '')) + line(esc(m.outcome ? 'Outcome: ' + m.outcome : '')) + detailLines(m.detail).map((x) => line(esc(x))).join('') + line(esc(m.text && m.text !== m.title ? m.text : '')) + line(esc(end)),
      where: where(fuller(e.date) ? e.date : '', e.placeText || (e.place ? e.place.name : '')), grade: m.grade, sources: e.sources, about: 'this entry',
    };
  }
  /* one of the person's children born: "Daughter Mabel born", linked to her page, with the other parent when
     the person had children by more than one */
  function childParts(e: LifeEntry, k: ChildBirth): Parts {
    const q = k.child, word = q.sex === 'F' ? 'Daughter' : q.sex === 'M' ? 'Son' : 'Child';
    return {
      title: '<a class="lf-kid" href="#p-' + esc(q.id) + '">' + esc(word + ' ' + firstName(q.name) + ' born') + '</a>',
      lines: line(k.other ? 'With ' + esc(k.other) : ''),
      where: where(fuller(e.date) ? e.date : '', e.placeText), grade: k.lead ? 'lead' : '', sources: [], about: q.name,
    };
  }
  function item(e: LifeEntry, dated: boolean): string {
    const t = e.type, pic = t === 'picture' ? pictureOf(e) : null, kid = kids.get(e), mine = kid && e.kind === 'child', label = labelOf(e, t);
    let p: Parts;
    if (kid && mine) p = childParts(e, kid);
    else if (e.journey) p = journeyParts(e, e.journey);
    else if (e.occupation) p = occupationParts(e, e.occupation);
    else if (e.service) p = serviceParts(e, e.service);
    else if (e.milestone) p = milestoneParts(e, e.milestone);
    else {
      /* a home is its place; anything else says what happened, or the plain word for its kind */
      const title = e.text || (t === 'home' ? '' : KIND_WORD[e.kind] || '');
      p = { title: esc(title), lines: '', where: where(fuller(e.date) ? e.date : '', e.placeText || (e.place ? e.place.name : '')), grade: '', sources: e.sources, about: title || label || 'this entry' };
    }
    const c = cited(p.sources, p.about), ids = (live && stopsOf.get(e)) || [];
    /* the record's own line for a child's birth links to the child too */
    if (kid && !mine) p.tail = (p.tail || '') + line('<a class="lf-kid" href="#p-' + esc(kid.child.id) + '">' + esc(kid.child.name) + '</a>');
    const marks = (kid && kid.line ? lineHtml(kid.line) : '') + (GRADE_NOTE[p.grade] ? '<span class="lf-grade">' + esc(GRADE_NOTE[p.grade]) + '</span>' : '') + (e.origin === 'self' ? '<span class="lf-by">Told by ' + esc(first) + '</span>' : '') + (e.pending ? '<span class="status pending">Waiting for an administrator</span>' : '');
    if (pic) pictures.push(pic);
    /* the key of the line of the profile behind it (profile-core.ts), for the editor's buttons beside it */
    const lk = entryKey(e), eid = entryId(e, mine && kid ? kid.child.id : '');
    const vital = e.type === 'fact' ? (e.kind === 'birth' ? 'born' : e.kind === 'death' ? 'died' : e.kind === 'burial' ? 'buried' : '') : '';
    const lid = e.occupation ? e.occupation.id : e.milestone ? e.milestone.id : '';
    return '<li class="lf lf-' + esc(mine ? 'child' : t) + (kid && kid.line ? ' lf-mine' : '') + (e.pending ? ' waiting' : '') + '"' + (ids.length ? ' data-stops="' + ids.join(' ') + '"' : '') + (lk ? ' data-lk="' + esc(lk) + '"' : '') + (eid ? ' data-entry="' + esc(eid) + '"' : '') + (vital ? ' data-vital="' + vital + '"' : '') + (lid ? ' data-lid="' + esc(lid) + '"' : '') + (e.kind === 'residence' && t !== 'home' ? ' data-lh="' + esc(lifeKey('home', e.year, e.placeText)) + '"' : '') + '>' + (dated ? '<span class="when">' + esc(years(e)) + '</span> ' : '') +
      '<span class="lf-i">' + lifeIcon(iconOf(e, !!kid)) + '</span><span class="what">' +
      /* the spaces and the colon are for a page read without its styles (the grid drops them) */
      (label ? '<span class="lf-k">' + esc(label) + '<span class="sr">:</span></span> ' : '') +
      (p.title || c.links ? '<span class="lf-t">' + p.title + c.links + '</span> ' : '') + p.lines + p.where + (p.tail || '') +
      (pic ? '<button type="button" class="thumb lf-pic" data-pic="' + (pictures.length - 1) + '" aria-label="Enlarge: ' + esc(pic.caption || 'Photograph') + '"><img src="' + esc(pic.url) + '" alt="' + esc(pic.caption || '') + '" loading="lazy"></button>' : '') +
      (marks ? '<span class="lf-marks">' + marks + '</span>' : '') + c.files + '</span></li>';
  }
  const decades = entries.length >= DECADES_FROM && Math.floor((entries[0].year || 0) / 10) !== Math.floor((entries[entries.length - 1].year || 0) / 10);
  const oldLists = u.$('life-lists'), oldMap = u.$('life-map'), stopKey = JSON.stringify([Array.from(stops.values()), path]);
  /* the page as it stands takes the new list: with its globe when both have one, or when neither has */
  const keepMap = again && mapped && !!G && !!oldMap, inPlace = again && !!oldLists && (keepMap || (!mapped && !oldMap));
  if (again && !inPlace) closeMap();
  if (keepMap) live = true;
  function lists(): string {
    pictures.length = 0;
    let dated = '';
    if (decades) {
      const groups: { d: number; items: LifeEntry[] }[] = [];
      entries.forEach((e) => { const d = Math.floor((e.year || 0) / 10) * 10, g = groups[groups.length - 1]; if (g && g.d === d) g.items.push(e); else groups.push({ d, items: [e] }); });
      dated = groups.map((g) => '<section class="lf-dec" aria-labelledby="lf-dec-' + g.d + '"><h3 class="lf-dec-h" id="lf-dec-' + g.d + '"><span>' + g.d + 's</span><span class="lf-dec-n">' + plural(g.items.length, 'entry', 'entries') + '</span></h3><ol class="timeline life-list">' + g.items.map((e) => item(e, true)).join('') + '</ol></section>').join('');
    } else if (entries.length) dated = '<ol class="timeline life-list">' + entries.map((e) => item(e, true)).join('') + '</ol>';
    return dated + (undated.length ? '<h3 class="life-h">Undated</h3><p class="note life-u">On record without a year, so not placed on the line above.</p><ul class="timeline life-list undated">' + undated.map((e) => item(e, false)).join('') + '</ul>' : '');
  }
  const tool = (id: string, label: string, d: string, ring?: boolean): string => '<button type="button" id="' + id + '" aria-label="' + label + '" title="' + label + '"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' + (ring ? '<circle cx="6" cy="6" r="3.4" fill="none" stroke="currentColor" stroke-width="1.3"/>' : '') + '<path d="' + d + '" stroke="currentColor" stroke-width="' + (ring ? 1.3 : 1.6) + '" stroke-linecap="round"/></svg></button>';
  if (inPlace && oldLists) {
    const fresh = document.createElement('div'), open = Array.from(oldLists.querySelectorAll('details')).map((d) => d.open);
    fresh.className = 'life-lists'; fresh.id = 'life-lists'; fresh.innerHTML = lists();
    const now = Array.from(fresh.querySelectorAll('details'));
    if (now.length === open.length) now.forEach((d, i) => { d.open = open[i]; });
    oldLists.replaceWith(fresh);
    u.el('life-grid').className = 'life-grid' + (mapped ? ' has-map' : '') + (decades ? ' by-decade' : '');
  } else box.innerHTML = '<h2 class="h3">A life over time</h2><div class="life-grid' + (mapped ? ' has-map' : '') + (decades ? ' by-decade' : '') + '" id="life-grid">' +
    (mapped ? '<div class="life-map" id="life-map"><div class="globe-stage" id="life-stage" tabindex="0" role="group" aria-label="Globe of the places of this life" aria-describedby="life-keys">' +
      '<canvas id="life-canvas" role="img" aria-label="A globe of the places of this life. The same places are in the timeline."></canvas><div class="globe-tip" id="life-tip" hidden></div><div class="globe-wait" id="life-wait">' + u.waitHtml('Drawing the globe…') + '</div>' +
      '<div class="globe-tools">' + tool('life-zin', 'Zoom in', 'M6 1.5v9M1.5 6h9') + tool('life-zout', 'Zoom out', 'M1.5 6h9') + tool('life-home', 'Show the whole path', 'M6 .6v2.2M6 9.2v2.2M.6 6h2.2M9.2 6h2.2', true) + '</div></div>' +
      '<p class="sr" id="life-keys">Arrow keys turn the globe, plus and minus zoom, Home shows the whole path. Every place on it is also a button in the timeline.</p>' +
      '<p class="note life-cap" id="life-cap"></p><p class="note life-say" id="life-say" aria-live="polite"></p></div>' : '') +
    '<div class="life-lists" id="life-lists">' + lists() + '</div></div>';
  const listBox = u.el('life-lists');
  let sel: string | null = null;
  function mark(): void {
    listBox.querySelectorAll<HTMLElement>('li[data-stops]').forEach((li) => { li.classList.toggle('on', !!sel && (li.dataset.stops || '').split(' ').indexOf(sel) >= 0); });
    listBox.querySelectorAll<HTMLElement>('.lf-place').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.stop === sel)); });
  }
  /* drawn again when the globe is there (the places become buttons): an opened list of battles or of a source's
     files stays open */
  function redraw(): void {
    const open = Array.from(listBox.querySelectorAll('details')).map((d) => d.open);
    listBox.innerHTML = lists();
    Array.from(listBox.querySelectorAll('details')).forEach((d, i) => { if (open[i] !== undefined && open[i] !== d.open) d.open = open[i]; });
    mark();
  }
  listBox.addEventListener('click', (e) => { const b = u.hit(e, '[data-pic]'); if (b) v.lightbox(pictures, Number(b.dataset.pic)); });
  /* the decade headings stay under the site's header while their decade is read (narrow screens: see the styles) */
  const top = document.querySelector<HTMLElement>('.top');
  if (sized) window.removeEventListener('resize', sized);
  sized = (): void => { box.style.setProperty('--lf-top', (top && getComputedStyle(top).position === 'sticky' ? Math.round(top.getBoundingClientRect().height) : 0) + 'px'); };
  sized(); window.addEventListener('resize', sized);
  if (!gone) { gone = new MutationObserver(() => { if (!box.isConnected) closeMap(); }); gone.observe(u.main, { childList: true }); }
  if (!mapped) return;

  /* ---------- the path on the globe ---------- */
  const mapBox = u.el('life-map'), order = Array.from(stops.values()).sort((a, b) => (a.from == null ? 9999 : a.from) - (b.from == null ? 9999 : b.from));
  const byId: Record<string, Stop> = {};
  order.forEach((s) => { byId[s.id] = s; });
  const noMap = (): void => { if (G) { G.destroy(); G = null; A.lifeGlobe = null; } mapBox.remove(); u.el('life-grid').classList.remove('has-map'); live = false; };
  function stacked(): boolean { return mapBox.offsetTop + mapBox.offsetHeight <= listBox.offsetTop + 1; }
  /* choosing a place, in the timeline or on the globe, marks it in both */
  function select(id: string | null, from: 'list' | 'map'): void {
    const s = id ? byId[id] : undefined, smooth: ScrollBehavior = u.reduced() ? 'auto' : 'smooth';
    sel = s ? s.id : null;
    mark();
    /* a town lived in for fifty years has a long list: the first three things, and how many more */
    u.el('life-say').textContent = s ? s.name + ', ' + stopSpan(s) + (s.what.length ? ': ' + s.what.slice(0, 3).join('; ') + (s.what.length > 3 ? '; and ' + (s.what.length - 3) + ' more' : '') : '') + '.' : '';
    if (!G) return;
    G.highlight(sel);
    if (!s) { G.unpin(); return; }
    /* the globe turns only when the place is out of sight: otherwise the whole path stays in view */
    if (from === 'list') { G.unpin(); if (!G.spot(s.id)) G.lookAt(s.at, 450); if (stacked()) u.el('life-stage').scrollIntoView({ block: 'nearest', behavior: smooth }); }
    else if (!stacked()) { const li = listBox.querySelector<HTMLElement>('li.on'); if (li) { const d = li.closest('details'); if (d) d.open = true; li.scrollIntoView({ block: 'nearest', behavior: smooth }); } }
  }
  function fit(jump?: boolean): void {
    if (!G || !globeLib) return;
    const m = middle(order.map((s) => s.at), globeLib.geoDistance), wide = m.far / 0.6;
    G.zoomTo(wide >= Math.PI / 2 ? 1 : Math.max(1, Math.min(5, 1 / Math.sin(Math.max(wide, 0.05)))), jump);
    G.lookAt(m.c, 420, jump);
  }
  function tip(t: GlobeTarget, pinned: boolean): string {
    const s = t.type === 'marker' ? byId[t.key] : undefined;
    if (!s) return '';
    /* on a touch screen the first tap only shows this label: the timeline is marked with it */
    if (pinned && sel !== s.id) setTimeout(() => { select(s.id, 'map'); }, 0);
    return '<b>' + esc(s.name) + '</b><span>' + esc(stopSpan(s)) + '</span>' + (s.what.length ? '<span>' + esc(s.what.slice(0, 4).join(' · ')) + (s.what.length > 4 ? ' …' : '') + '</span>' : '');
  }
  listBox.addEventListener('click', (e) => { const b = u.hit(e, '.lf-place'); if (b) select(b.dataset.stop === sel ? null : b.dataset.stop || null, 'list'); });
  listBox.addEventListener('pointerover', (e) => { const li = u.hit(e, 'li[data-stops]'); if (G && e.pointerType === 'mouse') G.highlight(li ? (li.dataset.stops || '').split(' ')[0] : sel); });
  listBox.addEventListener('pointerleave', () => { if (G) G.highlight(sel); });

  const pick = (t: GlobeTarget | null): void => { if (t && t.type === 'marker') select(t.key, 'map'); else { select(null, 'map'); if (G) G.unpin(); } };
  /* the globe on the page answers to this list; what it shows, and says of itself */
  function show(g: Globe): void {
    onGlobe = { label: tip, pick, home: () => { fit(); } };
    if (stopsDrawn !== stopKey || !keepMap) {
      stopsDrawn = stopKey;
      g.setData({ markers: order.map((s) => ({ key: s.id, cc: '', rg: '', at: s.at, n: 1, name: townOf(s.name) + ' · ' + stopSpan(s) })), scale: 6, path });
      fit(true);
    }
    const named = order.map((s) => s.name + ' (' + stopSpan(s) + ')').join(', '), travelled = entries.some((e) => !!e.journey && (stopsOf.get(e) || []).length > 1);
    u.el('life-canvas').setAttribute('aria-label', 'A globe with ' + plural(order.length, 'place', 'places') + ' of this life' + (path.length > 1 ? ', joined in year order' : '') + ': ' + named + '. The same places are in the timeline.');
    u.el('life-cap').textContent = (path.length > 1 ? plural(order.length, 'place', 'places') + ' with known coordinates, joined in year order' + (travelled ? '; a journey is followed through its stops' : '') + '.' : plural(order.length, 'place', 'places') + ' with known coordinates.') + ' Choose a place in the timeline to find it on the globe, or a marker to find it in the timeline.';
  }
  if (keepMap && G) { u.el('life-say').textContent = ''; G.highlight(null); G.unpin(); show(G); return; }

  Promise.all([geometry('countries-110m.json'), geometry('states-10m.json')]).then((r) => {
    if (!A.current(o.seq) || !mapBox.isConnected) return;
    const world = r[0], lib = globeLib;
    if (!world || !world.objects.countries || !lib) { noMap(); return; }
    let g: Globe;
    try {
      g = lib.create({
        stage: u.el('life-stage'), canvas: u.el('life-canvas', HTMLCanvasElement), tip: u.el('life-tip'), world, states: r[1], reduced: u.reduced,
        /* nothing is tinted here: the outlines need no codes */
        ccOf: () => '', stateOf: () => '',
        label: (t, pinned) => (onGlobe ? onGlobe.label(t, pinned) : ''), pickable: (t) => t.type === 'marker', onHome: () => { if (onGlobe) onGlobe.home(); },
        onPick: (t) => { if (onGlobe) onGlobe.pick(t); },
      });
    } catch { noMap(); return; }
    G = g; A.lifeGlobe = g;
    u.el('life-wait').hidden = true; mapBox.classList.add('ready');
    show(g);
    u.el('life-zin').addEventListener('click', () => { g.zoomBy(1.5); });
    u.el('life-zout').addEventListener('click', () => { g.zoomBy(1 / 1.5); });
    u.el('life-home').addEventListener('click', () => { if (onGlobe) onGlobe.home(); });
    /* the places become buttons now that there is a globe to find them on */
    live = true;
    redraw();
  }, noMap);
}
