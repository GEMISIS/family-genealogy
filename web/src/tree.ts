/* The Tree page: one person's ancestors, two ways.

     #tree-<id>                   Canopy: the fan chart, a canvas that zooms and moves (canopy.ts), with a
                                  card for the person chosen and the same people as a plain list underneath
     #tree-pedigree-<id>          Pedigree: a descending chart, that person at the top and each generation of
                                  ancestors a row below, as many rows as fit the width without scrolling sideways
     #tree-pedigree-<id>/<up>     the pedigree moved down to an ancestor ("Go down from here"), who is then at
                                  the top; the tree stays <id>'s, and a trail above the boxes leads back up
     #tree, #tree-pedigree        whoever's tree was last shown in this browser session (else the member's
                                  own), the address then rewritten to name them

   Whose tree it is belongs to this page alone: the heading says it ("Your tree", "Tess Rowan’s tree"), a
   search box, a row of shortcuts and the card's "See …’s tree" choose another, and the address carries
   it (so Back steps through the trees, a reload keeps it, and it can be linked). The account's remembered
   starting person (start.ts), which Home, People and the rest count from, is not changed: while the page
   shows, start.ts counts from the page's person instead (A.lookFrom), so the relationships and the
   numbers here are theirs. Everything comes from the people index the app already holds, so the page is
   the same in the read-only build; the card's two lines of summary are asked of the store.

   The canvas cannot be read by a screen reader or reached with Tab on its own, so it holds a real
   button for every person (the canvas element's own content: not drawn, but focusable), in Ahnentafel
   order: Tab walks them, each is announced as "name, years, relationship", focus rings its wedge in the
   drawing and moves it into view, and Enter opens the card. */
import './ui.ts';
import './start.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { create } from './canopy.ts';
import { keepLeads } from './service.ts';
import type { Canopy, CanopyPerson, CanopyView } from './canopy.ts';
import type { StartAncestor } from './start.ts';
import type { LightPerson } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** the Tree page, Canopy tab */
    canopy(seq: number): void;
  }
}

