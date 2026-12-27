/* The record views: Home, People, a person's page, Sources and Open questions. Every piece of data comes
   through the store; relationships, generations and "the tree" count from the starting person (start.ts).
   The Tree, Places and times, Stories and Photos are modules of their own (tree.ts, times.ts, stories.ts,
   photos.ts). */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import { A, st, u, v } from './core.ts';
import { store } from './store.ts';
import { nav, slugSearch } from './nav.ts';
import { shareButton } from './share.ts';
import { folded, pageBody, treeHeading, treeTitle } from './person-parts.ts';
import { tieHtml } from './kin-draw.ts';
import type { Look } from './kin-draw.ts';
import { tiePeople } from './kinship.ts';
import type { Tie } from './kinship.ts';
import type { Parts } from './person-parts.ts';
import { followSource, inPlace, onColumn, phone, placed, rearrange, sourceArrived } from './person-layout.ts';
import type { Placed } from './person-layout.ts';
import { extrasOf } from './life-api.ts';
import { aboutHeading, ownOf, partnerLines, partnersHeading, promptWords, statementOnly, bornWords } from './profile-core.ts';
import { freeDialog } from './send-dialog.ts';
import { researchLineHtml } from './research-line.ts';
import { addPerson } from './add-person.ts';
import { profileApi } from './profile-api.ts';
import type { PersonOwn } from './profile-core.ts';
import { yearIn } from './year.ts';
import { leadsSaid } from './start.ts';
import type { PersonExtras } from './life-api.ts';
import type { ActionBrief, CopyKind, LightPerson, Media, Meta, Person, PersonDetail, PersonLine, PersonWall, Relation, ResearchScope, SearchOrder, ServiceEntry, Source, StoreError, VisitEntry } from './types.ts';

/** The filters of the People page, kept while the record is open so the list comes back as it was left. */
export interface PeopleFilter {
  q: string;
  group: string;
  status: string;
  side: string;
  order: SearchOrder;
  /** direct ancestors only */
  a: boolean;
  /** with a photograph */
  ph: boolean;
  /** which part of the starting person's tree: '' for everyone in the record */
  scope: '' | Relation;
  /** born in this country (and region); placeLabel is how the Places page named it */
  country: string;
  region: string;
  placeLabel: string;
  page: number;
}

/** What the "open for research" line needs of a scope: `{ open: false }` alone says a branch is closed. */
export type ScopeLine = Pick<ResearchScope, 'open'> & Partial<ResearchScope>;

declare module './core.ts' {
  interface State {
    /** the People filters; another page may set some of them before sending the reader there */
    pf?: Partial<PeopleFilter> | null;
    /** a line shown once at the top of the People page (an old address that leads there: router.ts) */
    peopleNote?: string | null;
  }
  interface Views {
    /** index: everyone by id, their children, and the people at the centre of the record */
    indexLoaded(people: LightPerson[]): void;
    mediaLoaded(media: Media[]): void;
    metaLoaded(meta: Meta | null | undefined): void;
    /** wires the header search box (once) */
    findBox(): void;
    home(seq: number): void;
    /** one source as a list item; withPeople is HTML added after it; noId: not a link target; rests (api mode): its
        files box also says which family links, journeys and other records are cited to it */
    srcItem(s: Source, withPeople?: string, noId?: boolean, rests?: boolean): string;
    /** the saved copies of a source, for a list that readers rather than researchers read ('' when there are none) */
    srcCopies(s: Source): string;
    /** edit: the member's own page in edit mode (`/people/<slug>/edit`, api mode; profile-edit.ts) */
    person(id: string, seq: number, edit?: boolean): void;
    /** api mode: is this person open for suggestions? (direct line, a relative consented, or in no branch) */
    researchLine(r: ScopeLine | null | undefined): string;
    people(): void;
    /** kinds of source, by id */
    KIND_LABEL: Record<string, string>;
    sources(): void;
    research(): void;
  }
}

const esc = u.esc, show = u.show, avatar = u.avatar, chip = u.chip, pill = u.pill, sideClass = u.sideClass, byBirth = u.byBirth;
function P(id: string): LightPerson | undefined { return st.P[id]; }
function known<T>(x: T | null | undefined): x is T { return x != null; }

/* ---------- index: everyone by id, their children, and the roots (start.ts works out lines and Ahnentafel numbers) ---------- */
v.indexLoaded = (people) => {
  const Pm: Record<string, LightPerson> = {}, KIDS: Record<string, string[]> = {};
  st.index = people;
  people.forEach((p) => { Pm[p.id] = p; KIDS[p.id] = []; if (!p.parents) p.parents = []; if (!p.spouses) p.spouses = []; });
  people.forEach((p) => { p.parents.forEach((id) => { if (KIDS[id]) KIDS[id].push(p.id); }); });
  let roots = people.filter((p) => p.gen === 0).map((p) => p.id);
  if (!roots.length) roots = people.filter((p) => p.side === 'r').map((p) => p.id);
  st.P = Pm; st.KIDS = KIDS; st.ROOTS = roots;
  /* the people's addresses (their slugs) follow the index */
  nav.people(people);
};
v.mediaLoaded = (media) => { st.media = media; st.M = {}; media.forEach((m) => { st.M[m.id] = m; }); };
v.metaLoaded = (meta) => { st.meta = meta || {}; st.GROUP = {}; (st.meta.branches || []).forEach((b) => { st.GROUP[b.id] = b; }); };

/* ---------- header search box ---------- */
v.findBox = () => {
  const q = u.el('q', HTMLInputElement), box = u.el('q-results');
  let cur = 0, hits: LightPerson[] = [], seq = 0;
  function draw(): void {
    const val = q.value.trim(), n = ++seq; if (!val) { box.hidden = true; q.setAttribute('aria-expanded', 'false'); return; }
    store.search({ q: val, limit: 9, order: 'gen' }).then((r) => {
      if (n !== seq) return;
      hits = r.people; cur = 0;
      box.innerHTML = hits.length ? hits.map((p, i) => '<a href="#p-' + esc(p.id) + '" class="' + sideClass(p) + (i === 0 ? ' on' : '') + '">' + avatar(p) + '<span class="chip-t"><span class="chip-n">' + esc(p.name) + '</span><span class="chip-y">' + esc([u.when(p), u.relOf(p)].filter(Boolean).join(' · ')) + '</span></span></a>').join('') + (r.total > hits.length ? '<a href="#people" class="more-link" data-more="1">See all ' + r.total + ' matches in People</a>' : '') : '<div class="none">No one by that name in the record.</div>';
      box.hidden = false; q.setAttribute('aria-expanded', 'true');
    }, () => { });
  }
  const later = u.debounce(draw, 180);
  q.addEventListener('input', later); q.addEventListener('focus', draw);
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { box.hidden = true; q.blur(); }
    if (e.key === 'Enter' && hits[cur]) { nav.go('p-' + hits[cur].id); box.hidden = true; q.value = ''; q.blur(); }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; box.querySelectorAll('a').forEach((a, i) => { a.classList.toggle('on', i === cur); }); }
  });
  box.addEventListener('click', (e) => { const a = e.target instanceof Element ? e.target.closest('a') : null; if (a && a.dataset.more) st.pf = Object.assign(st.pf || {}, { q: q.value.trim(), page: 0 }); box.hidden = true; q.value = ''; });
  document.addEventListener('click', (e) => { if (!(e.target instanceof Element) || !e.target.closest('.find')) box.hidden = true; });
};

/* ---------- overview ---------- */
/* the first year in a date or a lifespan ("c. 1850 – 1900", "d. 912"): medieval years count */
function firstYear(p: { born?: { d?: string }; years?: string }): number { return yearIn(p.born && p.born.d) ?? yearIn(p.years) ?? 0; }
/** The numbers on Home, counted from the starting person. */
interface HomeNumbers {
  /* the headline, as Tree gives it (A.ancestry): proven ancestors and their generations; leads never add to it */
  ancestors: number;
  generations: number;
  /* how many more are unproven leads: said apart, and smaller */
  leads: number;
  /* the earliest birth year among the proven ancestors */
  earliest: number;
  living: number;
  pictures: number;
}
/* Home is always the signed-in member's own tree (the build's default person in the read-only build, or for a
   member with no person of their own), whoever the other pages are starting from. */
function homePerson(): LightPerson | null {
  const mine = st.api && st.user && st.user.personId ? P(st.user.personId) : undefined;
  return mine || (st.ROOTS[0] ? P(st.ROOTS[0]) : undefined) || A.start();
}
function homeIsMe(p: LightPerson): boolean { return !!(st.api && st.user && st.user.personId === p.id); }
/* what someone is to the person on Home, in words ("your grandfather", "Tess’s grandfather"): the starting
   person's own wording when Home is theirs, else the same words counted from Home's person */
function homeRel(id: string, p: LightPerson): string {
  const s0 = A.start();
  if (s0 && s0.id === p.id) return A.rel(id);
  const w = A.relBetween(id, p.id);
  return w ? (homeIsMe(p) ? 'your ' : A.firstName(p) + '’s ') + w : '';
}
/* the proven ancestors, the way the Tree counts them (A.ancestry), for a person who is not the starting person:
   up proven links (two parents at most), not counting anyone graded a lead or rejected, or reached only through a
   possible parent; and how many more an unproven lead adds */
