/* The starting person: the one person the whole app counts from. The tree is drawn from them, a
   relationship is worded to them ("your 3rd great-grandfather", "Tess’s great-aunt"), and the numbers on
   Home are theirs.

   Default: the signed-in member's own person; in the read-only build, or for a member without a person, the
   configured root (the first of `st.ROOTS`). A member's choice is remembered per account (localStorage, under
   a key that carries the account's `sub`; one fixed key in the read-only build) with the last five picks.
   Where the API keeps the choice too (`/api/me/start`, start-api.ts), it is told of each change and asked
   once per visit, so the choice made on one device is the starting person on the next; without the route,
   or without the network, the browser's own memory stands.

   While everyone is held (always in the read-only build), everything is worked out here from the people index
   (start-local.ts). Otherwise it is what the server said of each person as the starting person sees them, which came
   with the person (`A.need`): the same words, since the server works them out with the same code (kinship.ts), and
   services/api/test/web-words.test.ts holds the two together. A page asks for its people first; for someone it did
   not ask for there is nothing to say. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { above, ancestorsOf, ancestryTiers } from './ancestry.ts';
import type { AncestryTiers, StartAncestor } from './ancestry.ts';
import { buildGraph } from './kinship.ts';
import type { Graph, Shade, Tie } from './kinship.ts';
import { nav } from './nav.ts';
import { held, heldVersion, looking, unseen } from './people-cache.ts';
import { readStart, writeStart } from './start-api.ts';
import { bareLabel, labelSaid, localView, relBetween, shadeOf, wordsSaid } from './start-local.ts';
import type { LocalView, StartDescendant } from './start-local.ts';
import type { Seen } from './people-core.ts';
import type { LightPerson, PersonLine } from './types.ts';

export type { StartAncestor } from './ancestry.ts';
export type { StartDescendant } from './start-local.ts';

/** The starting person's ancestors, counted (see `A.ancestry`). */
export interface Ancestry extends AncestryTiers {
  /** What the tree draws now: the proven ancestors, and the leads (marked `lead`) while their switch is on. */
  list: StartAncestor[];
}
/** "3 more are unproven leads" for the line that stands apart from the headline; "" when there are none. */
export function leadsSaid(n: number): string { return n ? n.toLocaleString('en-US') + (n === 1 ? ' more is an unproven lead' : ' more are unproven leads') : ''; }
export interface RelOptions {
  /** the bare relationship with a capital, for a chip or a column: "3rd great-grandfather" rather than "your 3rd great-grandfather" */
  short?: boolean;
}
/** `detail` of the `fh:start` event on `window`. */
export interface StartChange {
  /** the starting person now */
  id: string | null;
}

declare module './core.ts' {
  interface App {
    /** The starting person now (a line of the people index), or null while there is no record. */
    start(): LightPerson | null;
    /** Changes the starting person (null: back to the default), remembers it, fires `fh:start` on `window`
        and draws the current page again. An id that is not in the record counts as null. */
    setStart(id: string | null): void;
    /** Generations from the starting person up to this ancestor (1 = a parent), negative down to a
        descendant, 0 for the starting person, null for anyone outside the direct line. Proven parents only. */
    gen(id: string): number | null;
    /** Which side of the starting person's family this person is on (kinship.ts `sidesFrom`), for colours and
        the People filter. Null when there is no starting person or the person is not in the index. */
    side(id: string): Shade | null;
    /** What this person is to the starting person, in words: "your 3rd great-grandfather" when the starting
        person is the member's own, "<First name>’s 3rd great-grandfather" otherwise; "" when no link is on
        record. `short`: the bare relationship with a capital ("3rd great-grandfather"). */
    rel(id: string, opts?: RelOptions): string;
    /** The starting person's direct ancestors, nearest first (by Ahnentafel number). Unproven leads are
        included, marked `lead`, while the viewer has leads switched on (`st.showLeads`). Like `ancestry` and
        `descendants`, this walks the people held: all of the line has to be there (`store.ancestors`). */
    ancestors(): StartAncestor[];
    /** The Ahnentafel number of one of the starting person's direct ancestors (1 for themselves), null for anyone else.
        While only some people are held, by proven links alone, whatever the leads switch says. */
    ahn(id: string): number | null;
    /** Whether the starting person comes down from this one: 'proven' by proven links, 'lead' only if a possible parent
        is one, '' not at all (nor from themselves). */
    descentFrom(id: string): '' | 'proven' | 'lead';
    /** The one count of the starting person's ancestors that Home and Tree both say, in its two tiers: the
        proven ancestors and their generations (the headline), and how many more are unproven leads. The
        figures are the same whether the leads switch is on or off. */
    ancestry(): Ancestry;
    /** The compact switcher, the same markup on every page that follows the starting person. */
    startSwitcher(): string;
    /** Wires every switcher under `root` (call it after `u.show`). */
    bindStartSwitcher(root: HTMLElement): void;
    /** The Tree page's own person, for as long as that page is showing: while set (and in the record),
        everything here counts from them instead of the remembered starting person, which is left as it
        was. The router puts it back to null before every page; the Tree page sets it again. */
    lookFrom(id: string | null): void;