/* these pages still need everyone (people-cache.ts) */
A.wholePage(/^tree(?:-.+)?$/);
const esc = u.esc;
/* the card is a sheet from the bottom below this width, and sits beside the chart from it up */
const SHEET = '(max-width: 999px)';
function media(q: string): boolean { return typeof window.matchMedia === 'function' && window.matchMedia(q).matches; }
function ordinal(n: number): string { const t = n % 100; return n + (t >= 11 && t <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'); }
/* a generation, counted up from the starting person */
function genName(g: number): string { return g === 1 ? 'Parents' : g === 2 ? 'Grandparents' : g === 3 ? 'Great-grandparents' : ordinal(g - 2) + ' great-grandparents'; }
function count(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
/* which half of the starting person's tree an ancestor is in, as the class the site colours by: the father's (oak), the mother's (autumn) */
function halfClass(ahn: number): string { return ahn < 2 ? 'side-r' : Math.floor(ahn / Math.pow(2, Math.floor(Math.log2(ahn)) - 1)) % 2 ? 'side-m' : 'side-p'; }
/* a person's picture or initials, coloured by where they stand in this tree rather than by the side the record files them under */
function face(p: LightPerson, side: string): string { return u.avatar({ name: p.name, photo: p.photo, side: side.replace('side-', '') }); }
/* "name, years, relationship": what a person's button in the chart says, and their line in the list */
function sub(p: LightPerson, lead?: boolean): string { return [lead ? 'unproven lead' : '', u.when(p), A.rel(p.id)].filter(Boolean).join(' · '); }

/* ---------- whose tree: the page's own person, kept for the browser session ---------- */
type TreeView = 'canopy' | 'pedigree';
/* the signed-in member's own person; the tree the page starts from (theirs, else the record's first root) */
function mineId(): string | null { const id = st.api && st.user ? st.user.personId : null; return id && st.P[id] ? id : null; }
function baseId(): string | null { const r = st.ROOTS[0]; return mineId() || (r && st.P[r] ? r : null) || (st.index[0] ? st.index[0].id : null); }
function treeHash(id: string, view: TreeView, up?: string | null): string { return view === 'canopy' ? 'tree-' + id : 'tree-pedigree-' + id + (up ? '/' + up : ''); }
interface Kept { id: string | null; recent: string[] }
function keptKey(): string { return 'fh-tree' + (st.api && st.user ? ':' + st.user.sub : ''); }
function isKept(x: unknown): x is { id?: unknown; recent?: unknown } { return typeof x === 'object' && x !== null; }
function kept(): Kept {
  const k: Kept = { id: null, recent: [] };
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(keptKey()) || 'null');
    if (isKept(raw)) {
      if (typeof raw.id === 'string' && st.P[raw.id]) k.id = raw.id;
      if (Array.isArray(raw.recent)) k.recent = raw.recent.filter((x): x is string => typeof x === 'string' && !!st.P[x]);
    }
  } catch (e) { /* nothing kept */ }
  return k;
}
function keep(id: string): void {
  const k = kept();
  k.id = id; k.recent = [id].concat(k.recent.filter((x) => x !== id)).slice(0, 6);
  try { sessionStorage.setItem(keptKey(), JSON.stringify(k)); } catch (e) { /* the address still says whose tree it is */ }
}
/* one tap to a tree: the member, their spouse and parents, their children, and the tree looked at before this
   one. One child is a chip like the others; two or more are one "Children" list holding every one of them, so
   that none is left out for want of room. */
interface Pick { id: string; label: string; word: string }
interface Picks { chips: Pick[]; kids: Pick[] }
function picks(shown: string): Picks {
  const base = baseId();
  if (!base) return { chips: [], kids: [] };
  const b = st.P[base], own = base === mineId();
  const word = (q: LightPerson, m: string, f: string, o: string): string => (q.sex === 'M' ? m : q.sex === 'F' ? f : o);
  const fam: Pick[] = [], seen = new Set<string>([base]);
  const add = (q: LightPerson | undefined, w: string): void => { if (!q || seen.has(q.id)) return; seen.add(q.id); fam.push({ id: q.id, label: A.firstName(q), word: w }); };
  const sp = (b.spouses || []).find((s) => s && st.P[s.id]);
  if (sp) { const q = st.P[sp.id]; add(q, word(q, 'husband', 'wife', 'spouse')); }
  u.par(b).forEach((id) => { const q = st.P[id]; if (q) add(q, word(q, 'father', 'mother', 'parent')); });
  const kids: Pick[] = [];
  (st.KIDS[base] || []).filter((k) => st.P[k] && !seen.has(k)).sort((x, y) => u.byBirth(st.P[x], st.P[y])).forEach((k) => { const q = st.P[k]; seen.add(k); kids.push({ id: q.id, label: A.firstName(q), word: word(q, 'son', 'daughter', 'child') }); });
  /* an only child is a chip among the others */
  const near = fam.slice(0, 3).concat(kids.length === 1 ? kids : []), listed = kids.length > 1 ? kids : [];
  const before = kept().recent.find((id) => id !== shown && id !== base && !near.some((f) => f.id === id) && !listed.some((k) => k.id === id));
  const others = before && st.P[before] ? near.concat([{ id: before, label: A.firstName(st.P[before]), word: '' }]) : near;
  /* without a person of the member's own (the read-only build) the words would be the root's: they are left out rather than say whose */
  const said = (x: Pick): Pick => ({ id: x.id, label: x.label, word: own ? x.word : '' });
  return { chips: [{ id: base, label: own ? 'You' : A.firstName(b), word: '' }].concat(others.map(said)), kids: listed.map(said) };
}
function tabs(cur: TreeView): string {
  const p = A.start();
  if (!p) return '';
  const base = baseId(), mine = mineId();
  const tab = (id: TreeView, label: string): string => '<a href="#' + esc(treeHash(p.id, id)) + '"' + (cur === id ? ' aria-current="page"' : '') + '>' + label + '</a>';
  const back = base && base !== p.id ? '<a class="btn quiet small tree-back" href="#' + esc(treeHash(base, cur)) + '">' + (mine ? 'Back to your tree' : 'Back to ' + esc(A.firstName(st.P[base])) + '’s tree') + '</a>' : '';
  const all = picks(p.id), onKid = all.kids.some((k) => k.id === p.id);
  /* two or more children: one list with every child in it (a native list: it opens as the phone's own picker,
     and is not cut off by the row, which scrolls sideways on a phone) */
  const kidsList = all.kids.length ? '<label class="tree-chip tree-kids' + (onKid ? ' on' : '') + '"><span class="sr">The tree of one of the children</span><select id="tree-kids" aria-label="Children: show a child’s tree">' +
    '<option value=""' + (onKid ? '' : ' selected') + '>Children (' + all.kids.length + ')</option>' +
    all.kids.map((k) => '<option value="' + esc(k.id) + '"' + (k.id === p.id ? ' selected' : '') + '>' + esc(k.label + (k.word ? ' · ' + k.word : '')) + '</option>').join('') + '</select></label>' : '';
  const chips = all.chips.map((x) => '<button type="button" class="tree-chip" data-tree="' + esc(x.id) + '"' + (x.id === p.id ? ' aria-current="true"' : '') + '><b>' + esc(x.label) + '</b>' + (x.word ? '<span>' + esc(x.word) + '</span>' : '') + '</button>').join('') + kidsList;
  return '<div class="tree-top"><div class="tree-who"><h1 id="tree-h" tabindex="-1">' + esc(A.startIsMe() ? 'Your tree' : p.name + '’s tree') + '</h1>' + back + '</div>' +
    '<nav class="seg tabs tree-tabs" aria-label="Two ways to see the tree">' + tab('canopy', 'Canopy') + tab('pedigree', 'Pedigree') + '</nav></div>' +
    '<div class="tree-pick"><div class="field tree-find" id="tree-find-box"></div>' +
    (chips ? '<div class="tree-chips" role="group" aria-label="Shortcuts to other trees">' + chips + '</div>' : '') + '</div>';
}
/* the search box and the shortcuts: each draws the page again around the person chosen, in the same view */
function wireTop(cur: TreeView): void {
  const p = A.start(), box = u.$('tree-find-box');
  if (!p || !box) return;
  const go = (id: string): void => { if (id !== p.id) nav.go(treeHash(id, cur)); };
  const pk = u.picker(box, { id: 'tree-find', label: 'Show someone else’s tree', placeholder: 'Type a name', onChange: (q) => { if (!q) return; if (q.id === p.id) pk.set(null); else go(q.id); } });
  u.main.querySelectorAll<HTMLElement>('.tree-chip[data-tree]').forEach((b) => { b.addEventListener('click', () => { go(b.dataset.tree || ''); }); });
  const kidsSel = u.$('tree-kids');
  if (kidsSel instanceof HTMLSelectElement) kidsSel.addEventListener('change', () => { if (kidsSel.value) go(kidsSel.value); });
}
/* n: how many leads the switch would add (the fan chart says it here, not in a sentence of its own) */
function leadsSwitch(n?: number): string { return '<label class="ck tree-leads" for="tree-leads"><input type="checkbox" id="tree-leads"' + (st.showLeads ? ' checked' : '') + '> Show ' + (n ? n.toLocaleString('en-US') + ' ' : '') + (n === 1 ? 'unproven lead' : 'unproven leads') + '</label>'; }
/* someone with no parents on record: a line that says so, and where to go from here */
function noParents(p: LightPerson): string {
  const hidden = !st.showLeads && (p.leadParents || []).some((id) => st.P[id]);
  return '<div class="panel tree-none"><p><b>' + esc(p.name) + '’s parents are not on record yet</b>, so there is no tree of ' + esc(A.firstName(p)) + '’s ancestors to draw.</p>' +
    '<p class="note">' + (hidden ? 'One possible parent is kept as an unproven lead: switch “Show unproven leads” on to see it. ' : '') + 'To see a tree, choose someone else with “Show someone else’s tree” above.</p>' +
    '<p class="actions"><a class="btn" href="#p-' + esc(p.id) + '">Open ' + esc(A.firstName(p)) + '’s profile</a></p></div>';
}

/* ---------- what is alive on the page (one chart, one card): put away when the page is drawn again or left ---------- */
let live: { stage: HTMLElement; chart: Canopy; off: () => void } | null = null;
function cleanup(): void {
  if (!live) return;
  live.off(); live.chart.destroy(); live = null;
}
/** The chart on the page now, null when the Canopy tab is not showing (for tests, and for a module that wants to point at someone in it). */
export function chartNow(): Canopy | null { return live ? live.chart : null; }
nav.onChange(() => { setTimeout(() => { if (live && !document.contains(live.stage)) cleanup(); }, 0); });

/* ---------- the canopy ---------- */
/* a text cut to a number of lines at a word, never inside one (the whole of it is on the profile) */
function clampLines(el: HTMLElement, text: string, lines: number): void {
  el.textContent = text;
  const limit = (parseFloat(getComputedStyle(el).lineHeight) || 21) * lines + 2;
  if (el.scrollHeight <= limit) return;
  const words = text.split(/\s+/);
  let lo = 1, hi = words.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; el.textContent = words.slice(0, m).join(' ') + ' …'; if (el.scrollHeight <= limit) lo = m; else hi = m - 1; }
  el.textContent = words.slice(0, lo).join(' ').replace(/[\s,;:.–-]+$/, '') + ' …';
}
function canopy(seq: number): void {
  cleanup();
  const first = A.start();
  if (!first) { u.problem('Tree', { message: 'No one is at the centre of the record yet.' }); return; }
  const start: LightPerson = first;
  /* the heading gives the proven count and its generations whatever the switch says; the chart and the list go as far as what is drawn */
  const counted = A.ancestry(), anc = counted.list, gens = anc.reduce((g, a) => Math.max(g, a.gen), 0), me = A.startIsMe();
  const leadsOn = anc.some((a) => a.lead), someLeads = leadsOn || st.index.some((p) => (p.leadParents || []).length > 0);
  u.title(me ? 'Your tree' : start.name + '’s tree');
  if (!anc.length) {
    u.show('<div class="wrap tree-pg">' + tabs('canopy') + (someLeads ? '<p class="tree-opts">' + leadsSwitch() + '</p>' : '') + noParents(start) + '</div>');
    wireTop('canopy');
    wireLeads(() => { canopy(seq); });
    return;
  }
  const ahn = new Map<string, StartAncestor>();
  anc.forEach((a) => { ahn.set(a.id, a); });
  const people: CanopyPerson[] = [{ id: start.id, ahn: 1, name: start.name, years: u.when(start), group: start.group, status: start.status }];
  anc.forEach((a) => { const p = st.P[a.id]; people.push({ id: p.id, ahn: a.ahn, name: p.name, years: u.when(p), group: p.group, status: p.status, lead: !!a.lead }); });
  const said = (p: LightPerson, lead?: boolean): string => [p.name, u.when(p), p.id === start.id ? (me ? 'you, at the centre' : 'at the centre') : A.rel(p.id), lead ? 'unproven lead' : ''].filter(Boolean).join(', ');
  const key = '<span><i style="background:var(--oak)"></i>Father’s side</span><span><i style="background:var(--autumn)"></i>Mother’s side</span><span><i style="background:var(--oak);opacity:.5"></i>Paler: probable, one record short</span>' +
    (someLeads ? '<span><i style="background:transparent;outline:1.5px dashed var(--oak);outline-offset:-1px"></i>Dashed: unproven lead</span>' : '');
  u.show('<div class="wrap tree-pg">' + tabs('canopy') +
    '<section class="cnp" aria-label="Fan chart"><p class="note cnp-note">' + (me ? 'You are' : esc(start.name) + ' is') + ' at the centre, with ' + count(counted.ancestors, 'ancestor', 'ancestors') + ' in ' + count(counted.generations, 'generation', 'generations') +
    '. A gap is a parent not yet found.</p>' +
    '<div class="cnp-key">' + key + (someLeads ? leadsSwitch(counted.leads) : '') + '</div>' +
    '<div class="cnp-body"><div class="cnp-main"><button type="button" class="cnp-skip" id="cnp-skip">Skip the chart: read the same people as a list</button>' +
    '<div class="cnp-stage" id="cnp-stage" tabindex="0" role="group" aria-label="Fan chart: ' + esc(count(counted.ancestors, 'ancestor', 'ancestors') + ' of ' + start.name + (leadsOn ? ', and ' + count(counted.leads, 'unproven lead', 'unproven leads') : '')) + '" aria-describedby="cnp-keys">' +
    '<canvas id="cnp-canvas"><ul>' + [start].concat(anc.map((a) => st.P[a.id])).map((p) => '<li><button type="button" data-id="' + esc(p.id) + '">' + esc(said(p, !!(ahn.get(p.id) || {}).lead)) + '</button></li>').join('') + '</ul></canvas></div>' +
    '<p class="sr" id="cnp-keys">Arrow keys move the chart, plus and minus zoom, Home shows all of it. Tab goes through the people, nearest first; Enter opens a person’s card, Escape comes back to the chart.</p>' +
    '<div class="cnp-bar"><p class="hint" id="cnp-hint"><span class="cnp-touch">One finger scrolls the page; two fingers move and zoom the chart. Once you have zoomed in, one finger moves the chart: tap Fit to scroll the page with it again.</span>' +
    '<span class="cnp-mouse">Drag to move; double-click someone to zoom to them. The wheel scrolls the page until you click or zoom the chart, then it zooms.</span></p>' +
    '<div class="cnp-tools" role="group" aria-label="Zoom"><button type="button" id="cnp-out" aria-label="Zoom out">−</button><button type="button" id="cnp-in" aria-label="Zoom in">+</button><button type="button" id="cnp-fit" class="cnp-fit">Fit</button></div></div></div>' +
    '<aside class="cnp-card" id="cnp-card" role="dialog" aria-modal="false" aria-label="The person chosen" tabindex="-1"><p class="note cnp-card-none">Choose anyone in the chart to see who they are.</p><div id="cnp-card-body"></div></aside></div>' +
    '<details class="cnp-list" id="cnp-list"><summary>The same people as a list, by generation</summary><div id="cnp-list-body"></div></details></section></div>');
  wireTop('canopy');

  const stage = u.el('cnp-stage'), canvas = u.el('cnp-canvas', HTMLCanvasElement), card = u.el('cnp-card'), body = u.el('cnp-card-body'), list = u.el('cnp-list', HTMLDetailsElement);
  const wrap = stage.closest<HTMLElement>('.tree-pg');
  let open: string | null = null, back: HTMLElement | null = null, timer = 0;
  const sheet = (): boolean => media(SHEET);
  /* how much of the foot of the stage the sheet covers */
  function covered(): number { if (!open || !sheet()) return 0; return Math.max(0, stage.getBoundingClientRect().bottom - (window.innerHeight - (parseFloat(getComputedStyle(card).bottom) || 0) - card.offsetHeight)); }
  const chart = create({
    stage, canvas, reduced: u.reduced,
    /* a card that moves the page (the sheet) or a finger (which may be about to tap twice) waits for the second tap */
    tapDelay: (type) => (type === 'mouse' && !sheet() ? 0 : 280),
    onPick: (id) => { if (id) show(id, null); else hide(false); },
    onView: (vw) => { zoomState(vw); }
  });
  chart.setData(people);

  /* the zoom buttons say where the chart is: greyed (but still focusable) when there is nowhere further to go */
  const out = u.el('cnp-out'), inn = u.el('cnp-in'), fitB = u.el('cnp-fit');
  let was = '';
  function zoomState(vw: CanopyView): void {
    const s = (vw.explore ? 'e' : '') + (vw.k <= vw.fit * 1.001 ? 'f' : '') + (vw.k >= vw.max * 0.999 ? 'm' : '');
    if (s === was) return;
    was = s;
    stage.classList.toggle('explore', vw.explore);
    out.setAttribute('aria-disabled', String(!vw.explore)); fitB.setAttribute('aria-disabled', String(!vw.explore)); inn.setAttribute('aria-disabled', String(s.indexOf('m') >= 0));
  }
  zoomState(chart.view());
  out.addEventListener('click', () => { chart.zoomBy(1 / 1.6); });
  inn.addEventListener('click', () => { chart.zoomBy(1.6); });
  fitB.addEventListener('click', () => { chart.fit(); });

  /* ---- the card ---- */
  function show(id: string, from: HTMLElement | null): void {
    const p = st.P[id];
    if (!p) return;
    const a = ahn.get(id), isStart = id === start.id, rel = isStart ? (me ? 'You: the tree starts here' : 'The tree starts here') : A.rel(id);
    open = id; back = from;
    const half = halfClass(a ? a.ahn : 1);
    card.className = 'cnp-card open ' + half;
    card.setAttribute('aria-label', p.name);
    body.innerHTML = '<div class="cnp-who">' + face(p, half) + '<div class="cnp-who-t"><h2 id="cnp-card-n">' + esc(p.name) + '</h2>' +
      (u.when(p) ? '<p class="cnp-yrs">' + esc(u.when(p)) + '</p>' : '') + (rel ? '<p class="cnp-rel">' + esc(rel) + '</p>' : '') +
      (a && a.lead ? '<p class="cnp-lead">An unproven lead, not a proven ancestor</p>' : p.status && p.status !== 'confirmed' ? '<p class="cnp-grade">' + u.pill(p) + '</p>' : '') + '</div>' +
      '<button type="button" class="btn quiet small cnp-x" id="cnp-x">Close</button></div>' +
      '<p class="cnp-sum" id="cnp-sum"></p>' +
      '<div class="actions cnp-acts"><a class="btn" href="#p-' + esc(id) + '">Open profile</a>' + (isStart ? '' : '<a class="btn quiet" href="#' + esc(treeHash(id, 'canopy')) + '">See ' + esc(A.firstName(p)) + '’s tree</a>') + '</div>';
    u.el('cnp-x').addEventListener('click', () => { hide(true); });
    chart.select(id);
    /* the summary: two lines of it; the profile has all of it */
    const sum = u.el('cnp-sum');
    u.whileLoading(sum, 'Fetching a short summary…', store.person(id), { shape: 'note' }).then((r) => {
      if (open !== id || !A.current(seq) || !document.contains(sum)) return;
      const text = (r.person.summary || '').trim();
      if (text) { sum.dataset.full = text; clampLines(sum, text, 2); } else sum.classList.add('none');
      clear(id);
    }, () => { if (open === id) sum.classList.add('none'); });
    document.addEventListener('keydown', onEsc); document.addEventListener('pointerdown', onOutside, true);
    if (from) card.focus({ preventScroll: true });
    clear(id);
  }
  /* the sheet covers the foot of the screen: the page moves up just enough to keep the chosen wedge above it
     (where the sheet will rest, not where it is while it slides in) */
  function clear(id: string): void {
    clearTimeout(timer);
    if (open !== id || !sheet()) return;
    if (wrap) wrap.style.paddingBottom = card.offsetHeight + 'px';
    timer = window.setTimeout(() => {
      const s = chart.spot(id);
      if (open !== id || !s) return;
      const top = window.innerHeight - (parseFloat(getComputedStyle(card).bottom) || 0) - card.offsetHeight;
      const y = stage.getBoundingClientRect().top + s.y, limit = top - Math.min(40, 16 + s.across / 2);
      if (y > limit) window.scrollBy({ top: y - limit, behavior: u.reduced() ? 'auto' : 'smooth' });
    }, 30);
  }
  function hide(refocus: boolean): void {
    if (!open) return;
    const inside = card.contains(document.activeElement), to = back && document.contains(back) ? back : stage;
    open = null; back = null; clearTimeout(timer);
    card.className = 'cnp-card'; card.setAttribute('aria-label', 'The person chosen'); body.innerHTML = '';
    if (wrap) wrap.style.paddingBottom = '';
    chart.select(null);
    document.removeEventListener('keydown', onEsc); document.removeEventListener('pointerdown', onOutside, true);
    if (refocus || inside) to.focus({ preventScroll: true });
  }
  function onEsc(e: KeyboardEvent): void { if (e.key === 'Escape' && !e.defaultPrevented && open) { e.preventDefault(); hide(true); } }
  /* a press anywhere but the card, the chart (which answers for itself) and its zoom buttons */
  function onOutside(e: Event): void {
    const t = e.target;
    if (!(t instanceof Node) || card.contains(t) || stage.contains(t) || !!(t instanceof Element && t.closest('.cnp-tools'))) return;
    hide(false);
  }
  /* the summary is cut again when the card changes width */
  const onResize = u.debounce(() => { const sum = u.$('cnp-sum'); if (sum && sum.dataset.full) clampLines(sum, sum.dataset.full, 2); }, 150);
  window.addEventListener('resize', onResize);

  /* ---- the people as buttons inside the canvas: Tab walks them, the chart shows which one ---- */
  function personOf(e: Event): HTMLElement | null { return e.target instanceof Element ? e.target.closest<HTMLElement>('button[data-id]') : null; }
  canvas.addEventListener('focusin', (e) => { const b = personOf(e); if (b && b.dataset.id) { chart.mark(b.dataset.id); chart.reveal(b.dataset.id, covered()); } });
  canvas.addEventListener('focusout', () => { chart.mark(null); });
  canvas.addEventListener('click', (e) => { const b = personOf(e); if (b && b.dataset.id) show(b.dataset.id, b); });
  canvas.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !open && personOf(e)) { e.preventDefault(); stage.focus({ preventScroll: true }); } });

  /* ---- the same people as a list (filled when it is first opened) ---- */
  function fillList(): void {
    const box = u.el('cnp-list-body');
    if (box.childElementCount) return;
    let html = '';
    for (let g = 1; g <= gens; g++) {
      const row = anc.filter((a) => a.gen === g);
      if (!row.length) continue;
      html += '<h3 class="h3">' + genName(g) + ' <span>' + (g <= 12 ? row.length + ' of ' + Math.pow(2, g) + ' found' : row.length + ' found') + '</span></h3><ul class="tree-ul">' +
        row.map((a) => { const p = st.P[a.id]; return '<li><a href="#p-' + esc(p.id) + '">' + esc(p.name) + '</a><span>' + esc(sub(p, !!a.lead)) + '</span></li>'; }).join('') + '</ul>';
    }
    box.innerHTML = html;
  }
  list.addEventListener('toggle', () => { if (list.open) fillList(); });
  u.el('cnp-skip').addEventListener('click', () => { list.open = true; fillList(); const s = list.querySelector<HTMLElement>('summary'); if (s) { s.focus(); s.scrollIntoView({ block: 'start', behavior: 'auto' }); } });

  wireLeads(() => { canopy(seq); });
  live = { stage, chart, off: () => { clearTimeout(timer); document.removeEventListener('keydown', onEsc); document.removeEventListener('pointerdown', onOutside, true); window.removeEventListener('resize', onResize); } };
}
/* the leads switch draws the page again and keeps the keyboard on the switch */
function wireLeads(again: () => void): void {
  const box = u.$('tree-leads', HTMLInputElement);
  if (!box) return;
  box.addEventListener('change', () => {
    keepLeads(box.checked);
    const y = window.scrollY;
    again();
    const now = u.$('tree-leads');
    if (now) now.focus({ preventScroll: true });
    window.scrollTo(0, y);
  });
}