function ancestryOf(id: string): { proven: string[]; generations: number; leads: number } {
  const walk = (leads: boolean): Map<string, number> => {
    const gen = new Map<string, number>([[id, 0]]);
    let front = [id];
    while (front.length) {
      const next: string[] = [];
      front.forEach((x) => { const q = P(x); if (!q) return; (leads && q.leadParents ? q.parents.concat(q.leadParents).slice(0, 2) : q.parents).forEach((pid) => { if (P(pid) && !gen.has(pid)) { gen.set(pid, (gen.get(x) || 0) + 1); next.push(pid); } }); });
      front = next;
    }
    gen.delete(id);
    return gen;
  };
  const sure = walk(false), proven: string[] = [];
  let generations = 0;
  sure.forEach((g, x) => { const q = P(x)!; if (q.possible || q.status === 'lead' || q.status === 'rejected') return; proven.push(x); generations = Math.max(generations, g); });
  const kept = new Set(proven);
  let leads = 0;
  walk(true).forEach((_, x) => { if (!kept.has(x)) leads++; });
  return { proven, generations, leads };
}
function homeNumbers(p: LightPerson): HomeNumbers {
  const s0 = A.start(), same = !!s0 && s0.id === p.id, startId = p.id;
  const anc = same ? A.ancestry() : null, other = same ? null : ancestryOf(p.id);
  const proven = anc ? anc.proven.map((a) => a.id) : other!.proven;
  let earliest = 0;
  proven.forEach((id) => { const q = P(id), y = q ? firstYear(q) : 0; if (y && (!earliest || y < earliest)) earliest = y; });
  /* a relative: anyone the record ties to Home's person, by blood or by marriage */
  const kin: Record<string, 1> = {};
  let living = 0;
  kin[startId] = 1;
  st.index.forEach((q) => { if (q.id === startId || !(same ? A.rel(q.id) : A.relBetween(q.id, startId))) return; kin[q.id] = 1; if (q.living) living++; });
  const pictures = st.media.filter((m) => !m.hidden && (m.people || []).some((id) => kin[id])).length;
  return anc ? { ancestors: anc.ancestors, generations: anc.generations, leads: anc.leads, earliest, living, pictures } : { ancestors: proven.length, generations: other!.generations, leads: other!.leads, earliest, living, pictures };
}
v.home = (seq) => {
  const p = homePerson();
  if (!p) { show('<div class="wrap"><div class="page-h"><h1>' + esc(u.shortName()) + '</h1><p>No one is at the centre of the record yet.</p></div></div>'); u.title(''); return; }
  const own = homeIsMe(p), n = homeNumbers(p), first = A.firstName(p), num = (x: number): string => x.toLocaleString('en-US');
  const whose = own ? 'your' : first + '’s';
  const stats: [string, string][] = [];
  if (n.ancestors) stats.push([num(n.ancestors), n.ancestors === 1 ? 'ancestor found' : 'ancestors found'], [num(n.generations), n.generations === 1 ? 'generation' : 'generations']);
  if (n.earliest) stats.push([String(n.earliest), 'earliest ancestor, about']);
  if (n.living) stats.push([num(n.living), n.living === 1 ? 'living relative' : 'living relatives']);
  /* the pictures that name the starting person or a relative: fewer than Photos, which shows every picture of the record */
  if (n.pictures) stats.push([num(n.pictures), (n.pictures === 1 ? 'picture of ' : 'pictures of ') + esc(whose) + ' family']);
  const lede = n.ancestors
    ? (own ? 'Everyone you come from' : 'Everyone ' + esc(first) + ' comes from') + ', as far back as the records go: ' + num(n.ancestors) + ' ' + (n.ancestors === 1 ? 'ancestor' : 'ancestors') + ' across ' + num(n.generations) + ' ' + (n.generations === 1 ? 'generation' : 'generations') +
      ' on the evidence' + (n.earliest ? ', back to about ' + n.earliest : '') + '.'
    : 'No ancestors are on record for ' + (own ? 'you' : esc(first)) + ' yet. Look through the whole family on the People page.';
  const cards: [string, string, string][] = [
    ['#tree', 'See the tree', (own ? 'Your' : esc(first) + '’s') + ' parents, grandparents and everyone before them.'],
    ['#people', 'Find a person', 'Search ' + (st.meta.people ? num(Number(st.meta.people)) + ' people' : 'everyone') + ' by name or by place.'],
    ['#times', 'Places and times', 'Where the family lived, and when.'],
    ['#stories', 'Stories', st.stories.length ? 'The family history, told in ' + (st.stories.length === 1 ? 'one chapter' : st.stories.length + ' chapters') + '.' : 'The family history, told branch by branch.'],
    ['#photos', 'Photos', 'Portraits, places and papers.'],
  ];
  show('<div class="wrap home">' +
    '<section class="home-hero home-compact ' + sideClass(p) + '"><p class="eyebrow">' + esc(u.shortName()) + '</p>' +
    '<div class="home-who"><a class="home-face" href="#p-' + esc(p.id) + '" aria-label="Open the profile of ' + esc(p.name) + '">' + avatar(p) + '</a>' +
    '<div class="home-name"><h1>' + esc(p.name) + '</h1><p class="home-years">' + esc([u.when(p), own ? 'This is you' : ''].filter(Boolean).join(' · ')) + '</p></div></div>' +
    '<p class="hero-lede">' + lede + (n.leads ? '<span class="home-leads">' + leadsSaid(n.leads) + ': the tree can show ' + (n.leads === 1 ? 'it' : 'them') + ', dashed. <a class="home-tree-link" href="#tree">Open the full tree</a></span>' : ' <a class="home-tree-link" href="#tree">Open the full tree</a>') + '</p>' +
    '</section>' + homeTreeStage(p, own) +
    /* the numbers follow the tree they count */
    (stats.length ? '<dl class="home-stats home-stats-after" aria-label="In numbers, for ' + esc(whose) + ' family">' + stats.map((x) => '<div><dt>' + x[1] + '</dt><dd>' + esc(x[0]) + '</dd></div>').join('') + '</dl>' : '') +
    '<nav class="home-cards" aria-label="Where to go">' + cards.map((c) => '<a class="home-card" href="' + c[0] + '"><b>' + c[1] + '</b><span>' + c[2] + '</span></a>').join('') + '</nav></div>');
  mountHomeTree(p, own, seq);
  u.title('');
};
function main(): HTMLElement { return u.main; }

/* ---------- the tree on Home: the starting person's ancestry grown in 3D (tree3d.ts, loaded on demand) ---------- */
type Tree3dModule = typeof import('./tree3d.ts');
let tree3dLib: Tree3dModule | null = null, homeTree: { stage: HTMLElement; tree: { destroy(): void } } | null = null;
function dropHomeTree(): void { if (homeTree) { homeTree.tree.destroy(); homeTree = null; } }
nav.onChange(() => { setTimeout(() => { if (homeTree && !document.contains(homeTree.stage)) dropHomeTree(); }, 0); });
/* how many generations the tree draws: five where the stage is phone-narrow, six where there is room for them */
function homeGens(): number { return Math.min(document.documentElement.clientWidth, window.innerWidth || 9999) < 600 ? 5 : 6; }
function genWord(g: number): string { return g === 1 ? 'Parents' : g === 2 ? 'Grandparents' : g === 3 ? 'Great-grandparents' : (g - 2) + (g - 2 === 2 ? 'nd' : g - 2 === 3 ? 'rd' : 'th') + ' great-grandparents'; }
function homeTreeStage(p: LightPerson, own: boolean): string {
  const first = A.firstName(p);
  return '<section class="t3" aria-labelledby="t3-cap">' +
    '<div class="t3-stage" id="t3-stage"><canvas id="t3-canvas" aria-hidden="true"></canvas>' +
    '<div class="t3-cap" id="t3-cap"><span class="t3-eyebrow">' + (own ? 'Your family tree' : 'The family tree of') + '</span><b>' + esc(p.name) + '</b></div>' +
    '<div class="t3-tip" id="t3-tip" hidden aria-hidden="true"></div>' +
    '<nav class="t3-list" id="t3-list" aria-label="' + esc((own ? 'Your' : first + '’s') + ' family on the tree, generation by generation') + '"><p class="note">Growing the tree…</p></nav></div>' +
    '</section>';
}
/* The grove: the home person's descendants by proven links (the index's own children lists), each graded confirmed
   (the rule the ancestors follow), four generations down at most. A descendant's partner is the other parent of
   their children, else a husband or wife on record, and is shown only when graded confirmed (a partner who is
   not, or who is no more than a name, is left out: the descendant then stands alone). */
