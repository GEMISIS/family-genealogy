/* "Where the trail stops": a file for every end of line. The list (by branch, then place), one wall's whole
   file, the block on a profile, and in api mode the report of a re-check (an ordinary suggestion, reviewed
   by an admin). The data comes through the store: walls(), wall(id). */
import './ui.ts';
import { grownOnSite } from './grown.ts';
import { A, st, u, v } from './core.ts';
import { store } from './store.ts';
import { peopleNamed } from './suggestion-people.ts';
import type { FormError } from './ui.ts';
import type { ActionBrief, Branch, PersonWall, RecheckInput, StoreError, WallBrief, WallCounts, WallDetail, WallsData, WallWhere } from './types.ts';

/** The filters of the list: a verdict, a branch, only the open ones, only those not checked for six months. */
export interface WallFilter {
  verdict: string;
  branch: string;
  open: boolean;
  stale: boolean;
}

declare module './core.ts' {
  interface State {
    wf?: WallFilter;
  }
  interface Views {
    /** the tabs that head "Where the trail stops" (none at present); cur is the page shown */
    unknownTabs(cur: string): string;
    /** on a profile: "The trail stops here", with the help-wanted steps that concern the person */
    wallBlock(w: PersonWall, actions?: ActionBrief[] | null): string;
    walls(seq: number): void;
    wall(id: string, seq: number): void;
  }
}