/* ---------- the pedigree ---------- */
/* generations shown at once: the bottom row holds twice as many people as the row above it, so as many rows
   as leave each person in the bottom row at least PG_MIN pixels across (2 to 4: 8 across on a wide screen,
   4 across on a phone). The width is the chart's own once it is drawn, else worked out from the window as
   `.wrap` pads it (clamp(16px, 4vw, 40px), at most 1400px wide). */
const PG_MIN = 70;
function pedWidth(): number {
  const t = u.$('pg-tree');
  if (t && t.clientWidth) return t.clientWidth;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  return Math.min(vw, 1400) - 2 * Math.min(40, Math.max(16, vw * 0.04));
}
function pedGens(w: number): number { let g = 2; while (g < 4 && w / Math.pow(2, g) >= PG_MIN) g++; return g; }
/* every box in a row as tall as the tallest, so that each row of the chart is one straight line */
function alignRows(): void {
  const t = u.$('pg-tree');
  if (!t) return;
  const rows = new Map<string, HTMLElement[]>();
  t.querySelectorAll<HTMLElement>('.pg-box').forEach((b) => { b.style.minHeight = ''; const g = b.dataset.g || ''; const r = rows.get(g); if (r) r.push(b); else rows.set(g, [b]); });
  rows.forEach((r) => { const h = Math.max(...r.map((b) => b.offsetHeight)); r.forEach((b) => { b.style.minHeight = h + 'px'; }); });
}
/* father and mother, as far as the record says which is which */
function couple(p: LightPerson): [LightPerson | null, LightPerson | null] {
  let f: LightPerson | null = null, m: LightPerson | null = null;
  for (const id of u.par(p)) { const q = st.P[id]; if (!q) continue; if (q.sex === 'F' && !m) m = q; else if (!f) f = q; else if (!m) m = q; }
  return [f, m];
}
let pedWatch = false, pedUp: string | null = null;
function pedigree(id: string | null, gens?: number): void {
  cleanup();
  const first = A.start();
  if (!first) { u.problem('Tree', { message: 'No one is at the centre of the record yet.' }); return; }
  const start: LightPerson = first;
  const focus = (id && st.P[id]) || start, moved = focus.id !== start.id, G = gens || pedGens(pedWidth()), anc = A.ancestors();
  const someLeads = st.index.some((p) => (p.leadParents || []).length > 0);
  u.title((A.startIsMe() ? 'Your tree' : start.name + '’s tree') + ': pedigree');
  const moveTo = (q: LightPerson | null): string => treeHash(start.id, 'pedigree', q ? q.id : null);

  /* the trail back up: from the starting person to the child of the one the pedigree was moved down to */
  let trail = '';
  if (moved) {
    const at = new Map<number, string>();
    anc.forEach((a) => { at.set(a.ahn, a.id); });
    const mine = anc.find((a) => a.id === focus.id), steps: LightPerson[] = [];
    if (mine) for (let n = Math.floor(mine.ahn / 2); n > 1; n = Math.floor(n / 2)) { const q = st.P[at.get(n) || '']; if (q) steps.unshift(q); }
    const link = (p: LightPerson, hash: string): string => '<li><a href="#' + esc(hash) + '">' + esc(p.name) + '</a></li>';
    /* a long way down: the middle of the trail folds away */
    const fold = steps.length > 5 ? steps.splice(1, steps.length - 3) : [];
    trail = '<nav class="pg-trail" aria-label="Back up the tree"><span class="pg-trail-l">' + (mine ? 'Back up to' : 'Back to') + '</span><ol>' + link(start, moveTo(null)) +
      (fold.length ? link(steps[0], moveTo(steps[0])) + '<li class="pg-fold"><button type="button" class="btn quiet small" id="pg-fold" aria-expanded="false">' + fold.length + ' more</button></li>' + fold.map((p) => '<li class="pg-folded" hidden><a href="#' + esc(moveTo(p)) + '">' + esc(p.name) + '</a></li>').join('') + steps.slice(1).map((p) => link(p, moveTo(p))).join('')
        : steps.map((p) => link(p, moveTo(p))).join('')) +
      '</ol></nav>' +
      (mine ? '' : '<p class="note pg-aside">' + esc(focus.name) + ' is not one of ' + esc(A.startIsMe() ? 'your' : A.firstName(start) + '’s') + ' direct ancestors: this is ' + esc(A.firstName(focus)) + '’s own pedigree.</p>');
  }

  let shown = 0, missing = 0;
  /* goDown: everyone under the top person who has parents on record: it puts that person at the top */
  function box(p: LightPerson, g: number, side: string, goDown: boolean, lead: boolean): string {
    const rel = p.id === start.id ? (A.startIsMe() ? 'You: the tree starts here' : 'The tree starts here') : A.rel(p.id);
    shown++;
    return '<div class="pg-box ' + side + ' ' + (lead ? 'lead' : esc(p.status || '')) + (g === 0 ? ' pg-first' : '') + '" data-g="' + g + '">' +
      '<a class="pg-who" href="#p-' + esc(p.id) + '">' + face(p, side) + '<span class="pg-t"><b>' + esc(p.name) + '</b>' +
      (lead ? '<span class="pg-l">Unproven lead</span>' : '') + (u.when(p) ? '<span class="pg-y">' + esc(u.when(p)) + '</span>' : '') + (rel ? '<span class="pg-r">' + esc(rel) + '</span>' : '') + '</span></a>' +
      (goDown ? '<a class="pg-down" href="#' + esc(moveTo(p)) + '" aria-label="Go down from here: ' + esc(p.name) + '"><span>Go down from here</span></a>' : '') + '</div>';
  }
  function branch(p: LightPerson | null, g: number, side: string, word: string, lead: boolean): string {
    if (!p) { missing++; return '<li class="pg-li"><div class="pg-box ghost" data-g="' + g + '"><span class="pg-l">' + word + '</span><b>Not yet found</b></div></li>'; }
    const fm = couple(p), any = !!(fm[0] || fm[1]);
    /* the parents, in the row below: father on the left, mother on the right */
    let below = '';
    if (g < G - 1 && (g < 2 || any)) {
      const leadOf = (q: LightPerson | null): boolean => lead || (!!q && p.parents.indexOf(q.id) < 0);
      below = '<ul class="pg-ul">' + branch(fm[0], g + 1, g === 0 ? 'side-p' : side, 'Father', leadOf(fm[0])) + branch(fm[1], g + 1, g === 0 ? 'side-m' : side, 'Mother', leadOf(fm[1])) + '</ul>';
    }
    return '<li class="pg-li">' + box(p, g, side, g > 0 && any, lead) + below + '</li>';
  }
  const tree = branch(focus, 0, 'side-r', '', false), fm0 = couple(focus);
  u.show('<div class="wrap tree-pg">' + tabs('pedigree') +
    /* no sentence of instructions here: the chart explains itself; only the leads switch, when there are leads */
    (someLeads ? '<div class="pg-head" style="justify-content:flex-end">' + leadsSwitch() + '</div>' : '') + trail +
    /* moved down: the trail leads back up; this makes it that ancestor's own tree (the relationships then count from them) */
    (moved ? '<p class="actions pg-acts"><a class="btn" href="#' + esc(treeHash(focus.id, 'pedigree')) + '">See ' + esc(A.firstName(focus)) + '’s tree</a></p>' : '') +
    (!fm0[0] && !fm0[1] ? noParents(focus) : '') +
    '<ul class="pg-tree pg-g' + G + '" id="pg-tree" aria-label="Pedigree of ' + esc(focus.name) + ': ' + shown + ' people, ' + missing + ' not yet found">' + tree + '</ul></div>');
  wireTop('pedigree');
  const fold = u.$('pg-fold');
  if (fold) fold.addEventListener('click', () => {
    const li = fold.closest('li'), rest = Array.from(u.main.querySelectorAll<HTMLElement>('.pg-folded'));
    rest.forEach((x) => { x.hidden = false; });
    if (li) li.remove();
    const first = rest[0] ? rest[0].querySelector('a') : null;
    if (first) first.focus();
  });
  pedUp = id;
  wireLeads(() => { pedigree(id); });
  /* the width worked out beforehand was not the chart's own (a scrollbar, say): drawn again with the right number of rows */
  const fit = pedGens(pedWidth());
  if (!gens && fit !== G) { pedigree(id, fit); return; }
  alignRows();
  /* the type and the pictures arrive after the boxes: the rows are lined up again as they do */
  if (document.fonts) document.fonts.ready.then(alignRows, () => { /* the rows stay as drawn */ });
  const chart = u.$('pg-tree');
  if (chart) chart.addEventListener('load', u.debounce(alignRows, 60), true);
  /* a width that asks for another number of generations draws the boxes again; any other change lines the rows up again */
  if (!pedWatch) {
    pedWatch = true;
    window.addEventListener('resize', u.debounce(() => {
      const t = u.$('pg-tree');
      if (!t) return;
      if (t.classList.contains('pg-g' + pedGens(pedWidth()))) { alignRows(); return; }
      const y = window.scrollY;
      pedigree(pedUp);
      window.scrollTo(0, y);
    }, 160));
  }
}