type Tree3dDesc = import('./tree3d.ts').DescIn;
type GroveFamily = import('./tree3d.ts').GroveFamily;
function homeFamily(p: LightPerson, depth: number): Tree3dDesc[] {
  const ok = (q: LightPerson | undefined): q is LightPerson => !!q && q.status === 'confirmed' && !q.possible;
  const kidsOf = (id: string): LightPerson[] => (st.KIDS[id] || []).map(P).filter(ok).sort(byBirth);
  const seen = new Set<string>([p.id]);
  const one = (q: LightPerson, level: number): Tree3dDesc => {
    seen.add(q.id);
    const kids = level < depth ? kidsOf(q.id).filter((k) => !seen.has(k.id)) : [];
    const co = new Map<string, number>();
    kids.forEach((k) => { (k.parents || []).forEach((x) => { if (x !== q.id) co.set(x, (co.get(x) || 0) + 1); }); });
    const byKids = [...co.entries()].sort((a, c) => c[1] - a[1]).map((e) => P(e[0])).find(ok);
    const mate = byKids || (q.spouses || []).map((x) => P(x.id)).find(ok);
    const partner = mate && !seen.has(mate.id) ? { id: mate.id, name: mate.name, years: u.when(mate), rel: homeRel(mate.id, p) } : undefined;
    if (partner) seen.add(partner.id);
    return { id: q.id, name: q.name, years: u.when(q), born: firstYear(q), rel: homeRel(q.id, p), partner, kids: kids.filter((k) => !seen.has(k.id)).map((k) => one(k, level + 1)) };
  };
  return kidsOf(p.id).slice(0, 16).map((k) => one(k, 1));
}
function mountHomeTree(p: LightPerson, own: boolean, seq: number): void {
  dropHomeTree();
  const stage = u.$('t3-stage');
  if (!stage) return;
  /* the chunk arrives later: by then the reader may have gone (or come back to a new Home) */
  const go = (lib: Tree3dModule): void => {
    if (!A.current(seq) || !document.contains(stage) || homeTree) return;
    const maxGen = homeGens(), wide = maxGen >= 6;
    /* the confirmed line only: proven links, to parents graded confirmed; it stops at the first who is not */
    const line = lib.confirmedAncestors(p.id, (id) => P(id));
    const ancestors = line.map((a) => { const q = P(a.id)!; return { id: a.id, name: q.name, years: u.when(q), ahn: a.ahn, rel: lib.genOf(a.ahn) <= maxGen ? homeRel(a.id, p) : '' }; });
    const family = homeFamily(p, 4);
    const model = lib.buildTree({ root: { id: p.id, name: p.name, years: u.when(p), rel: own ? 'you' : '' }, ancestors, family, wide, maxGen });
    /* the text alternative, and what Tab walks through: the same people, generation by generation, each a link; then the families */
    const byGen = new Map<number, typeof model.nodes>();
    model.nodes.forEach((x) => { if (x.kind !== 'anc') return; const l = byGen.get(x.gen) || []; l.push(x); byGen.set(x.gen, l); });
    const gens = [...byGen.keys()].sort((a, c) => a - c);
    const said = (x: (typeof model.nodes)[number]): string => [x.name, x.years, x.rel, x.more ? x.more.toLocaleString('en-US') + ' more confirmed ' + (x.more === 1 ? 'ancestor' : 'ancestors') + ' beyond, on the full tree' : ''].filter(Boolean).join(', ');
    const named = new Map(model.nodes.map((x) => [x.id, x] as [string, (typeof model.nodes)[number]]));
    const link = (id: string): string => { const x = named.get(id); return x ? '<a href="#p-' + esc(x.id) + '" data-t3="' + esc(x.id) + '">' + esc([x.name, x.years, x.rel].filter(Boolean).join(', ')) + '</a>' : ''; };
    const g = model.grove, alone = g ? g.acorns.filter((a) => a.family < 0).map((a) => a.id) : [];
    const famLine = (f: GroveFamily): string => link(f.person.id) + (f.partner ? ' and ' + link(f.partner.id) : '') + (f.families.length || f.acorns.length ? '; their children: ' + f.families.map((j) => g!.families[j].person.id).concat(f.acorns).map(link).join('; ') : '');
    const families = g ? alone.map((id) => '<li>' + link(id) + '</li>').join('') + g.families.map((f) => '<li>' + famLine(f) + '</li>').join('') + (g.more ? '<li><a href="#tree">' + esc('and ' + g.more + (g.more === 1 ? ' more family' : ' more families') + ', on the full tree') + '</a></li>' : '') : '';
    const list = u.el('t3-list');
    list.innerHTML = '<ol><li><a href="#p-' + esc(p.id) + '" data-t3="' + esc(p.id) + '">' + esc([p.name, own ? 'you' : '', 'the trunk'].filter(Boolean).join(', ')) + '</a></li>' +
      gens.map((g) => '<li><span>' + genWord(g) + '</span><ul>' + byGen.get(g)!.map((x) => '<li><a href="#p-' + esc(x.id) + '" data-t3="' + esc(x.id) + '">' + esc(said(x)) + '</a></li>').join('') + '</ul></li>').join('') +
      (families ? '<li><span>Children and their families</span><ul>' + families + '</ul></li>' : '') + '</ol>';
    const tip = u.el('t3-tip'), canvas = u.el('t3-canvas', HTMLCanvasElement);
    const place = (at: { x: number; y: number }): void => { tip.style.left = Math.round(Math.max(90, Math.min(stage.clientWidth - 90, at.x))) + 'px'; tip.style.top = Math.round(at.y) + 'px'; };
    const tree = lib.createTree3d({
      stage, canvas, model, reduced: u.reduced,
      onPick: (id) => { nav.go(id === '__more__' ? 'tree' : 'p-' + id); },
      onHover: (x, at) => {
        if (!x || !at) { tip.hidden = true; return; }
        tip.innerHTML = x.kind === 'more'
          ? '<b>' + esc(x.name.charAt(0).toUpperCase() + x.name.slice(1)) + '</b><span>On the full tree</span>'
          : '<b>' + esc(x.name) + '</b>' + (x.years ? '<span>' + esc(x.years) + '</span>' : '') + (x.rel ? '<span>' + esc(x.rel.charAt(0).toUpperCase() + x.rel.slice(1)) + '</span>' : '') +
            (x.more ? '<span class="t3-more">' + x.more.toLocaleString('en-US') + ' more confirmed ' + (x.more === 1 ? 'ancestor' : 'ancestors') + ' beyond this twig</span>' : '');
        tip.hidden = false; place(at);
      },
      onTrack: place,
      reserveTop: () => { const cap = u.$('t3-cap'); return cap ? cap.offsetTop + cap.offsetHeight : 0; },
    });
    homeTree = { stage, tree };
    list.addEventListener('focusin', (e) => { const a = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[data-t3]') : null; if (a) tree.focus(a.dataset.t3 || null); });
    list.addEventListener('focusout', (e) => { if (!(e.relatedTarget instanceof Node) || !list.contains(e.relatedTarget)) tree.focus(null); });
  };
  /* the stage shows the loading indicator over its empty canvas until the tree is grown */
  const stop = u.wait(stage, 'Growing the tree…', { over: true });
  if (tree3dLib) { const lib = tree3dLib; stop().then(() => { go(lib); }); }
  else import('./tree3d.ts').then((m) => stop().then(() => { tree3dLib = m; go(m); }), () => stop().then(() => { reloadIfUpdated(); const l = u.$('t3-list'); if (l) l.innerHTML = '<p class="note">The tree could not be drawn here. <a href="#tree">Open the full tree</a>.</p>'; }));
}
/* ---------- person (full record loaded on demand) ---------- */
function facts(p: Person, fieldMark?: (field: string) => string): string {
  /* label, value, and 1 when the value is already HTML */
  const rows: [string, string | undefined, 1?, string?][] = [];
  /* the sources cited for the birth itself, set on the site (and "Family statement" when only the family said it); the
     fourth part is the fact's key, which the editor (profile-edit.ts) puts its button beside */
  if (p.born) rows.push(fieldMark && fieldMark('born') ? ['Born', esc([p.born.d, p.born.p].filter(Boolean).join(', ')) + fieldMark('born'), 1, 'born'] : ['Born', [p.born.d, p.born.p].filter(Boolean).join(', '), undefined, 'born']);
  if (p.died) rows.push(['Died', [p.died.d, p.died.p].filter(Boolean).join(', '), undefined, 'died']);
  if (p.buried && (p.buried.p || p.buried.u)) rows.push(['Buried', u.safeUrl(p.buried.u) ? '<a href="' + esc(p.buried.u) + '" target="_blank" rel="noopener">' + esc(p.buried.p || 'Burial record') + '</a>' : esc(p.buried.p), 1, 'buried']);
  if (p.lived) rows.push(['Lived', p.lived, undefined, 'lived']);
  (p.spouses || []).forEach((s) => { const q = P(s.id); if (s.m && q) rows.push(['Married', '<a href="#p-' + esc(s.id) + '">' + esc(q.name) + '</a>, ' + esc(s.m), 1, 'married:' + s.id]); });
  if (p.evidence) rows.push(['Evidence', p.evidence, undefined, 'evidence']);
  return rows.length ? '<dl class="facts">' + rows.map((r) => '<dt' + (r[3] ? ' data-fact="' + r[3] + '"' : '') + '>' + r[0] + '</dt><dd' + (r[3] ? ' data-fact-v="' + r[3] + '"' : '') + '>' + (r[2] ? r[1] : esc(r[1])) + '</dd>').join('') + '</dl>' : '';
}
/* The saved copy of a source. Online, each kind that exists opens through the API ("Text", "As saved", "PDF",
   the downloaded Internet Archive capture); a source with a link and no copy says "Link only" so the gaps show.
   The static site is published without the archive, so it only says that a copy is kept. */
const COPY_LABEL: Record<CopyKind, [string, string]> = { text: ['Text', 'the readable text'], file: ['As saved', 'the page as it was saved'], pdf: ['PDF', 'a PDF of the page'], wayback: ['Archived capture', 'the Internet Archive’s capture, as saved'] };
/* the order the marks are shown in */
const COPY_KINDS: CopyKind[] = ['text', 'file', 'pdf', 'wayback'];
function copyBits(s: Source, quiet?: boolean): string {
  const copy = st.api && Array.isArray(s.copy) ? s.copy : [], kinds = COPY_KINDS.filter((k) => copy.indexOf(k) >= 0);
  let out = '';
  if (kinds.length) out = '<span class="copies"><span class="copies-l">Saved copy</span>' + kinds.map((k) => '<a class="badge copy" href="' + esc(store.copyHref(s.n, k)) + '" target="_blank" rel="noopener" data-copy aria-label="Saved copy of source ' + esc(s.n) + ': ' + esc(COPY_LABEL[k][1]) + '">' + COPY_LABEL[k][0] + '</a>').join('') + '</span>';
  else if (s.kept) out = '<span class="badge kept">Copy kept</span>';
  else if (!quiet && st.api && u.safeUrl(s.url)) out = '<span class="badge gap">Link only</span>';
  return out + (u.safeUrl(s.wb) ? ' <a class="badge" href="' + esc(s.wb) + '" target="_blank" rel="noopener">Internet Archive copy</a>' : '');
}
/* how far the check of a source went: [class, words] */
const CHECKED: Record<string, [string, string]> = { statement: ['statement', 'In their own words'], opened: ['opened', 'Read in full'], snippet: ['', 'Search excerpt'], unreachable: ['', 'Link not reachable'], 'offline-citation': ['', 'Print citation'], earlier: ['', 'From the first tree'] };
/* noId: the same source may be listed several times on one page (service entries): only a profile's own list is a link target */
function srcItem(s: Source, withPeople?: string, noId?: boolean, rests?: boolean): string {
  const badge: [string, string | undefined] = (s.checked && CHECKED[s.checked]) || ['', s.checked];
  const url = u.safeUrl(s.url);
  return '<li' + (noId ? '' : ' id="src-' + esc(s.n) + '"') + '><span class="n">' + esc(s.n) + '</span><div><span class="t">' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(s.title) + '</a>' : esc(s.title)) + '</span>' + (badge[1] ? '<span class="badge ' + badge[0] + '">' + esc(badge[1]) + '</span>' : '') + (s.dead ? '<span class="badge">Link has since gone</span>' : '') + copyBits(s) +
    (s.quote ? '<q>' + esc(s.quote) + '</q>' : '') + (s.says ? '<span class="s">' + esc(s.says) + '</span>' : '') + (withPeople || '') + (!noId && filesOn() ? v.filesBox([s.n], 'of source ' + s.n, false, rests) : '') + '</div></li>';
}
v.srcItem = srcItem;
v.srcCopies = (s) => (s.dead ? '<span class="badge">Link has since gone</span>' : '') + copyBits(s, true);
/* api mode, with life.ts loaded: a profile's life over time and the sources of its family links, and the files
   of a source under it (asked for when they are opened). The static site has none of the three. */
function lifeOn(): boolean { return st.api && typeof v.life === 'function' && typeof v.linkEvidence === 'function'; }
function filesOn(): boolean { return st.api && typeof v.filesBox === 'function'; }
/* a source number on a profile goes to that source in the profile's own list (the life view's and the family
   links' numbers arrive after the page is drawn, so the list is not wired link by link) */
u.main.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a.cite[data-src]') : null;
  if (!(a instanceof HTMLAnchorElement)) return;
  /* on a phone's page the list is folded away at the foot: the number opens it, and there is a way back */
  if (phone() && a.closest('article.person')) {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); followSource(a, Number(a.dataset.src)); return;
  }
  e.preventDefault();
  const t = u.$('src-' + a.dataset.src);
  const to = (x: HTMLElement): void => { x.scrollIntoView({ block: 'center', behavior: u.reduced() ? 'auto' : 'smooth' }); x.style.background = 'var(--acorn-wash)'; setTimeout(() => { x.style.background = ''; }, 1600); };
  if (t) to(t);
});
/* A saved copy opens as a plain link in a new tab, which only works while the hour-long session cookie is
   good. After a long read, renew the session first and then open the copy in the tab the click opened. */