    /* ---- beyond the contract ---- */
    /** The starting person's descendants, nearest first. */
    descendants(): StartDescendant[];
    /** true when the starting person is the signed-in member's own person (labels then say "your") */
    startIsMe(): boolean;
    /** true when no choice was made (or it was undone): the starting person is the default one */
    startIsDefault(): boolean;
    /** "your", or "<First name>’s": what goes before a relationship to the starting person */
    startWhose(): string;
    /** The line of descent: ids from this ancestor down to the starting person (both included), through an
        unproven parent only while leads are switched on. [] when the person is not an ancestor. */
    lineTo(id: string): string[];
    /** How this person is tied to the starting person, as a small tree: the very people `rel`'s words were worked
        out through, so the two cannot disagree. Null when no link is on record. */
    howRelated(id: string): Tie | null;
    /** The first name a relationship is worded with ("Tess"), titles and nicknames left out. */
    firstName(p: { name?: string }): string;
    /** What person a is to person b, bare and lower-case ("great-aunt", "wife of great-uncle"), "" when no
        link is on record: `A.rel` for any pair. Not kept between calls: for a handful of people, not a list. While
        only some people are held, `a` has to have been asked for as `b` sees them (`A.need([a], b)`). */
    relBetween(a: string, b: string): string;
  }
}

/* ---------- the family graph (kinship.ts, which words the relationships), rebuilt when the index is replaced ---------- */
let G: Graph | null = null;
function graph(): Graph {
  if (G && G.of === held.index) return G;
  return (G = buildGraph(held.index));
}

/* ---------- what is remembered ---------- */
interface Saved {
  id: string | null;
  recent: string[];
}
const RECENT = 5;
let savedKey = '', saved: Saved = { id: null, recent: [] };
function key(): string { return 'fh-start' + (st.api && st.user ? ':' + st.user.sub : ''); }
function isSaved(x: unknown): x is { id?: unknown; recent?: unknown } { return typeof x === 'object' && x !== null; }
function remembered(): Saved {
  const k = key();
  if (k === savedKey) return saved;
  savedKey = k; saved = { id: null, recent: [] }; memo = null;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(k) || 'null');
    if (isSaved(raw)) {
      if (typeof raw.id === 'string') saved.id = raw.id;
      if (Array.isArray(raw.recent)) saved.recent = raw.recent.filter((x): x is string => typeof x === 'string').slice(0, RECENT);
    }
  } catch (e) { /* nothing remembered, or a browser that keeps nothing */ }
  return saved;
}
function remember(): void { try { localStorage.setItem(savedKey, JSON.stringify(saved)); } catch (e) { /* the choice lasts for this visit */ } }
/* Api mode, once per account and visit, and never before identity is settled (the record is loaded by then):
   what the server remembers replaces what this browser does, and the page is drawn again if that changes
   the starting person. A choice made here while the answer was on its way wins. */
let askedFor = '', changedSince = false;
function askServer(): void {
  const k = key();
  if (!st.api || !st.user || !st.loaded || askedFor === k || (typeof A.gated === 'function' && A.gated())) return;
  askedFor = k; changedSince = false;
  const was = startId();
  readStart().then((r) => {
    if (!r || changedSince || key() !== k) return;
    const s = remembered(), mine = myId();
    /* a member with no person of their own has no "own" for the server to fall back to: the browser's choice stands */
    if (mine || r.chosen) s.id = r.chosen && r.start && r.start.id !== mine ? r.start.id : null;
    const seen: Record<string, 1> = {};
    s.recent = r.recent.map((x) => x.id).concat(s.recent).filter((id) => (seen[id] ? false : (seen[id] = 1))).slice(0, RECENT);
    remember();
    if (startId() === was) return;
    memo = null;
    announce();
  }, () => { /* not reachable: the browser's own memory stands */ });
}
function announce(): void {
  const detail: StartChange = { id: startId() };
  window.dispatchEvent(new CustomEvent<StartChange>('fh:start', { detail }));
  if (typeof A.route === 'function') A.route();
}