/* ---------- the routes: whose tree, which view ---------- */
let shownId: string | null = null;
function treePage(n: number, view: TreeView, who: string | null, up: string | null): void {
  let id = who && st.P[who] ? who : null;
  if (!id) {
    /* no one named (or no one by that id): the tree last shown in this session, else the member's own; the address then names them, so Back and a reload come here again */
    id = kept().id || baseId();
    if (!id) { u.problem('Tree', { message: 'No one is at the centre of the record yet.' }); return; }
    up = null;
    try { nav.set(treeHash(id, view)); } catch (e) { /* the page still shows them */ }
  }
  keep(id);
  A.lookFrom(id);
  const changed = shownId !== null && shownId !== id;
  shownId = id;
  if (view === 'canopy') canopy(n); else pedigree(up && st.P[up] ? up : null);
  /* another person's tree: the keyboard and the screen reader start at the heading that says whose (after the router's own focus) */
  if (changed) setTimeout(() => { const h = u.$('tree-h'); if (h && A.current(n)) h.focus({ preventScroll: true }); }, 0);
}
/* leaving the page: the next visit to it is not a change of tree */
nav.onChange(() => { if (!/^tree(-|$)/.test(nav.route())) shownId = null; });

v.canopy = canopy;
addRoute({ match: 'tree', view: (n) => { treePage(n, 'canopy', null, null); }, nav: 'tree', static: true });
addRoute({ match: 'tree-pedigree', view: (n) => { treePage(n, 'pedigree', null, null); }, nav: 'tree', static: true });
addRoute({ match: /^tree-pedigree-([^/]+)(?:\/(.+))?$/, view: (n, m) => { treePage(n, 'pedigree', m ? m[1] : null, m && m[2] ? m[2] : null); }, nav: 'tree', static: true });
/* (an older address of this form was the pedigree moved up to that person: it now opens their tree) */
addRoute({ match: /^tree-(.+)$/, view: (n, m) => { treePage(n, 'canopy', m ? m[1] : null, null); }, nav: 'tree', static: true });