u.main.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[data-copy]') : null;
  if (!(a instanceof HTMLAnchorElement) || !st.api || store.idle() < 45 * 60 * 1000) return;
  e.preventDefault();
  const w = window.open('', '_blank');
  if (w) w.opener = null;
  store.me().then(() => { if (w) w.location.replace(a.href); else location.assign(a.href); }, () => { if (w) w.close(); });
});
/* an older answer carried the scope on the person itself */
function isScope(x: unknown): x is ResearchScope { return typeof x === 'object' && x !== null && 'open' in x && typeof x.open === 'boolean'; }
v.person = (id, seq, edit) => {
  const lp = P(id);
  /* the profile's own shape (portrait, name, text, family) waits in the page until the record is here */
  const words = lp ? 'Opening the record for ' + lp.name + '…' : 'Opening the record…';
  /* on a phone the family stands above the story: its sources are waited for a moment, so that nothing moves under a reader */
  const links = lp && phone() && lifeOn() ? v.linksAhead(id) : null;
  const all = links ? record(id).then((r) => Promise.race([links, new Promise<void>((go) => { setTimeout(go, 800); })]).then(() => r)) : record(id);
  /* the names, rival values and other ties come with the answer in api mode (records.ts shows them) */
  u.whileLoading(u.main, words, all, { shape: 'profile' }).then((r) => { if (A.current(seq)) { drawPerson(r, seq, !!edit); } },
    (e: StoreError) => { if (!A.current(seq)) return; if (e.status === 404) notInRecord(id, e); else u.problem('This profile could not be opened', e, () => { A.route(); }); });
};
/* the record, and what its life story points at (life-story.ts) */
function record(id: string): Promise<PersonDetail> { return store.person(id).then((r) => v.lifeStory.ready(r).then(() => r)); }
type DrawAgain = Awaited<ReturnType<typeof v.lifeAgain>>;
function drawPerson(r: PersonDetail, seq: number, edit: boolean, again?: DrawAgain): void {
  renderPerson(r.person, r.sources || [], r.media || [], r.research || ('research' in r.person && isScope(r.person.research) ? r.person.research : null), r.service || [], r.visit || [], r.actions || [], r.wall || null, seq, st.api ? extrasOf(r) : null, st.api ? ownOf(r) : null, edit, again);
}
/* in editing, after a save: the record, the life and the links read again, and what changed drawn where it stands, all
   at once (`before` runs just ahead of it: the editor takes its pencils off) */