const esc = u.esc, show = u.show, field = u.field, val = u.val;
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function out(url: string | undefined, text: string): string { const href = u.safeUrl(url); return href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>' : ''; }
/* a plain calendar date as written, not shifted by the reader's time zone */
function day(s: string | undefined): string { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? +m[3] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + m[1] : String(s || ''); }

const VERDICTS = ['open-good', 'open-offline', 'cold-silent', 'cold-lost', 'unplaced'];
const VERDICT: Record<string, string> = { 'open-good': 'Open: good prospects', 'open-offline': 'Open: needs a record that is not online', 'cold-silent': 'Cold: searched and silent', 'cold-lost': 'Cold: the records do not survive or do not reach back', unplaced: 'Cannot be placed' };
const VERDICT_SHORT: Record<string, string> = { 'open-good': 'Open: good prospects', 'open-offline': 'Open: record not online', 'cold-silent': 'Cold: searched, silent', 'cold-lost': 'Cold: records lost', unplaced: 'Cannot be placed' };
const RESULT: Record<string, string> = { found: 'Found', nothing: 'Nothing found', 'nothing new': 'Nothing new', partial: 'Part of an answer', blocked: 'Blocked', 'sign-in': 'Needs a sign-in', 'not online': 'Not online' };
const ACCESS: Record<string, string> = { 'free online': 'Free online', 'sign-in': 'Free with a sign-in', subscription: 'Subscription', 'film or archive only': 'On film or in an archive', lost: 'Lost', unknown: 'Not known' };
const OUTCOMES: [string, string][] = [['nothing', 'Nothing new: searched, and still nothing'], ['found', 'Found something'], ['partial', 'Part of an answer'], ['blocked', 'The site refused the search'], ['sign-in', 'It needs a sign-in I do not have'], ['not online', 'It is not online']];
const STATIC_NOTE = 'This copy of the record is for reading. To report that you have looked again, sign in on the family site: re-checks are sent from there, and an administrator reviews each one.';
function chip(vd: string, short?: boolean): string { return '<span class="vd ' + esc(vd) + '">' + esc((short ? VERDICT_SHORT : VERDICT)[vd] || vd) + '</span>'; }
function tried(w: WallBrief): string { return w.searched ? plural(w.searched, 'search', 'searches') + ' logged' + (w.nothing ? ', ' + w.nothing + ' found nothing' : '') : 'No search logged yet'; }
/* how a record can be reached, in words (the file's own word when it is not one of ours) */
function access(a: string | undefined): string | undefined { return (a && ACCESS[a]) || a; }

/* Open questions and this view were two tabs of one section. Open questions has been taken out, so there is
   nothing to switch between and no tab bar; `cur` stays for the page that calls this. */
v.unknownTabs = (_cur) => '';

/* ---------- on a profile: "The trail stops here" ---------- */
v.wallBlock = (w, actions) => {
  return '<section class="wall-block"><h2 class="h3">The trail stops here</h2><div class="wallbox trail">' + chip(w.verdict) + (w.verdict_why ? '<span>' + esc(w.verdict_why) + '</span>' : '') +
    '<span class="note">' + esc(tried(w)) + (w.last_checked ? ' · last checked ' + esc(day(w.last_checked)) : '') + (w.recheck ? ' · ' + plural(w.recheck, 'search', 'searches') + ' to repeat when new material goes online' : '') + '</span></div>' +
    ((w.not_yet || []).length || (actions || []).length ? '<p class="fam-label">What would help</p><ul class="see-list help-list">' +
      (actions || []).map((a) => '<li><b><a href="#help-' + esc(a.id) + '">' + esc(a.title) + '</a></b><span class="see-where">Help wanted · ' + esc([A.actionKind(a.kind), a.cost, a.time].filter(Boolean).join(' · ')) + '</span></li>').join('') +
      (w.not_yet || []).map((r) => '<li><b>' + esc(r.record) + '</b><span class="see-where">Not yet searched · ' + esc([access(r.access), r.where].filter(Boolean).join(' · ')) + '</span>' + (r.why ? '<span>' + esc(r.why) + '</span>' : '') + '</li>').join('') + '</ul>' : '') +
    '<p class="note"><a href="#wall-' + esc(w.id) + '">Everything that has been searched for ' + esc(w.name) + ', and what it showed</a></p></section>';
};

/* ---------- the list ---------- */
v.walls = (seq) => {
  /* each row says who someone is to the reader, and a living person's years: they are asked for before the list is drawn */
  const asked = store.walls().then((d) => A.need(d.walls.map((w) => w.id)).then(() => d));
  u.pageWhile('Where the trail stops', 'Finding where each line stops…', asked, { shape: 'rows', count: 8 }).then((d) => { if (A.current(seq)) drawList(d); }, (e: StoreError) => { if (A.current(seq)) u.problem('This page could not be opened', e, () => { A.route(); }); });
};
function drawList(d: WallsData): void {
  const blank: WallFilter = { verdict: '', branch: '', open: false, stale: false }, f = st.wf = Object.assign(blank, st.wf || {}), all = d.walls, c: Partial<WallCounts> = d.counts || {};
  /* the store reads so many pages and no more (store.ts): the page says when lines were left out */
  const whole = Math.max(d.total || 0, all.length);
  const branches = (st.meta.branches || []).filter((b) => all.some((w) => w.group === b.id));
  show('<div class="wrap"><div class="page-h"><h1>Where the trail stops</h1><p>' + (all.length ? plural(whole, 'line ends', 'lines end') + ' at someone whose parents are not known. Each has a file: what is known, which records exist for that place and time, exactly what has been searched and what it showed, including the searches that found nothing, a verdict, and a short list to check again when new material goes online. ' + (c.open || 0) + (c.open === 1 ? ' is' : ' are') + ' still open.' : (grownOnSite(st.meta) ? 'Every line of a family tree ends somewhere. For each end that has been researched, this page says what is known, what was searched and what it showed. There are none yet: they come from research files, when a family keeps them.' : 'A file is being written for every person at the top of a line: what is known, what has been searched and what it showed. None has been published yet.')) + '</p></div>' + v.unknownTabs('walls') +
    (whole > all.length ? '<p class="note">This list is cut short: it shows the first ' + all.length + ' of ' + whole + ' ends of line, and the filters search only those.</p>' : '') +
    (all.length ? '<div class="vd-chips" role="group" aria-label="Verdict"><button type="button" class="vd-btn" data-vd="" aria-pressed="' + !f.verdict + '">All <b>' + all.length + '</b></button>' + VERDICTS.map((k) => '<button type="button" class="vd-btn ' + k + '" data-vd="' + k + '" aria-pressed="' + (f.verdict === k) + '">' + esc(VERDICT[k]) + ' <b>' + ((c.verdict || {})[k] || 0) + '</b></button>').join('') + '</div>' +
      '<div class="filters"><label class="sr" for="wf-b">Branch of the family</label><select id="wf-b"><option value="">Every branch</option>' + branches.map((b) => '<option value="' + esc(b.id) + '"' + (b.id === f.branch ? ' selected' : '') + '>' + esc(b.label) + ' (' + ((c.branch || {})[b.id] || 0) + ')</option>').join('') + '</select>' +
      '<label class="ck" for="wf-o"><input type="checkbox" id="wf-o"' + (f.open ? ' checked' : '') + '> Open only</label><label class="ck" for="wf-s"><input type="checkbox" id="wf-s"' + (f.stale ? ' checked' : '') + '> Not checked for six months <span class="seg-n">' + (c.stale || 0) + '</span></label></div>' : '') +
    '<p class="note" id="wf-n" aria-live="polite"></p><div id="wf-body"></div></div>');
  function draw(): void {
    const list = all.filter((w) => (!f.verdict || w.verdict === f.verdict) && (!f.branch || w.group === f.branch) && (!f.open || /^open/.test(w.verdict)) && (!f.stale || w.stale));
    const unfiled: Branch = { id: '', label: 'Not yet in a branch', side: 'r' };
    const html = (st.meta.branches || []).concat([unfiled]).map((b) => {
      const mine = list.filter((w) => (b.id ? w.group === b.id : !st.GROUP[w.group])), areas: string[] = [], seen: Record<string, WallBrief[]> = {};
      if (!mine.length) return '';
      mine.forEach((w) => { const a = w.area || 'Elsewhere'; if (!seen[a]) { seen[a] = []; areas.push(a); } seen[a].push(w); });
      return '<section class="branch wl-branch side-' + esc(b.side || 'p') + '"><h2>' + esc(b.label) + ' <span>' + plural(mine.length, 'end of line', 'ends of line') + '</span></h2>' + areas.map((a) => {
        return '<h3>' + esc(a) + ' <span>' + seen[a].length + '</span></h3><div class="wl-rows">' + seen[a].map((w) => {
          return '<a class="wl-row" href="#wall-' + esc(w.id) + '"><span class="nm"><b>' + esc(w.name) + '</b><span>' + esc([u.whenOf(w.id, w.years), w.possible ? 'Unproven lead' : '', u.relOf(w)].filter(Boolean).join(' · ')) + '</span></span><span class="pl">' + esc(w.place || 'Place not known') + '</span>' + chip(w.verdict, true) +
            '<span class="tr">' + esc(tried(w)) + '<small>' + (w.last_checked ? 'Checked ' + esc(day(w.last_checked)) : 'Not yet checked') + (w.stale ? ' · <i>six months or more ago</i>' : '') + '</small></span></a>';
        }).join('') + '</div>';
      }).join('') + '</section>';
    }).join('');
    u.el('wf-body').innerHTML = html || (all.length ? '<p class="note">No end of line matches these filters.</p>' : '');
    u.el('wf-n').textContent = all.length ? 'Showing ' + list.length + ' of ' + plural(all.length, 'end of line', 'ends of line') + (d.built ? ' · files as they stood on ' + day(d.built) : '') : '';
  }
  u.main.querySelectorAll<HTMLElement>('[data-vd]').forEach((b) => { b.addEventListener('click', () => { f.verdict = b.dataset.vd || ''; u.main.querySelectorAll('[data-vd]').forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); }); draw(); }); });
  /* the filters are only on the page when there is something to filter */
  const branch = u.$('wf-b', HTMLSelectElement), open = u.$('wf-o', HTMLInputElement), stale = u.$('wf-s', HTMLInputElement);
  if (branch) branch.addEventListener('change', () => { f.branch = branch.value; draw(); });
  if (open) open.addEventListener('change', () => { f.open = open.checked; draw(); });
  if (stale) stale.addEventListener('change', () => { f.stale = stale.checked; draw(); });
  draw(); u.title('Where the trail stops');
}