/* (the member's own person and the roots come with the record's description: held, if they are in the record) */
function myId(): string | null { const id = st.api && st.user ? st.user.personId : null; return id && held.P[id] ? id : null; }
function rootId(): string | null { const id = st.ROOTS[0]; return id && held.P[id] ? id : null; }
function defaultId(): string | null { return myId() || rootId(); }
/* the Tree page's own person (A.lookFrom): a lens over the remembered choice, never written to it */
A.lookFrom = (id) => { looking.as = id; };
/* Every page counts from the signed-in person (the configured root where nobody is signed in). There is no
   "starting from" choice any more: the Tree page shows someone else's tree through its own lens (above), and
   the earlier remembered choice is left stored but no longer read here. */
function startId(): string | null { const lens = looking.as; return lens && held.P[lens] ? lens : defaultId(); }
function current(): string | null { askServer(); return startId(); }

/* ---------- what is worked out for one starting person (dropped when they, the account or the people held change) ---------- */
interface Memo {
  id: string;
  own: boolean;
  whose: string;
  /** the version of the people held it was made from */
  of: number;
  anc: { leads: boolean; list: StartAncestor[] } | null;
  tiers: AncestryTiers | null;
  /** those they come down from (`A.descentFrom`), while everyone is held */
  up: { proven: Set<string>; any: Set<string> } | null;
}
let memo: Memo | null = null;
function now(): Memo | null {
  const id = current();
  if (!id) return null;
  const own = id === myId(), of = heldVersion();
  if (memo && memo.of === of && memo.id === id && memo.own === own) return memo;
  memo = { id, own, whose: own ? 'your' : firstName(held.P[id]) + '’s', of, anc: null, tiers: null, up: null };
  return memo;
}
/* the whole family as the starting person sees it, while everyone is held; kept until the index is replaced */
let all: { of: LightPerson[]; view: LocalView } | null = null;
function local(id: string): LocalView | null {
  if (!held.whole()) return null;
  if (all && all.of === held.index && all.view.id === id) return all.view;
  const g = graph(), at = g.pos.get(id);
  if (at === undefined) return null;
  all = { of: held.index, view: localView(g, at) };
  return all.view;
}
/* "Dr. Hugh “Red” Rowan" → "Hugh" */
function firstName(p: { name?: string }): string {
  const parts = String(p.name || '').replace(/[“"(][^”")]*[”")]/g, ' ').replace(/^\s*((Dr|Rev|Capt|Gov|Mrs|Mr|Col|Sgt|Lt|Maj|Gen)\.|Judge|Sir|Dame)\s+/i, '').trim().split(/\s+/);
  return parts[0] || String(p.name || '');
}
A.firstName = firstName;
/* What someone is to the starting person: as the server said it, or worked out here from everyone; null when neither
   can say (then the page has not asked for them). */
function eye<T>(m: Memo, id: string, said: (x: Seen) => T, here: (l: LocalView) => T): T | null {
  const x = held.seen(id, m.id);
  if (x) return said(x);
  const l = local(m.id);
  if (l) return here(l);
  unseen('words', id);
  return null;
}

A.start = () => { const id = current(); return id ? st.P[id] || null : null; };
A.startIsMe = () => { const id = startId(); return !!id && id === myId(); };
A.startIsDefault = () => startId() === defaultId();
A.startWhose = () => { const m = now(); return m ? m.whose : ''; };
/* the server's `gen` counts possible parents too: those are not on the line as it is counted here */
A.gen = (id) => { const m = now(); return m ? eye(m, id, (x) => (x.proven === false ? null : x.gen ?? null), (l) => l.gen(id)) : null; };
A.side = (id) => { const m = now(); return m ? eye(m, id, (x): Shade | null => shadeOf(x.side), (l) => l.side(id)) : null; };
A.lineTo = (id) => { const m = now(), l = m && local(m.id); if (m && !l) unseen('everyone', ''); return l ? l.lineTo(id, !!st.showLeads) : []; };
A.howRelated = (id) => {
  const m = now();
  if (!m) return null;
  const said = held.tie(id, m.id), l = said === undefined ? local(m.id) : null;
  if (said === undefined && !l) unseen('tie', id);
  return said || (l ? l.tie(id) : null);
};
A.descendants = () => { const m = now(), l = m && local(m.id); if (m && !l) unseen('everyone', ''); return l ? l.descendants() : []; };
A.rel = (id, opts) => {
  const m = now(), short = !!(opts && opts.short);
  if (!m) return '';
  /* the server says nothing of the person who is looking */
  if (id === m.id) return m.own ? (short ? 'You' : 'you') : '';
  return eye(m, id, (x) => labelSaid(x.rel, m.whose, short), (l) => wordsSaid(l.words(id), m.whose, m.own, short)) || '';
};
A.relBetween = (a, b) => {
  const x = held.seen(a, b);
  if (x) return bareLabel(x.rel);
  if (held.whole()) return relBetween(graph(), a, b);
  unseen('words', a + ' as ' + b);
  return '';
};
/* one person held, for ancestry.ts */
const personOf = (id: string): LightPerson | undefined => st.P[id];
A.ancestors = () => {
  const m = now();
  if (!m) return [];
  const leads = !!st.showLeads;
  if (m.anc && m.anc.leads === leads) return m.anc.list;
  const list = ancestorsOf(m.id, leads, personOf);
  m.anc = { leads, list };
  return list;
};
A.ahn = (id) => {
  const m = now();
  if (!m) return null;
  if (id === m.id) return 1;
  if (held.whole()) return (A.ancestors().find((a) => a.id === id) || { ahn: null }).ahn;
  return eye(m, id, (x) => x.ahn ?? null, () => null);
};
A.descentFrom = (id) => {
  const m = now();
  if (!m || id === m.id) return '';
  /* the server numbers the ancestors by proven links alone, and counts the generations with possible parents too */
  return eye(m, id, (x) => ((x.gen || 0) <= 0 ? '' : x.ahn === undefined ? 'lead' : 'proven'), () => {
    const up = (m.up ||= { proven: above(m.id, false, personOf), any: above(m.id, true, personOf) });
    return up.proven.has(id) ? 'proven' : up.any.has(id) ? 'lead' : '';
  }) || '';
};
A.ancestry = () => {
  const m = now(), list = A.ancestors();
  if (!m) return { ancestors: 0, generations: 0, proven: [], leads: 0, list };
  if (!m.tiers) m.tiers = ancestryTiers(m.id, personOf);
  return { ...m.tiers, list };
};
A.setStart = (id) => {
  const s = remembered(), to = id && st.P[id] ? id : null;
  s.id = to && to !== defaultId() ? to : null;
  if (to) s.recent = [to].concat(s.recent.filter((x) => x !== to)).slice(0, RECENT);
  remember();
  memo = null; changedSince = true;
  /* the server's "null" is the member's own person: for a member without one the default is sent by its id */
  if (st.api && st.user) writeStart(s.id || (myId() ? null : rootId())).then(null, () => { /* kept in this browser all the same */ });
  const d = u.$<HTMLDialogElement>('start-dlg'), fromPanel = !!(d && d.open);
  opener = null; /* the page is drawn again: the button that opened the panel will be gone */
  closePanel();
  announce();
  /* chosen in the panel: back to the switcher of the page as it is now, where the reader was */
  const again = fromPanel ? u.main.querySelector<HTMLElement>('[data-start-open]') : null;
  if (again) again.focus({ preventScroll: true });
};

/* ---------- the switcher ---------- */
/* No page draws a "Starting from" bar any more (the owner asked for it to go, page by page, until none was
   left). The function stays so that the pages that used to place it need not change: it draws nothing. */
A.startSwitcher = () => '';
A.bindStartSwitcher = (root) => {
  root.querySelectorAll<HTMLElement>('[data-start-open]').forEach((b) => {
    if (b.dataset.startBound) return;
    b.dataset.startBound = '1';
    b.addEventListener('click', () => { openPanel(b); });
  });
};

interface Choice {
  id: string;
  label: string;
  sub: string;
}
function line(p: PersonLine): string { return u.when(p); }
function choices(): { main: Choice[]; recent: Choice[] } {
  const me = myId(), root = rootId(), main: Choice[] = [], seen: Record<string, 1> = {};
  const add = (id: string, label: string, sub: string): void => { main.push({ id, label, sub }); seen[id] = 1; };
  if (me) {
    add(me, 'Me', [st.P[me].name, line(st.P[me])].filter(Boolean).join(' · '));
    const kids = (st.KIDS[me] || []).filter((k) => st.P[k]).sort((x, y) => u.byBirth(st.P[x], st.P[y]));
    const grand: string[] = [];
    kids.forEach((k) => { (st.KIDS[k] || []).forEach((c) => { if (st.P[c] && grand.indexOf(c) < 0 && kids.indexOf(c) < 0) grand.push(c); }); });
    grand.sort((x, y) => u.byBirth(st.P[x], st.P[y]));
    const word = (id: string, m: string, f: string, o: string): string => { const q = st.P[id]; return 'Your ' + (q.sex === 'M' ? m : q.sex === 'F' ? f : o); };
    kids.forEach((k) => { add(k, st.P[k].name, [word(k, 'son', 'daughter', 'child'), line(st.P[k])].filter(Boolean).join(' · ')); });
    grand.forEach((k) => { add(k, st.P[k].name, [word(k, 'grandson', 'granddaughter', 'grandchild'), line(st.P[k])].filter(Boolean).join(' · ')); });
  }
  if (root) main.push({ id: root, label: 'The whole family', sub: 'Starting with ' + st.P[root].name });
  const recent = remembered().recent.filter((id) => st.P[id] && !seen[id] && id !== root).map((id) => ({ id, label: st.P[id].name, sub: line(st.P[id]) }));
  return { main, recent };
}
let opener: HTMLElement | null = null;
function panel(): HTMLDialogElement {
  const had = u.$<HTMLDialogElement>('start-dlg');
  if (had) return had;
  const d = document.createElement('dialog');
  d.id = 'start-dlg'; d.className = 'start-dlg'; d.setAttribute('aria-labelledby', 'start-dlg-t');
  document.body.appendChild(d);
  d.addEventListener('click', (e) => {
    if (e.target === d) { closePanel(); return; } /* the backdrop */
    if (u.hit(e, '[data-start-close]')) { closePanel(); return; }
    const b = u.hit(e, '[data-start-id]');
    if (b) A.setStart(b.dataset.startId || null);
  });
  d.addEventListener('close', () => { d.classList.remove('searching'); if (opener && document.contains(opener)) opener.focus(); opener = null; });
  nav.onChange(closePanel);
  window.addEventListener('resize', () => { if (d.open) place(d); });
  return d;
}
function closePanel(): void {
  const d = u.$<HTMLDialogElement>('start-dlg');
  if (!d || !d.open) return;
  if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
}
/* wide screens: a small panel under the button; phones: a sheet from the bottom (the style sheet's doing) */
function place(d: HTMLDialogElement): void {
  if (!opener || window.matchMedia('(max-width: 720px)').matches) { d.style.left = d.style.top = ''; return; }
  const r = opener.getBoundingClientRect(), w = d.offsetWidth, h = d.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
  d.style.left = Math.max(12, Math.min(r.left, vw - w - 12)) + 'px';
  d.style.top = Math.max(12, Math.min(r.bottom + 6, vh - h - 12)) + 'px';
}
function openPanel(from: HTMLElement): void {
  const d = panel(), c = choices(), cur = startId();
  let marked = false;
  const opt = (x: Choice): string => {
    const on = !marked && x.id === cur, p = st.P[x.id];
    if (on) marked = true;
    return '<li><button type="button" class="start-opt ' + u.sideClass(p) + '" data-start-id="' + u.esc(x.id) + '"' + (on ? ' aria-current="true"' : '') + '>' + u.avatar(p) +
      '<span class="start-opt-t"><b>' + u.esc(x.label) + '</b><span>' + u.esc(x.sub) + '</span></span>' + (on ? '<span class="start-now">Chosen</span>' : '') + '</button></li>';
  };
  const main = c.main.map(opt).join(''), recent = c.recent.map(opt).join('');
  d.innerHTML = '<div class="start-panel"><div class="start-head"><h2 id="start-dlg-t" tabindex="-1">Start from</h2><button type="button" class="btn quiet small" data-start-close>Close</button></div>' +
    '<p class="hint">The tree, the relationships and the numbers all count from this person.</p>' +
    '<ul class="start-list">' + main + '</ul>' +
    (recent ? '<h3 class="start-h">Chosen before</h3><ul class="start-list start-recent">' + recent + '</ul>' : '') +
    '<div class="field start-find" id="start-find-box"></div></div>';
  const pk = u.picker(u.el('start-find-box'), { id: 'start-find', label: 'Someone else', placeholder: 'Type a name', onChange: (p) => { if (p) A.setStart(p.id); } });
  /* on a phone the keyboard covers the lower half: while a name is being typed, the sheet shows only the search */
  pk.input.addEventListener('input', () => { d.classList.toggle('searching', !!pk.input.value.trim()); });
  opener = from;
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  place(d);
  const first = d.querySelector<HTMLElement>('[aria-current]') || d.querySelector<HTMLElement>('.start-opt');
  (first || u.el('start-dlg-t')).focus();
}