function redrawPerson(id: string, seq: number, before: () => void): Promise<void> {
  return Promise.all([record(id), lifeOn() ? v.lifeAgain(id) : (): void => undefined]).then(([r, again]) => {
    if (!A.current(seq)) return;
    before();
    drawPerson(r, seq, true, again);
  });
}
/* nobody has this address: a name corrected since the link was made, say. The words of the address are in a search box. */
function notInRecord(word: string, e: StoreError): void {
  u.problem('Not in the record', e, null);
  const words = slugSearch(word), box = u.main.querySelector('.wrap');
  if (!box) return;
  box.insertAdjacentHTML('beforeend', '<form class="form nf-find" id="nf-find" role="search"><div class="field"><label for="nf-q">Look for them by name</label><input id="nf-q" type="search" value="' + esc(words) + '" autocomplete="off"></div><button class="btn" type="submit">Search the people</button></form>');
  u.el('nf-find').addEventListener('submit', (ev) => {
    ev.preventDefault();
    st.pf = Object.assign(st.pf || {}, { q: u.el('nf-q', HTMLInputElement).value.trim(), page: 0 });
    nav.go('people');
  });
}
/* api mode: is this person open for suggestions? (research-line.ts) */
v.researchLine = (r) => researchLineHtml(r, esc);
/* how each person of the small tree is shown: `here`, whose page it is; `start`, whom it counts from */
function tieLook(tie: Tie, here: string, start: LightPerson): Look {
  const own = A.startIsMe();
  return {
    face(id) {
      /* everyone in the tie is in the people index */
      const q = st.P[id], you = own && id === start.id;
      /* in two narrow branches a starting person who is not the member goes by their first name */
      const name = you ? 'You' : id === start.id && tie.arms.length > 1 ? A.firstName(q) : q.name;
      return { name, first: you ? 'you' : A.firstName(q), sub: u.when(q) || (you ? '' : u.relOf(q)), side: sideClass(q), sex: q.sex, here: id === here };
    },
    wed: (a, b) => ((st.P[a].unions || []).some((x) => x.id === b && x.kind === 'partnership') ? 'partners' : 'married'),
  };
}
/* a step-parent, or a parent's other husband or wife, as the profile lists them */
interface StepLine {
  q: LightPerson;
  kind: string | undefined;
  sub: string;
}
function renderPerson(p: Person, srcs: Source[], media: Media[], research: ResearchScope | null, service: ServiceEntry[], visit: VisitEntry[], actions: ActionBrief[], wall: PersonWall | null, shown: number, extras: PersonExtras | null, own: PersonOwn | null, askedEdit: boolean, again?: DrawAgain): void {
  const S: Record<number, Source> = {}; srcs.forEach((s) => { S[s.n] = s; });
  /* "Edit my profile": the member's own page only, online (profile-edit.ts); another page's edit address shows the page, and says why */
  const ownPage = st.api && !!st.user && st.user.personId === p.id;
  /* someone else's page: a member whose link an administrator confirmed suggests changes in the same edit mode (each is agreed by the person, a parent or an administrator) */
  const canSuggest = st.api && !!st.user && !ownPage && !st.user.isAdmin && st.user.linkStatus === 'confirmed' && !!st.user.personId;
  /* an administrator edits anyone's page in the same edit mode: the change applies at once, into the change log */
  const canAdmin = st.api && !!st.user && !ownPage && st.user.isAdmin;
  const edit = askedEdit && (ownPage || canSuggest || canAdmin);
  if (askedEdit && !edit) nav.set('p-' + p.id);
  const editWord = ownPage ? 'Edit my profile' : canSuggest ? 'Suggest changes' : canAdmin ? 'Edit this page' : '';
  /* the sources cited for one field (born…) are not in the answer's list: they are fetched after the page is drawn */
  const fieldNums = own ? Object.keys(own.fieldSources).reduce((a: number[], k) => a.concat(own.fieldSources[k]), []) : [];
  const fieldCites = (field: string): string => { const l = own ? own.fieldSources[field] || [] : []; return l.map((n) => '<a class="cite" href="#src-' + esc(n) + '" data-src="' + esc(n) + '" aria-label="Source ' + esc(n) + '">' + esc(n) + '</a>').join('') + (l.length ? '<span class="pe-fs" data-fs="' + esc(l.join(' ')) + '" hidden>Family statement</span>' : ''); };
  function cites(arr?: number[]): string { return (arr || []).filter((n) => S[n]).map((n) => '<a class="cite" href="#src-' + esc(n) + '" data-src="' + esc(n) + '" aria-label="Source ' + esc(n) + '">' + esc(n) + '</a>').join(''); }
  const parents = (p.parents || []).map(P).filter(known), kids = (st.KIDS[p.id] || []).map(P).filter(known).sort(byBirth);
  /* brothers and sisters split three ways: same two parents, one parent in common (half), or a step-parent's child (step) */
  const sibSeen: Record<string, 1> = {}, sibs: LightPerson[] = [], halfSibs: LightPerson[] = [], stepSibs: LightPerson[] = [], mine = p.parents || [];
  mine.forEach((pid) => { (st.KIDS[pid] || []).forEach((k) => {
    if (k === p.id || sibSeen[k]) return; sibSeen[k] = 1; const q = P(k); if (!q) return;
    const theirs = q.parents || [], shared = mine.filter((x) => theirs.indexOf(x) >= 0).length;
    (shared < Math.max(mine.length, theirs.length) && mine.length === 2 && theirs.length === 2 ? halfSibs : sibs).push(q);
  }); });
  /* a step link of its own (one added on the site) comes through no marriage: it has a card like any other link */
  const stepParents: StepLine[] = [], ownStep: Record<string, 1> = {};
  (p.steps || []).forEach((x) => { const q = P(x.id), via = x.via ? P(x.via) : undefined; if (!q) return;
    if (!x.via) { ownStep[q.id] = 1; stepParents.push({ q, kind: x.kind, sub: q.sex === 'F' ? 'Stepmother' : q.sex === 'M' ? 'Stepfather' : 'Step-parent' }); return; }
    if (!via) return;
    const whose = via.sex === 'F' ? 'mother' : via.sex === 'M' ? 'father' : 'parent', spouseWord = q.sex === 'F' ? 'wife' : q.sex === 'M' ? 'husband' : 'spouse';
    stepParents.push({ q, kind: x.kind, sub: x.kind === 'step' ? (q.sex === 'F' ? 'Stepmother' : q.sex === 'M' ? 'Stepfather' : 'Step-parent') + ' · married ' + via.name.split(' ')[0] : (whose.charAt(0).toUpperCase() + whose.slice(1)) + '’s ' + (x.kind === 'earlier' ? 'earlier ' : 'other ') + spouseWord }); });
  stepParents.forEach((sp) => { if (sp.kind === 'earlier') return; (st.KIDS[sp.q.id] || []).forEach((k) => { const q = P(k); if (!q || k === p.id || sibSeen[k]) return; sibSeen[k] = 1; stepSibs.push(q); }); });
  const stepKids: LightPerson[] = [], kidSeen: Record<string, 1> = {}; (st.KIDS[p.id] || []).forEach((k) => { kidSeen[k] = 1; });
  (p.spouses || []).forEach((sx) => { (st.KIDS[sx.id] || []).forEach((k) => { const q = P(k); if (!q || kidSeen[k]) return; kidSeen[k] = 1; const mark = (q.steps || []).filter((y) => y.id === p.id)[0]; if (!mark || mark.kind !== 'earlier') stepKids.push(q); }); });
  Object.keys(st.P).forEach((k) => { const q = st.P[k]; if (kidSeen[k] || !(q.steps || []).some((y) => y.id === p.id && !y.via)) return; kidSeen[k] = 1; ownStep[k] = 1; stepKids.push(q); });
  [sibs, halfSibs, stepSibs, stepKids].forEach((a) => { a.sort(byBirth); });
  const startP = A.start(), isStart = !!startP && startP.id === p.id;
  /* what this person is to the starting person: "Your great-grandfather", "Tess’s great-aunt" */
  const relWords = A.rel(p.id), relLine = isStart ? (A.startIsMe() ? 'This is you' : 'The tree starts here') : relWords ? relWords.charAt(0).toUpperCase() + relWords.slice(1) : '';
  const ahn = (A.ancestors().find((a) => a.id === p.id) || { ahn: 0 }).ahn;
  const portrait = media.find((m) => m.avatarFor === p.id);
  /* "Born 1961, Millbrook" / "Born … · Died …": the same line for everyone. "Living" alone only when nothing is known of the birth. */
  const bornText = p.born ? [p.born.d, p.born.p].filter(Boolean).join(', ') : '', diedText = p.died ? [p.died.d, p.died.p].filter(Boolean).join(', ') : '';
  const expected = /^expected\b/i.test(bornText || p.years || '');
  const lifeWords = u.whenWords(p);
  /* a baby's expected date may be said by the years alone, with only a place recorded for the birth */
  const due = !(p.born && p.born.d) && /^expected\b/i.test(p.years || '') ? [p.years!.charAt(0).toUpperCase() + p.years!.slice(1), bornText].filter(Boolean).join(', ') : '';
  const dates = [due || (bornText ? (expected ? bornText : 'Born ' + bornText) : (p.living ? lifeWords.charAt(0).toUpperCase() + lifeWords.slice(1) : '')), p.died && diedText ? 'Died ' + diedText : ''].filter(Boolean).join(' · ') || p.years;
  const cited = (p.src || []).map((n) => S[n]).filter(known);
  /* who they were at birth, where that is another name: one quiet line under the name, which says the surname at
     birth, so the tag for the surname is left off then */
  const born = bornWords(p.nameAtBirth, p.birthSurname);
  srcs.forEach((s) => { if (cited.indexOf(s) < 0) cited.push(s); });
  /* link: the list is one side of a family link (life.ts writes the sources cited for each link under its chip) */
  const withLinks = lifeOn();
  const fam = (label: string, list: PersonLine[], ghost?: string, link?: 'parent' | 'child' | 'partner', subs?: Record<string, string>): string => (list.length || ghost ? '<p class="fam-label">' + label + '</p>' + list.map((q) => (link && withLinks ? '<div class="fam-link" data-link="' + link + '" data-id="' + esc(q.id) + '">' + chip(q, subs && subs[q.id]) + '<div class="fam-ev"></div></div>' : chip(q, subs && subs[q.id]))).join('') + (ghost || '') : '');
  /* husbands, wives and partners: those of now first, then former ones by date, each saying how it ended */
  const partners = partnerLines(p.id, (p.spouses || []).map((s) => s.id).filter((x) => !!P(x)), p.unions, (x) => P(x));
  const partnerSubs: Record<string, string> = {}; partners.forEach((x) => { if (x.label) partnerSubs[x.id] = x.label; });
  const stepCard = (side: 'parent' | 'child', q: PersonLine, sub?: string): string => (ownStep[q.id] && withLinks ? '<div class="fam-link" data-link="' + side + '" data-id="' + esc(q.id) + '">' + chip(q, sub) + '<div class="fam-ev"></div></div>' : chip(q, sub));
  const more = (which: 'parents' | 'children'): string => (withLinks ? '<div class="fam-more" data-more="' + which + '" hidden></div>' : '');
  /* the record's own timeline: all there is on the static site, and what stands when the life cannot be read */
  const timeline = p.timeline ? '<h2 class="h3">Timeline</h2><ol class="timeline">' + p.timeline.map((t) => '<li><span class="when">' + esc(t.d) + '</span><span class="what">' + esc(t.t) + cites(t.s) + '</span></li>').join('') + '</ol>' : '';
  /* the person's journeys as a short list (journey.ts, both modes). Online the life over time lists each journey
     itself, so the short list stands only on the static site, and online in place of a life that cannot be read:
     never both. */
  const journeys = typeof v.journeysOf === 'function' ? v.journeysOf(p.id) : '';
  const records = st.api && !!extras && typeof v.personRecords === 'function';
  const ghostPar = parents.length < 2 && p.status !== 'rejected' ? '<span class="chip ghost">' + (parents.length ? (parents[0].sex === 'F' ? 'Father' : 'Mother') + ' not yet found' : 'Parents not yet found') + '</span>' : '';
  const leads = (p.leadParents || []).map(P).filter(known);
  const listed = P(p.id), photo = p.photo || (listed ? listed.photo : undefined);
  const who = Object.assign({}, p, { photo });
  /* provided by the photos module, by augmentation, when it is part of the bundle */
  const drawPictures: unknown = Reflect.get(v, 'personPictures'), pictures = typeof drawPictures === 'function';
  /* the row of buttons under the name (no row at all when there is nothing to put in it): the one way to change a
     page, which turns it to editing and back where it stands (setEditing); the tree, on the starting person's page;
     and for a member who cannot change the page (their link not confirmed yet), "Suggest a change", which opens its dialog here */
  const acts = (editWord ? '<a class="btn" href="#edit-' + esc(p.id) + '" id="p-edit" data-w="' + editWord + '">' + editWord + '</a>' : '') +
    (isStart ? '<a class="btn" href="#tree">See the tree</a>' : '') +
    (st.api && !ownPage && !canSuggest && !canAdmin && (!research || research.open) ? '<button type="button" class="btn quiet" id="p-suggest">Suggest a change</button>' : '') + shareButton('person', p.id, p.name);
  const story = v.lifeStory.html(p, S, (p.summary ? '<p class="p-summary" data-fact="summary">' + esc(p.summary) + '</p>' : '') +
    (p.bio ? '<div class="prose" data-fact="bio">' + p.bio.map((x, i) => '<p data-para="' + i + '">' + x + '</p>').join('') + '</div>' : '<p class="note" data-fact="bio-none">No narrative has been written for this person yet.</p>'));
  const head = '<div class="wrap"><article class="person ' + sideClass(p) + '">' +
    (askedEdit && !edit ? '<p class="pe-refused" role="status">' + (st.api && st.user && !st.user.isAdmin && st.user.linkStatus !== 'confirmed' ? 'You can suggest changes to other pages once an administrator has confirmed your place in the tree.' : 'Only ' + esc(A.firstName(p)) + ' or an administrator can change this page.') + '</p>' : '') +
    '<header class="p-head" id="ps-head">' + (portrait ? '<button type="button" class="avatar-btn" aria-label="Enlarge the portrait of ' + esc(p.name) + '">' + avatar(who, 'zoom') + '</button>' : avatar(who)) + '<div class="p-meta"><div class="p-tags">' + (relLine ? '<span class="rel">' + esc(relLine) + '</span>' : '') + '</div>' +
    '<h1 id="p-name" data-fact="header">' + esc(p.name) + '</h1>' + (born ? '<p class="p-born" data-fact="born-name">' + esc(born.charAt(0).toUpperCase() + born.slice(1)) + '</p>' : '') + '<p class="p-dates" data-fact="dates">' + (dates ? esc(dates) : editWord ? '<span class="p-nodates">Dates not recorded</span>' : '') + '</p>' + (!records && p.aka && p.aka.length ? '<p class="p-aka">Also recorded as ' + esc(p.aka.join('; ')) + '</p>' : '') +
    '<div class="p-tags" data-fact="tags">' + pill(p) + (ahn > 1 ? '<button type="button" class="ahn ahn-b" id="p-ahn" aria-expanded="false" aria-controls="p-ahn-note">Ahnentafel № ' + ahn.toLocaleString('en-US') + '</button>' : '') + (p.surnameAtBirth && !p.birthSurname ? '<span class="ahn" data-fact="group"><span class="sr">Surname: </span>' + esc(p.surnameAtBirth) + '</span>' : '') + (p.overlay ? '<span class="ahn">Updated on the site</span>' : '') +
    '</div>' + (ahn > 1 ? '<p class="note ahn-note" id="p-ahn-note" hidden>An Ahnentafel number says where an ancestor stands, counted from ' + (A.startIsMe() ? 'you' : esc(startP ? A.firstName(startP) : 'the starting person')) + ' as № 1: a person’s father has twice their number, and their mother twice their number plus one.</p>' : '') +
    (acts ? '<div class="p-acts">' + acts + '</div>' : '') +
    /* the member's own page: what relatives suggested, waiting for their answer (approvals.ts); kept in both modes */
    (ownPage ? '<p class="pe-prompt" id="pe-prompt" role="status" hidden></p>' : '') +
    (st.api ? v.researchLine(research) : '') + '</div></header>';
  /* the parts of the page: a wide window and a phone have them in different orders, and a phone folds two of them
     (person-parts.ts) */
  const partsOf = (ph: boolean): Parts => ({
    /* About, in the person's (or the family's) own words, above the research's summary */
    about: own && own.about ? '<section class="p-own" id="ps-about" data-fact="about"><h2 class="h3">' + esc(aboutHeading(own.about, A.firstName(p), ownPage)) + '</h2>' + own.about.text.split(/\n{2,}/).map((x) => '<p>' + esc(x).replace(/\n/g, '<br>') + '</p>').join('') + '</section>' : '',
    /* the life story: one block where the answer has a `narrative` (life-story.ts), else the summary and paragraphs */
    story,
    /* the stories this person is in (stories.ts): both modes */
    stories: typeof v.storiesOf === 'function' ? v.storiesOf(p.id) : '',
    record: facts(p) ? '<section id="ps-record"><h2 class="h3">The record</h2>' + facts(p, fieldCites) + '</section>' : '',
    wall: p.wall ? '<div class="wallbox" data-fact="wall"><b>Where the paper runs out</b><span>' + p.wall + '</span></div>' : '',
    help: wall && v.wallBlock ? v.wallBlock(wall, actions) : actions.length && v.actionsBlock ? v.actionsBlock(actions) : '',
    service: service.length && v.serviceBlock ? v.serviceBlock(service, cites) : '',
    life: withLinks ? '<section class="life" id="p-life"><h2 class="h3">A life over time</h2><div class="life-years"></div></section>' : (timeline ? '<section>' + timeline + '</section>' : '') + journeys,
    /* other names, records that disagree, ties to other people, the people a household enslaved (records.ts) */
    records: records ? '<div class="p-records" id="p-records"></div>' : '',
    /* the person's pictures: drawn by the photos module (`v.personPictures`) */
    pictures: pictures ? '<div id="person-pictures"></div>' : '',
    visit: visit.length && v.visitBlock ? v.visitBlock(visit) : '',
    sources: cited.length || st.api ? '<section id="ps-sources"' + (cited.length ? '' : ' hidden') + '>' + folded(ph, 'Sources (<span id="ps-src-n">' + cited.length + '</span>)', '<ol class="srclist" id="ps-srclist">' + cited.map((s) => srcItem(s)).join('') + '</ol>') + '</section>' : '',
    note: p.changes ? '<p class="changes" data-fact="changes"><b>Research note.</b> ' + esc(p.changes) + '</p>' : '',
  });
  const family = '<section class="fam"' + (withLinks ? ' id="p-fam"' : '') + '><h2 class="h3">Family</h2>' + fam('Parents', parents, ghostPar, 'parent') + fam('Possible parents, not proven', leads, undefined, 'parent') + more('parents') + (stepParents.length ? '<p class="fam-label">Step-parents and a parent’s other marriages</p>' + stepParents.map((sp) => stepCard('parent', sp.q, sp.sub)).join('') : '') + fam(partnersHeading(p.unions, (p.spouses || []).length), partners.map((x) => P(x.id)).filter(known), undefined, 'partner', partnerSubs) + fam('Children', kids, undefined, 'child') + more('children') + (stepKids.length ? '<p class="fam-label">Stepchildren</p>' + stepKids.map((q) => stepCard('child', q)).join('') : '') + fam('Brothers and sisters', sibs) + fam('Half-brothers and half-sisters', halfSibs) + fam('Step-brothers and step-sisters', stepSibs) + '</section>';
  /* how they are tied to the starting person, drawn from the people the words above were worked out through; a
     parent, a child or a husband alone needs no drawing */
  const tie = startP ? A.howRelated(p.id) : null;
  const treeOf = (ph: boolean): string => (startP && tie && tiePeople(tie) > 2 ? '<section id="ps-line">' + folded(ph, (ph ? treeTitle : treeHeading)(A.firstName(p), A.startIsMe() ? null : A.firstName(startP), tie.of), tieHtml(tie, tieLook(tie, p.id, startP))) + '</section>' : '');
  const page = (ph: boolean): string => head + pageBody(ph, partsOf(ph), family, treeOf(ph)) + '</article></div>';
  /* a page drawn again keeps the layout it has (the window's change of width moves it: below) */
  const ph = again && drawn ? drawn.phone : phone(), html = page(ph);
  /* again (a change was saved while editing): only the parts that say something else are written anew */
  const had = { pics: u.$('person-pictures'), recs: u.$('p-records') };
  if (again && drawn) patchPage(drawn.html, html); else show(html);
  const names = extras ? JSON.stringify([extras, p.aka, p.born, p.died, p.buried]) : '';
  const sameNames = !!again && !!drawn && drawn.names === names && had.recs === u.$('p-records');
  drawn = { id: p.id, seq: shown, html, names, editing: !!again, phone: ph, page, at: placed(u.el('p-main'), partsOf(ph), ph) };
  v.lifeStory.wire(main(), !again, () => A.current(shown));
  if (!again) sourceArrived();
  const av = once('.avatar-btn'); if (av && portrait) av.addEventListener('click', () => { v.lightbox(media, media.indexOf(portrait)); });
  /* what the number means: said on a tap, not only under a mouse */
  const ahnBtn = once('#p-ahn'), ahnNote = u.$('p-ahn-note');
  if (ahnBtn && ahnNote) ahnBtn.addEventListener('click', () => { ahnNote.hidden = !ahnNote.hidden; ahnBtn.setAttribute('aria-expanded', String(!ahnNote.hidden)); });
  const sug = once('#p-suggest'); if (sug) sug.addEventListener('click', () => {
    freeDialog({ personId: p.id, title: 'Suggest a change', kind: 'correction', opener: sug, note: 'A whole family story has its own page: <a href="#stories-write">Write a story</a>.', done: (words) => {
      const row = sug.parentElement; if (!row) return;
      let said = row.parentElement?.querySelector<HTMLElement>('.pl-sent');
      if (!said) { row.insertAdjacentHTML('afterend', '<p class="pl-sent" role="status"></p>'); said = row.nextElementSibling as HTMLElement; }
      said.textContent = words;
    } });
  });
  /* into editing and back: the page stays as it is, only the address changes (a click with a modifier is the browser's) */
  const into = once('#p-edit');
  if (into) into.addEventListener('click', (e) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); if (drawn && drawn.editing) stopEditing(); else { nav.set('edit-' + p.id, { push: true, state: { peIn: 1 } }); setEditing(true); } });
  const picBox = u.$('person-pictures'); if (picBox && picBox !== had.pics && typeof drawPictures === 'function') drawPictures.call(v, p.id, picBox);
  if (withLinks && again) again(u.$('p-life'), u.$('p-fam'), { person: p, sources: S, cites, seq: shown, fallback: timeline + journeys });
  else if (withLinks) {
    v.life(u.el('p-life'), { person: p, cites, seq: shown, fallback: timeline + journeys });
    v.linkEvidence(u.el('p-fam'), { person: p, sources: S, cites, seq: shown });
  }
  if (records && extras && !sameNames) v.personRecords(u.el('p-records'), { person: p, extras, sources: S, cites, seq: shown });
  if (fieldNums.length) u.main.querySelectorAll<HTMLElement>('[data-fs]').forEach((m) => { m.hidden = !statementOnly((m.dataset.fs || '').split(' ').map(Number), S); });
  if (ownPage && !again) profileApi.waiting(true).then((n) => { const pr = u.$('pe-prompt'); if (!A.current(shown) || !pr || !n) return; pr.innerHTML = esc(promptWords(n)) + ' <a href="#approvals">Look at them</a>'; pr.hidden = false; });
  if (again) editButton(); else if (edit) setEditing(true);
  u.title(p.name);
}
/* an element of the page whose listeners are still to be added (null when it stayed through a redraw and has them) */
function once(sel: string): HTMLElement | null {
  const e = main().querySelector<HTMLElement>(sel);
  if (!e || wired.has(e)) return null;
  wired.add(e); return e;
}
const wired = new WeakSet<Element>();