/* ---------- one wall: the whole file ---------- */
v.wall = (id, seq) => {
  /* whose file it is, the line down from them, and whoever the re-checks reported here name */
  const asked = store.wall(id).then((d) => A.need([d.wall.id, ...(d.wall.via || []).map((q) => q.id), ...peopleNamed(d.reports || [])]).then(() => d));
  u.whileLoading(u.main, 'Opening the file…', asked, { shape: 'lines', count: 6 }).then((d) => { if (A.current(seq)) drawWall(d); },
    (e: StoreError) => { if (A.current(seq)) u.problem(e.status === 404 ? 'No file for this person' : 'This file could not be opened', e.status === 404 ? { message: 'There is no end-of-line file for that person: either their parents are known, or the file has not been written yet.' } : e, e.status === 404 ? null : () => { A.route(); }); });
};
function cell(th: string, html: string): string { return '<td data-th="' + th + '">' + html + '</td>'; }
function drawWall(d: WallDetail): void {
  const w = d.wall, p: { side?: string } = st.P[w.id] || {}, wh: WallWhere = w.where || {}, group = w.group ? st.GROUP[w.group] : undefined;
  /* what was reported on the site stands with the file's own log; one that both have is counted once (searches.ts) */
  const there = d.searches || [], twice = there.filter((s) => s.inFile).length;
  const searched = (w.searched || []).concat(there.map((s) => ({ date: s.date, where: s.where, how: s.terms, url: s.url, result: s.result, by: (s.by || '') + (s.assistant ? ', through an assistant' : '') + (s.times > 1 ? ' · searched ' + s.times + ' times' : '') }))).sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))), nothing = searched.filter((s) => String(s.result).startsWith('nothing')).length - twice;
  const via = w.via || [], records = w.records || [], notYet = w.not_yet || [], candidates = w.candidates || [], items = w.recheck || [], actions = d.actions || [], reports = d.reports || [];
  const where: [string, string | undefined][] = [['Place', wh.place], ['Years', [wh.from, wh.to].filter(Boolean).join(' – ')], ['Then', wh.then], ['Now', wh.now]];
  show('<div class="wrap"><article class="wall-page ' + u.sideClass(p) + '"><p class="act-back"><a href="#walls">← Where the trail stops</a></p>' +
    '<p class="eyebrow">' + esc([w.possible ? 'Unproven lead' : '', u.relOf(w), group && group.label].filter(Boolean).join(' · ')) + '</p><h1>' + esc(w.name) + '</h1><p class="p-dates">' + esc(u.whenOf(w.id, w.years)) + '</p>' +
    '<div class="wallbox trail">' + chip(w.verdict) + (w.verdict_why ? '<span>' + esc(w.verdict_why) + '</span>' : '') + '<span class="note">' + (w.last_checked ? 'Last checked ' + esc(day(w.last_checked)) + (w.stale ? ', more than six months before this copy of the record was made' : '') : 'Not yet checked') + '</span></div>' +
    '<p class="actions"><a class="btn quiet" href="#p-' + esc(w.id) + '">Open ' + esc(w.name.split(' ')[0]) + '’s profile</a></p>' + (st.api ? '' : '<p class="act-static">' + esc(STATIC_NOTE) + '</p>') +
    (w.known ? '<section><h2 class="h3">What is known</h2><div class="prose"><p>' + esc(w.known) + '</p></div></section>' : '') +
    '<section><h2 class="h3">Where and when</h2>' + (wh.placed ? '<dl class="facts">' + where.filter((r) => r[1]).map((r) => '<dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd>').join('') + '</dl>' : '<p class="wall-none">This person cannot be placed yet: nothing found so far says where they were born, married or died.</p>') + '</section>' +
    (via.length ? '<section><h2 class="h3">The family descends through</h2><div class="act-cast">' + via.map((q) => { const c = st.P[q.id]; return c ? u.chip(c, [u.when(c), u.relOf(c)].filter(Boolean).join(' · ')) : ''; }).join('') + '</div></section>' : '') +
    '<section><h2 class="h3">Records that exist for that place and time (' + records.length + ')</h2>' + (records.length ? '<table class="tbl wall-tbl"><thead><tr><th>Record</th><th>Covers</th><th>Held by</th><th>How to reach it</th></tr></thead><tbody>' + records.map((r) => {
      return '<tr>' + cell('Record', '<b>' + (out(r.url, esc(r.record)) || esc(r.record)) + '</b>' + (r.note ? '<span class="s">' + esc(r.note) + '</span>' : '')) + cell('Covers', esc(r.covers || '')) + cell('Held by', esc(r.held_by || '')) + cell('How to reach it', '<span class="acc ' + esc(String(r.access).replace(/ /g, '-')) + '">' + esc(access(r.access) || '') + '</span>') + '</tr>';
    }).join('') + '</tbody></table>' : '<p class="note">No list of surviving records has been drawn up for this person yet.</p>') + '</section>' +
    '<section><h2 class="h3">What has been searched (' + (searched.length - twice) + (nothing ? ', ' + nothing + ' found nothing' : '') + ')</h2>' + (searched.length ? '<table class="tbl wall-tbl"><thead><tr><th>Date</th><th>Where and how</th><th>Result</th><th>What it showed</th></tr></thead><tbody>' + searched.map((s) => {
      return '<tr class="res-' + esc(String(s.result).replace(/ /g, '-')) + '">' + cell('Date', esc(day(s.date) || 'No date')) + cell('Where and how', '<b>' + (out(s.url, esc(s.where || 'Search')) || esc(s.where || 'Search')) + '</b>' + (s.how ? '<span class="s">' + esc(s.how) + '</span>' : '') + (s.by ? '<span class="s by">' + esc(s.by) + '</span>' : '')) +
        cell('Result', '<span class="rs ' + esc(String(s.result).replace(/ /g, '-')) + '">' + esc((s.result && RESULT[s.result]) || s.result) + '</span>') + cell('What it showed', s.found ? esc(s.found) : (s.result === 'nothing' ? '<span class="note">Nothing found.</span>' : '')) + '</tr>';
    }).join('') + '</tbody></table>' : '<p class="note">No search has been logged for this person yet.</p>') + '</section>' +
    (notYet.length ? '<section><h2 class="h3">Not yet searched (' + notYet.length + ')</h2><ul class="see-list wall-todo">' + notYet.map((r) => '<li><b>' + esc(r.record) + '</b><span class="see-where">' + esc([access(r.access), r.where].filter(Boolean).join(' · ')) + '</span>' + (r.why ? '<span>' + esc(r.why) + '</span>' : '') + '</li>').join('') + '</ul></section>' : '') +
    (candidates.length ? '<section><h2 class="h3">Candidates: leads, not parents</h2><p class="note">People who could be a parent on the strength of a name, a place and a date. None is proven, and none is drawn in the tree.</p><ul class="wall-cands">' + candidates.map((c) => '<li>' + u.pill({ status: 'lead' }) + '<span><b>' + esc(c.name) + '</b>' + (c.why ? ' ' + esc(c.why) : '') + '</span></li>').join('') + '</ul></section>' : '') +
    '<section id="wl-recheck"><h2 class="h3">To check again (' + items.length + ')</h2>' + (items.length ? '<p class="note">The exact searches worth repeating when new material goes online. Each takes minutes, and “still nothing” is worth writing down.</p><ol class="wall-recheck">' + items.map((r, i) => {
      return '<li><b>' + (out(r.url, esc(r.what) + ' <span aria-hidden="true">↗</span>') || esc(r.what)) + '</b>' + (r.news_would_be ? '<span><i>News would be:</i> ' + esc(r.news_would_be) + '</span>' : '') + (st.api ? '<span><button type="button" class="btn quiet small" data-item="' + (i + 1) + '">I have checked this again</button></span>' : '') + '</li>';
    }).join('') + '</ol>' : '<p class="note">No re-check list has been written for this person.</p>') + (st.api ? '<div id="wl-form"></div>' : '') + '</section>' +
    (actions.length ? '<section><h2 class="h3">Help wanted for ' + esc(w.name) + '</h2><ul class="see-list help-list">' + actions.map((a) => '<li><b><a href="#help-' + esc(a.id) + '">' + esc(a.title) + '</a></b><span class="see-where">' + esc([A.actionKind(a.kind), A.actionValue[a.value], a.cost, a.time].filter(Boolean).join(' · ')) + '</span>' + (a.question ? '<span>' + esc(a.question) + '</span>' : '') + '</li>').join('') + '</ul></section>' : '') +
    (st.api && reports.length ? '<section><h2 class="h3">Re-checks reported on the site</h2>' + reports.map((s) => {
      return '<article class="card sg st-' + esc(s.status) + '"><header class="card-h"><span class="status ' + esc(s.status) + '">' + esc(A.statusWord(s.status)) + '</span><p class="note">' + (s.mine ? 'From you' : 'From ' + esc(s.by || 'a family member')) + (s.created ? ' · sent ' + esc(u.date(s.created)) : '') + '</p></header>' + (s.note ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(s.note) + '</p>' : '') + A.suggestionBody(s) + '</article>';
    }).join('') + '</section>' : '') + '</article></div>');
  u.title(w.name + ': where the trail stops');
  if (!st.api) return;

  /* --- report a re-check: an ordinary suggestion, with the page that was searched as its source --- */
  const box = u.el('wl-form'), none: [string, string][] = [['', 'A search that is not on the list']], choices = none.concat(items.map((r, i): [string, string] => [String(i + 1), (i + 1) + '. ' + r.what]));
  box.innerHTML = '<p><button type="button" class="btn quiet" id="wl-open" aria-expanded="false" aria-controls="f-rc">' + (items.length ? 'Report a search that is not on the list' : 'Report that you have looked again') + '</button></p>' +
    '<form id="f-rc" class="form panel" novalidate hidden>' + u.formTop() + '<div id="rc-scope" class="scope-msg" aria-live="polite"></div><fieldset class="bare" id="rc-rest">' +
    (items.length ? field({ id: 'rc-item', label: 'Which search you ran again', options: choices }) : '') +
    field({ id: 'rc-outcome', label: 'What came of it', options: OUTCOMES, value: 'nothing', hint: '“Nothing new” is a good answer: it is how the family knows a cold trail was looked at again.' }) +
    field({ id: 'rc-result', label: 'What you searched and what it showed', textarea: true, rows: 3, required: true, hint: 'The words you searched for or the pages you read, and exactly what was there.', attrs: ' maxlength="3000"' }) +
    '<fieldset class="group"><legend>Sources <span class="req">(at least one)</span></legend><p class="hint">For a search that found nothing, the source is the database or page you searched. Each needs a title and either a web address or a citation.</p><div id="rc-srcs"></div><button type="button" class="btn quiet small" id="rc-src-add">Add another source</button></fieldset>' +
    '<div id="rc-up"></div><p class="act-review">An administrator reviews every re-check before it is written into this file.</p><div class="actions"><button class="btn" type="submit" id="rc-go">Send the re-check for review</button><button type="button" class="btn quiet" id="rc-cancel">Not now</button></div></fieldset></form>';
  const form = u.el('f-rc'), open = u.el('wl-open'), rest = u.el('rc-rest', HTMLFieldSetElement), scope = u.el('rc-scope'), rows = A.sourceRows(u.el('rc-srcs'), 'rc-s'), up = A.uploader(u.el('rc-up'), { id: 'rc-files' });
  /* the choice of a search from the list (it is only on the form when there is a list) */
  const which = items.length ? u.el('rc-item', HTMLSelectElement) : null;
  /* the search as a source: what was searched, and the day it was searched again */
  function fill(item: number): void { rows.fill(items[item - 1].what + ', searched ' + day(new Date().toISOString().slice(0, 10)), items[item - 1].url); }
  function show2(item: number): void {
    form.hidden = false; open.hidden = true; open.setAttribute('aria-expanded', 'true');
    if (which) { which.value = item ? String(item) : ''; if (item) fill(item); }
    u.whileLoading(scope, 'Checking whether this branch is open for research…', store.researchScope(w.id), { shape: 'note' }).then((rs) => { const shut = rs && rs.open === false; rest.disabled = shut; scope.innerHTML = shut ? v.researchLine(rs) : ''; }, () => { });
    form.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); u.el('rc-result').focus({ preventScroll: true });
  }
  open.addEventListener('click', () => { show2(0); });
  u.main.querySelectorAll<HTMLElement>('[data-item]').forEach((b) => { b.addEventListener('click', () => { show2(Number(b.dataset.item)); }); });
  if (which) which.addEventListener('change', () => { const i = +which.value; if (i) fill(i); });
  u.el('rc-cancel').addEventListener('click', () => { form.hidden = true; open.hidden = false; open.setAttribute('aria-expanded', 'false'); open.focus(); });
  u.el('rc-src-add').addEventListener('click', rows.add);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const result = val('rc-result'), src = rows.read(), errs: FormError[] = src.errors.slice();
    if (result.length < 3) errs.unshift({ id: 'rc-result', msg: 'Say what you searched and what it showed, even if that was nothing.' });
    if (up.busy()) errs.push({ id: 'rc-files', msg: 'A file is still being sent. Wait a moment and send it again.' });
    if (u.showErrors(form, errs)) return;
    const body: RecheckInput = { outcome: u.el('rc-outcome', HTMLSelectElement).value, result, sources: src.sources, attachments: up.ids() }, item = which ? +which.value : 0;
    if (item) body.item = item;
    const btn = u.el('rc-go'); u.busy(btn, true, 'Sending…');
    store.reportRecheck(w.id, body).then(() => {
      show('<div class="wrap narrow"><div class="page-h"><h1>Thank you</h1><p>Your re-check for ' + esc(w.name) + ' is waiting for an administrator. Once it is approved it is written into the file, so the next person knows it was looked at again.</p></div><div class="actions"><a class="btn" href="#wall-' + esc(w.id) + '">Back to the file</a><a class="btn quiet" href="#mine">See my suggestions</a><a class="btn quiet" href="#walls">Where the trail stops</a></div></div>');
      u.main.focus();
    }, (e2: StoreError) => {
      u.busy(btn, false);
      if (e2.code === 'branch_closed') { scope.innerHTML = v.researchLine({ open: false }); rest.disabled = true; }
      u.showErrors(form, [{ id: '', msg: e2.message || 'The re-check could not be sent. Try again.' }]);
    });
  });
}