/* ---------- drawing the page again where it stands ----------
   `was` and `now` are the profile's HTML as it was drawn and as it would be drawn now; the page itself holds more by
   then (the life, the links' sources, the pictures, opened lists). Only the elements that differ between the two are
   touched, so nothing else is drawn again, moves or loses its state. */
const partKey = (e: Element): string => e.id || (e.getAttribute('data-fact') || e.getAttribute('data-fact-v') || e.getAttribute('data-id') || e.getAttribute('data-para') || '') + ' ' + e.tagName + ' ' + (e.classList[0] || '');
const ownText = (e: Element): string => Array.from(e.childNodes).map((n) => (n.nodeType === 3 ? n.nodeValue || '' : '')).join('');
const attrsOf = (e: Element): string => Array.from(e.attributes).map((a) => a.name + '=' + a.value).join('\n');
function patch(live: Element, was: Element, now: Element): void {
  if (was.isEqualNode(now)) return;
  const from = Array.from(was.children), on = Array.from(live.children), to = Array.from(now.children);
  if (attrsOf(was) !== attrsOf(now) || ownText(was) !== ownText(now) || !to.length || from.length !== on.length) { live.replaceWith(document.importNode(now, true)); return; }
  const left = from.map((x, i) => ({ key: partKey(x), was: x, live: on[i] }));
  /* what stands before the next part (the parts keep their order) */
  let next: Element | null = live.firstElementChild;
  for (const n of to) {
    const i = left.findIndex((x) => x.key === partKey(n));
    if (i < 0) { live.insertBefore(document.importNode(n, true), next); continue; }
    left.splice(0, i).forEach((x) => { x.live.remove(); });
    const [part] = left.splice(0, 1);
    next = part.live.nextElementSibling;
    patch(part.live, part.was, n);
  }
  left.forEach((x) => { x.live.remove(); });
}
function patchPage(was: string, now: string): void {
  const at = (h: string): DocumentFragment => { const t = document.createElement('template'); t.innerHTML = h; return t.content; };
  const a = at(was), b = at(now);
  /* the Family panel's own additions (life.ts, the waiting links) take chips away and add some: it is written anew then,
     and filled in the same moment */
  const fam = u.main.querySelector('.p-rail .fam'), famWas = a.querySelector('.p-rail .fam'), famNow = b.querySelector('.p-rail .fam');
  if (fam && famWas && famNow && fam.children.length !== famWas.children.length) { fam.replaceWith(document.importNode(famNow, true)); famWas.replaceWith(famNow.cloneNode(true)); }
  ['#ps-head', '#p-main', '.p-rail'].forEach((sel) => { const l = u.main.querySelector(sel), x = a.querySelector(sel), y = b.querySelector(sel); if (l && x && y) patch(l, x, y); });
}

/* ---------- editing: a state of the page as it stands ----------
   The address says it (`/people/<slug>/edit`); the button in the heading, the bar at the foot of the window and the
   pencils (profile-edit.ts) come and go, and nothing on the page is drawn again or moves. */
let drawn: { id: string; seq: number; html: string; names: string; editing: boolean; phone: boolean; page: (phone: boolean) => string; at: Placed } | null = null;
/* the window went from one layout to the other (a tablet turned): the page as it stands goes with it */
onColumn(() => {
  const art = u.main.querySelector<HTMLElement>('article.person');
  if (!drawn || !art || !A.current(drawn.seq) || drawn.phone === phone()) return;
  drawn.phone = phone(); drawn.html = drawn.page(drawn.phone);
  drawn.at = rearrange(art, drawn.html, drawn.at, drawn.phone);
});
let closeEditor: (() => void) | null = null;
function setEditing(on: boolean): void {
  const art = u.main.querySelector<HTMLElement>('article.person'), head = u.$('ps-head');
  if (!drawn || !art || !head) return;
  drawn.editing = on;
  if (closeEditor) { closeEditor(); closeEditor = null; }
  const bar = u.$('pe-bar'); if (bar) inPlace(() => { bar.remove(); });
  editButton();
  if (!on) return;
  head.insertAdjacentHTML('afterend', '<section class="pe-bar" id="pe-bar" aria-label="Editing this page"><div class="pe-bar-in"><p class="pe-lede" id="pe-lede">Opening the page for editing…</p><p class="pe-toast" id="pe-toast" hidden></p><div class="pe-bar-b">' +
    '<button type="button" class="btn" id="pe-review" hidden>Review</button><button type="button" class="btn quiet" id="pe-waits" hidden></button><button type="button" class="btn" id="pe-add" disabled>Add to this page</button><button type="button" class="btn quiet" id="pe-hist">History</button><button type="button" class="btn quiet" id="pe-done">Done</button></div>' +
    '</div><p class="sr" id="pe-live" aria-live="polite"></p></section>');
  editMode(drawn.id, drawn.seq);
}
/* the button in the heading says where it leads now */
function editButton(): void {
  const b = u.$('p-edit');
  if (b && drawn) { b.textContent = drawn.editing ? 'Done' : b.dataset.w || ''; b.setAttribute('href', '#' + (drawn.editing ? 'p-' : 'edit-') + drawn.id); }
}
/* "Done": one step back when editing was entered from the page as read, else the address is changed in place */
function stopEditing(): void {
  if (!drawn) return;
  const id = drawn.id, state: unknown = history.state;
  let y = window.scrollY;
  if (state && typeof state === 'object' && 'peIn' in state) {
    window.addEventListener('popstate', () => { window.scrollTo(0, y); requestAnimationFrame(() => { window.scrollTo(0, y); }); }, { once: true });
    nav.skipNext(600); history.back();
  } else nav.set('p-' + id);
  setEditing(false);
  /* a phone's page is shorter read than edited: where it stands now is the place to keep */
  y = window.scrollY;
  /* the button that was pressed went with the bar: focus goes to the one that opens it again, the page staying put */
  u.$('p-edit')?.focus({ preventScroll: true });
}
/* Back and Forward between the page and its editing: the same page, so it is not drawn again */
nav.first(() => {
  const m = /^(p|edit)-(.+)$/.exec(nav.route()), art = u.main.querySelector('article.person');
  if (!m || !drawn || !art || drawn.id !== m[2] || !A.current(drawn.seq) || !u.$('p-edit') || drawn.editing === (m[1] === 'edit')) return false;
  setEditing(m[1] === 'edit');
  return true;
});
/* edit mode: profile-edit.ts, loaded the first time it is needed */
type ProfileEditModule = typeof import('./profile-edit.ts');
let profileEditLib: ProfileEditModule | null = null;
function editMode(personId: string, shown: number): void {
  const go = (m: ProfileEditModule): void => {
    const box = u.main.querySelector<HTMLElement>('article.person');
    if (A.current(shown) && box && drawn && drawn.editing && u.$('pe-bar')) closeEditor = m.mountProfileEdit({ personId, root: box, lede: u.$('pe-lede'), seq: shown, redraw: (before) => redrawPerson(personId, shown, before), leave: stopEditing });
  };
  if (profileEditLib) { go(profileEditLib); return; }
  import('./profile-edit.ts').then((m) => { profileEditLib = m; go(m); }, () => {
    reloadIfUpdated();
    const lede = u.$('pe-lede'); if (A.current(shown) && lede) lede.textContent = 'The page could not be opened for editing. Choose Done, and try again.';
  });
}

/* ---------- people index: 100 rows a page, debounced search, server paging in api mode ---------- */
const PAGE = 100;
function isOrder(s: string): s is SearchOrder { return s === 'gen' || s === 'name' || s === 'born'; }
function isRelation(s: string): s is Relation { return s === 'both' || s === 'ancestors' || s === 'descendants'; }
v.people = () => {
  const blank: PeopleFilter = { q: '', group: '', status: '', side: '', order: 'gen', a: false, ph: false, scope: '', country: '', region: '', placeLabel: '', page: 0 };
  const f: PeopleFilter = st.pf = Object.assign(blank, st.pf || {});
  const from = A.start(), own = A.startIsMe(), whose = from ? (own ? 'Your' : A.firstName(from) + '’s') : '';
  const evidence: [string, string][] = [['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'Lead only'], ['rejected', 'Rejected']], orders: [string, string][] = [['gen', 'Nearest generation first'], ['name', 'By name'], ['born', 'Oldest first']];
  const scopes: [string, string][] = [['', 'Everyone in the record']];
  if (from) scopes.push(['ancestors', whose + ' ancestors'], ['descendants', whose + ' descendants'], ['both', whose + ' ancestors and descendants']);
  const narrowed = !!(f.group || f.side || f.status || f.ph || f.order !== 'gen');
  /* who may add a person (`POST /api/people`): an administrator, or a member whose place an administrator confirmed */
  const mayAdd = st.api && !!st.user && !!st.user.personId && (st.user.isAdmin || st.user.linkStatus === 'confirmed');
  const note = st.peopleNote; st.peopleNote = null;
  show('<div class="wrap people"><div class="page-h"><h1>People</h1><p>Everyone in the record. Search by any name a person was known by — birth and married surnames included — or by place.</p></div>' +
    (note ? '<p class="flash" role="status">' + esc(note) + '</p>' : '') +
    (mayAdd ? '<div class="pl-add"><button type="button" class="btn" id="pf-add">Add a person</button><p class="pl-sent" id="pf-added" role="status" hidden></p></div>' : '') +
    A.startSwitcher() +
    '<div class="pf"><div class="pf-main"><div class="pf-f pf-q"><label for="pf-q">Search</label><input id="pf-q" type="search" placeholder="A name or a place" value="' + esc(f.q) + '"></div>' +
    '<div class="pf-f"><label for="pf-scope">Show</label><select id="pf-scope">' + scopes.map((x) => '<option value="' + x[0] + '"' + (f.scope === x[0] ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('') + '</select></div></div>' +
    '<details class="pf-more"' + (narrowed ? ' open' : '') + '><summary>More ways to narrow the list</summary><div class="pf-grid">' +
    '<div class="pf-f"><label for="pf-g">Family line</label><select id="pf-g"><option value="">All family lines</option>' + (st.meta.branches || []).map((b) => '<option value="' + esc(b.id) + '"' + (b.id === f.group ? ' selected' : '') + '>' + esc(b.label) + (b.count != null ? ' (' + b.count + ')' : '') + '</option>').join('') + '</select></div>' +
    '<div class="pf-f"><label for="pf-side">Side of the family</label><select id="pf-side"><option value="">Both sides</option><option value="p"' + (f.side === 'p' ? ' selected' : '') + '>Father’s side</option><option value="m"' + (f.side === 'm' ? ' selected' : '') + '>Mother’s side</option></select></div>' +
    '<div class="pf-f"><label for="pf-s">How sure the record is</label><select id="pf-s"><option value="">Any</option>' + evidence.map((x) => '<option value="' + x[0] + '"' + (f.status === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('') + '</select></div>' +
    '<div class="pf-f"><label for="pf-o">Order</label><select id="pf-o">' + orders.map((x) => '<option value="' + x[0] + '"' + (f.order === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('') + '</select></div>' +
    '<label class="ck" for="pf-p"><input type="checkbox" id="pf-p"' + (f.ph ? ' checked' : '') + '> Only people with a picture</label></div></details></div>' +
    '<p class="place-filter" id="pf-place"' + (f.country || f.a ? '' : ' hidden') + '>' + (f.country ? 'Born in <b id="pf-place-l">' + esc(f.placeLabel || [f.region, f.country].filter(Boolean).join(', ')) + '</b>' + (f.a ? ', direct ancestors only' : '') : 'Direct ancestors only') + ' <button type="button" class="btn quiet small" id="pf-place-x">' + (f.country ? 'Show people born anywhere' : 'Show everyone') + '</button></p>' +
    '<div id="pf-list"><div class="pager" id="pf-pager-top"></div><div class="pcards" id="pf-rows" aria-live="polite"></div><div class="pager" id="pf-pager"></div></div></div>');
  A.bindStartSwitcher(main());
  const $ = u.el, search = $('pf-q', HTMLInputElement);
  const add = u.$('pf-add'); if (add) add.addEventListener('click', () => { addPerson(add); });
  let seq = 0;
  function pager(total: number): void {
    const first = total ? f.page * PAGE + 1 : 0, to = Math.min(total, (f.page + 1) * PAGE), last = Math.max(0, Math.ceil(total / PAGE) - 1);
    const txt = '<p class="note">' + (total ? 'Showing ' + first + '–' + to + ' of ' + total.toLocaleString('en-US') : 'No one matches') + (st.meta.people && total !== Number(st.meta.people) ? ' · ' + Number(st.meta.people).toLocaleString('en-US') + ' people in the record' : '') + '</p>';
    const btns = total > PAGE ? '<span class="pager-btns"><button type="button" class="btn quiet" data-page="-1"' + (f.page <= 0 ? ' disabled' : '') + '>Previous ' + PAGE + '</button><button type="button" class="btn quiet" data-page="1"' + (f.page >= last ? ' disabled' : '') + '>Next ' + PAGE + '</button></span>' : '';
    ['pf-pager-top', 'pf-pager'].forEach((id, i) => { $(id).innerHTML = (i === 0 ? txt : '') + btns; });
    main().querySelectorAll<HTMLElement>('[data-page]').forEach((b) => { b.addEventListener('click', () => { f.page = Math.max(0, Math.min(last, f.page + Number(b.dataset.page))); draw(); $('pf-rows').scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); }); });
  }
  /* one person: a card on a phone, a row on a wide screen. The relationship is to the starting person. */
  function card(p: LightPerson): string {
    const place = p.bp || (p.died && p.died.p) || '';
    return '<a class="pcard ' + sideClass(p) + '" href="#p-' + esc(p.id) + '">' + avatar(p) + '<span class="pcard-n"><b>' + esc(p.name) + '</b><span>' + esc(u.when(p)) + '</span></span>' +
      '<span class="pcard-r">' + esc(u.relOf(p)) + '</span><span class="pcard-p">' + esc(place) + '</span><span class="pcard-s">' + pill(p) + '</span></a>';
  }
  function draw(): void {
    const n = ++seq;
    /* the count, the rows and the pager wait together: the search box and the filters above them stay as they are */
    u.whileLoading($('pf-list'), f.q || narrowedNow() ? 'Looking through the record…' : 'Finding the people…', store.search({ q: f.q, group: f.group, status: f.status, side: f.side, order: f.order, ancestorsOnly: f.a, photo: f.ph, within: f.scope && from ? from.id : null, relation: f.scope || 'both', country: f.country, region: f.region, limit: PAGE, offset: f.page * PAGE }), { shape: 'rows', count: 10 }).then((r) => {
      const rows = u.$('pf-rows');
      if (n !== seq || !rows) return;
      if (!r.people.length && r.total && f.page > 0) { f.page = 0; draw(); return; }
      pager(r.total);
      rows.innerHTML = r.people.map(card).join('');
    }, (e: StoreError) => { const rows = u.$('pf-rows'); if (n === seq && rows) rows.innerHTML = '<p class="note">' + esc(e.message) + '</p>'; });
  }
  function narrowedNow(): boolean { return !!(f.group || f.side || f.status || f.ph || f.scope || f.country || f.a); }
  const typed = u.debounce(() => { f.q = search.value.trim(); f.page = 0; draw(); }, 250);
  search.addEventListener('input', typed);
  const again = (): void => { f.page = 0; draw(); };
  const group = $('pf-g', HTMLSelectElement), side = $('pf-side', HTMLSelectElement), status = $('pf-s', HTMLSelectElement), order = $('pf-o', HTMLSelectElement), scope = $('pf-scope', HTMLSelectElement);
  group.addEventListener('change', () => { f.group = group.value; again(); });
  side.addEventListener('change', () => { f.side = side.value; again(); });
  status.addEventListener('change', () => { f.status = status.value; again(); });
  order.addEventListener('change', () => { if (isOrder(order.value)) f.order = order.value; again(); });
  scope.addEventListener('change', () => { f.scope = isRelation(scope.value) ? scope.value : ''; again(); });
  $('pf-place-x').addEventListener('click', () => { f.country = f.region = f.placeLabel = ''; f.a = false; $('pf-place').hidden = true; f.page = 0; draw(); search.focus(); });
  const withPhoto = $('pf-p', HTMLInputElement);
  withPhoto.addEventListener('change', () => { f.ph = withPhoto.checked; f.page = 0; draw(); });
  draw(); u.title('People');
};

/* ---------- sources (100 at a time) ---------- */
const KIND_LABEL: Record<string, string> = { vital: 'Birth, marriage and death records', census: 'Census', probate: 'Wills and estates', land: 'Land', court: 'Court', church: 'Church registers', military: 'Military', immigration: 'Immigration', obituary: 'Obituaries', newspaper: 'Newspapers', headstone: 'Graves', book: 'Books and journals', 'county-history': 'Local histories', 'compiled-tree': 'Compiled trees', 'archive-index': 'Archive indexes', museum: 'Museums', yearbook: 'Yearbooks', 'family-statement': 'Family statements', other: 'Other' };
v.KIND_LABEL = KIND_LABEL;
v.sources = () => {
  show('<div class="wrap"><div class="page-h"><h1>Sources</h1><p>' + esc(st.meta.sources || '') + ' sources stand behind this record. “Read in full” means the page was opened and the claim checked against it; other marks say how far the check went.</p></div>' +
    '<div class="filters"><label class="sr" for="sf-q">Search sources</label><input id="sf-q" type="search" placeholder="Search titles and notes"><label class="sr" for="sf-k">Kind</label><select id="sf-k"><option value="">All kinds</option>' + Object.keys(KIND_LABEL).map((k) => '<option value="' + k + '">' + esc(KIND_LABEL[k]) + '</option>').join('') + '</select><label class="ck" for="sf-o"><input type="checkbox" id="sf-o"> Read in full only</label></div><div id="sf-res"><p class="note copy-sum" id="sf-copies" hidden></p><p class="note" id="sf-n" aria-live="polite"></p><ol class="srclist" id="sf-list" style="margin-top:14px;max-width:860px"></ol><p id="sf-more"></p></div></div>');
  const $ = u.el, search = $('sf-q', HTMLInputElement), kind = $('sf-k', HTMLSelectElement), opened = $('sf-o', HTMLInputElement);
  let seq = 0, offset = 0;
  function draw(more?: boolean): void {
    const n = ++seq; if (!more) offset = 0;
    /* the first hundred: the counts and the list wait together; the next hundred wait under the list */
    const asked = store.sources({ q: search.value.trim(), kind: kind.value, opened: opened.checked, limit: PAGE, offset });
    (more ? u.whileLoading($('sf-more'), 'Fetching the next sources…', asked) : u.whileLoading($('sf-res'), 'Gathering the sources…', asked, { shape: 'lines', count: 8 })).then((r) => {
      const list = u.$('sf-list');
      if (n !== seq || !list) return;
      /* the list names the people who cite a source; the family links, journeys and other records cited to it come
         with the source itself (`GET /api/sources/{n}`), read when its box is opened */
      const html = r.sources.map((s) => { const ppl = s.citedBy || []; return srcItem(s, ppl.length ? '<span class="s">Cited for ' + ppl.map((p) => '<a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a>').join(', ') + ((s.citedCount || 0) > ppl.length ? ' and ' + (s.citedCount - ppl.length) + ' others' : '') + '</span>' : '', false, true); }).join('');
      if (more) list.insertAdjacentHTML('beforeend', html); else list.innerHTML = html;
      offset += r.sources.length;
      if (r.saved != null && r.linkOnly != null) {
        /* the whole record, whatever is being searched: every cited source should have a copy kept */
        $('sf-copies').innerHTML = '<b>' + Number(r.saved).toLocaleString('en-US') + '</b> ' + (r.saved === 1 ? 'source has' : 'sources have') + ' a saved copy · <b>' + Number(r.linkOnly).toLocaleString('en-US') + '</b> ' + (r.linkOnly === 1 ? 'is' : 'are') + ' link only' + (st.api ? '. A saved copy opens from the marks beside each source; web pages come as a download or as plain text.' : '. The saved copies are kept in the family archive and open from the online version of this record.');
        $('sf-copies').hidden = false;
      }
      $('sf-n').textContent = r.total + ' source' + (r.total === 1 ? '' : 's') + (r.total > offset ? ' · showing ' + offset : '');
      $('sf-more').innerHTML = r.total > offset ? '<button type="button" class="btn quiet" id="sf-more-btn">Show the next ' + Math.min(PAGE, r.total - offset) + '</button>' : '';
      if (r.total > offset) $('sf-more-btn').addEventListener('click', () => { draw(true); });
    }, (e: StoreError) => { const note = u.$('sf-n'); if (n === seq && note) note.textContent = e.message; });
  }
  search.addEventListener('input', u.debounce(() => { draw(); }, 250));
  kind.addEventListener('change', () => { draw(); });
  opened.addEventListener('change', () => { draw(); });
  draw(); u.title('Sources');
};

/* ---------- open questions ---------- */
v.research = () => {
  const walls = st.index.filter((p) => (p.gen || 0) > 0 && !(p.parents || []).length).sort((a, b) => (a.gen || 0) - (b.gen || 0));
  show('<div class="wrap"><div class="page-h"><h1>Open questions</h1><p>Where each line stops, what was tested and thrown out, and which records would move things forward. ' + walls.length + ' direct ancestors have no parents on record yet.</p></div>' + (v.unknownTabs ? v.unknownTabs('research') : '') +
    (st.meta.branches || []).map((b) => {
      const w = walls.filter((p) => p.group === b.id);
      return '<section class="branch side-' + esc(b.side) + '"><h2>' + esc(b.label) + '</h2>' + (b.summary ? '<p>' + esc(b.summary) + '</p>' : '') +
        (b.open && b.open.length ? '<h3>Next records to pull</h3><ul>' + b.open.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') +
        (b.rejected && b.rejected.length ? '<h3>Tested and set aside</h3><ul>' + b.rejected.map((x) => '<li><b>' + esc(x.claim) + '</b> ' + esc(x.why) + '</li>').join('') + '</ul>' : '') +
        (w.length ? '<h3>Ends of the line (' + w.length + ')</h3><div class="cast">' + w.slice(0, 60).map((p) => chip(p, [u.when(p), u.relOf(p)].filter(Boolean).join(' · '))).join('') + '</div>' : '') + '</section>';
    }).join('') + '</div>');
  u.title('Open questions');
};
