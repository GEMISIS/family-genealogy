/* "Help wanted": the next steps that need a person. The list and one action's page; in api mode taking an
   action, notes, reporting what was found (an ordinary suggestion, reviewed by an admin), proposing a new
   action, attachments, and an admin's controls. The data comes through the store: actions(), action(id). */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { store } from './store.ts';
import { suggestionPeople } from './suggestion-people.ts';
import type { FormError } from './ui.ts';
import type { Action, ActionBase, ActionBrief, ActionDetail, ActionReportInput, ActionResource, ActionsData, ActionWhere, Attachment, PersonRef, ProposalInput, StoreError, SuggestionSource } from './types.ts';

/** The filters of the list: a kind of step, a branch, who can do it, and (api mode) a status. */
export interface HelpFilter {
  kind: string;
  branch: string;
  who: string;
  /** an action status, "todo" (not finished) or "all" */
  status: string;
}

/** The attachments of a form: a file input that sends each file as soon as it is chosen, and a list of
    them that can be put in page order. */
export interface Uploader {
  /** the upload ids of the files that arrived, in the order the list shows (page order) */
  ids(): string[];
  /** true while a file is still being sent */
  busy(): boolean;
  input: HTMLInputElement;
}

/** The source rows of a form: title, then a web address or a citation, and a quote. */
export interface SourceRows {
  /** puts a source in the first row when nothing has been typed there (the page that was searched, say) */
  fill(title: string | undefined, url: string | undefined): void;
  /** adds an empty row and moves to it */
  add(): void;
  /** what was typed, and what is wrong with it */
  read(): { sources: SuggestionSource[]; errors: FormError[] };
}

declare module './core.ts' {
  interface State {
    hf?: HelpFilter;
  }
  interface Views {
    /** on a profile: the open steps that would settle something about the person */
    actionsBlock(list: ActionBrief[]): string;
    help(seq: number): void;
    helpAction(id: string, seq: number): void;
    helpNew(seq: number): void;
  }
  interface App {
    uploader(box: HTMLElement, o: { id: string }): Uploader;
    /** attachments of a suggestion, as download links (they never open as a page) */
    attachmentList(list: Attachment[] | null | undefined): string;
    sourceRows(box: HTMLElement, prefix: string): SourceRows;
    /** a kind of step, in words */
    actionKind(k: string | null | undefined): string;
    /** how much a step would settle, in words, by value */
    actionValue: Record<string, string>;
    /** steps, what to bring back and where, as HTML */
    actionHow(a: ActionBase): string;
    /** cost, time and who can do it, as HTML */
    actionMeta(a: ActionBase): string;
  }
}

const esc = u.esc, show = u.show, field = u.field, val = u.val;
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function out(url: string | undefined, text: string, cls?: string): string { const href = u.safeUrl(url); return href ? '<a' + (cls ? ' class="' + cls + '"' : '') + ' href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>' : ''; }
/* a plain calendar date ("2026-12-24") as written, not shifted by the reader's time zone */
function day(s: string | undefined): string { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? +m[3] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + m[1] : u.date(s); }
function people(list: PersonRef[] | undefined): string { return (list || []).map((q) => '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>').join(', '); }

const KIND: Record<string, string> = { 'sign-in-and-read': 'Sign in and read', 'order-by-post': 'Order by post', 'order-online': 'Order online', subscription: 'Use a subscription', membership: 'Join a society', dna: 'Take a DNA test', 'ask-family': 'Ask the family', 'visit-in-person': 'Visit', 'phone-or-email': 'Telephone or write', 'free-online-retry': 'Try again online' };
const KIND_ORDER = ['order-by-post', 'order-online', 'ask-family', 'sign-in-and-read', 'visit-in-person', 'phone-or-email', 'subscription', 'membership', 'dna', 'free-online-retry'];
const VALUE: Record<string, string> = { decisive: 'Decisive', high: 'High value', medium: 'Worth doing', low: 'When there is time' };
const STATUS: Record<string, string> = { open: 'Open', taken: 'Taken', reported: 'Reported, waiting for review', done: 'Done', 'set aside': 'Set aside' };
const REPORT_NOTE = 'An administrator reviews every report before anything joins the family record.';
const STATIC_NOTE = 'This copy of the record is for reading. To take one of these on, leave a note or send what you found, sign in on the family site: reports are made there, and an administrator reviews each one before it joins the record.';
function kindWord(k: string | null | undefined): string { return (k && KIND[k]) || k || ''; }
/* who can do it, as a handful of groups to filter by (the action itself keeps the exact words) */
function whoGroup(who: string | undefined): string {
  const w = String(who || 'anyone').toLowerCase();
  if (/account|subscri|library card|\bmember\b|\buser\b/.test(w) && !/^anyone \(/.test(w)) return 'Someone with an account or a library card';
  if (/^any(one)?\b/.test(w) && !/^any (relative|descendant)/.test(w)) return 'Anyone';
  if (/descendant|next of kin|relative|cousin/.test(w)) return 'A descendant or next of kin';
  if (/near|local|in person/.test(w)) return 'Someone nearby';
  if (/male-line|female-line|line\b/.test(w)) return 'Someone of a particular line';
  return 'Someone in particular';
}
/* `from` says where in the research an action was noted (file and branch references): shown only as the branches' names */
function noted(a: ActionBase): string {
  const text = (a.from || []).join(' | '), names: string[] = [];
  (st.meta.branches || []).forEach((b) => { if (new RegExp('(^|[^a-z0-9-])' + b.id + '($|[^a-z0-9-])').test(text)) names.push(b.label); });
  return names.join('; ');
}
function closed(a: Action): boolean { return a.state.status === 'done' || a.state.status === 'set aside'; }
function statusPill(a: Action): string { const s = a.state.status; return '<span class="status act-st ' + esc(s.replace(' ', '-')) + '">' + esc(s === 'taken' && a.state.takenBy ? (a.state.takenBy.mine ? 'Taken by you' : 'Taken by ' + a.state.takenBy.name) : STATUS[s] || s) + '</span>'; }
function meta(a: ActionBase): string {
  const rows: [string, string | undefined][] = [['Cost', a.cost], ['Time', a.time], ['Who can do it', a.who]];
  return '<dl class="act-meta">' + rows.filter((r) => r[1]).map((r) => '<div><dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd></div>').join('') + '</dl>';
}
function whereHtml(w: ActionWhere | null | undefined): string {
  if (!w) return '';
  const bits = [w.institution ? '<b>' + esc(w.institution) + '</b>' : '', esc(w.address || ''), w.phone ? 'Telephone ' + esc(w.phone) : '', out(w.url, 'Open its page <span aria-hidden="true">↗</span>')].filter(Boolean);
  return bits.length ? '<p class="act-where">' + bits.join('<br>') + '</p>' : '';
}
function how(a: ActionBase): string {
  const steps = a.steps || [], bring = a.bring_back || [];
  return (steps.length ? '<h4 class="h3">Steps</h4><ol class="act-steps">' + steps.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ol>' : '') +
    (bring.length ? '<h4 class="h3">What to bring back</h4><ul class="act-bring">' + bring.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') +
    (whereHtml(a.where) ? '<h4 class="h3">Where</h4>' + whereHtml(a.where) : '');
}
function card(a: Action): string {
  return '<article class="act val-' + esc(a.value) + (closed(a) ? ' closed' : '') + '" data-id="' + esc(a.id) + '"><p class="eyebrow">' + esc(kindWord(a.kind)) + ' <span class="act-val">' + esc(VALUE[a.value] || '') + '</span></p>' +
    (st.api && a.state.status !== 'open' ? statusPill(a) : '') +
    '<h3><a href="#help-' + esc(a.id) + '">' + esc(a.title) + '</a></h3>' + (a.question ? '<p class="act-q">' + esc(a.question) + '</p>' : '') +
    ((a.settles || []).length ? '<p class="act-who"><span>Concerns</span> ' + people(a.settles) + '</p>' : '') + meta(a) +
    (how(a) ? '<details class="act-how"><summary>Steps, what to bring back and where<span class="sr"> for ' + esc(a.title) + '</span></summary>' + how(a) + '</details>' : '') +
    '<p class="actions">' + (st.api && !closed(a) ? (a.state.takenBy ? '' : '<button type="button" class="btn small" data-take="' + esc(a.id) + '">I’ll take this</button>') + '<a class="btn quiet small" href="#help-' + esc(a.id) + '">' + (a.state.takenBy && a.state.takenBy.mine ? 'Report what you found' : 'Open') + '</a>' : '<a class="btn quiet small" href="#help-' + esc(a.id) + '">Open</a>') + '</p></article>';
}
function resourceCard(r: ActionResource, used: number): string {
  const free = r.free_ways || [], start = r.how_to_start || [];
  return '<article class="res" id="res-' + esc(r.id) + '"><p class="eyebrow">' + esc(r.kind || '') + '</p><h3>' + (out(r.url, esc(r.name)) || esc(r.name)) + '</h3>' + (r.what ? '<p>' + esc(r.what) + '</p>' : '') +
    '<dl class="facts small"><dt>Cost</dt><dd>' + esc(r.cost || 'Not stated') + (r.cost_checked ? ' <span class="note">as checked on ' + esc(day(r.cost_checked)) + '</span>' : '') + '</dd>' +
    (free.length ? '<dt>Free ways in</dt><dd><ul class="svc-ul">' + free.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></dd>' : '') +
    (start.length ? '<dt>How to start</dt><dd><ol class="svc-ul">' + start.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ol></dd>' : '') +
    (r.notes ? '<dt>Note</dt><dd>' + esc(r.notes) + '</dd>' : '') + '</dl>' + (used ? '<p class="note">Used by ' + plural(used, 'action', 'actions') + ' on this list.</p>' : '') + '</article>';
}

/* ---------- on a profile ---------- */
v.actionsBlock = (list) => {
  return '<section><h2 class="h3">What would help</h2><ul class="see-list help-list">' + list.map((a) => {
    return '<li><b><a href="#help-' + esc(a.id) + '">' + esc(a.title) + '</a></b><span class="see-where">' + esc([kindWord(a.kind), VALUE[a.value], a.cost, a.time].filter(Boolean).join(' · ')) + (st.api && a.status && a.status !== 'open' ? ' · ' + esc(STATUS[a.status] || a.status) : '') + '</span>' + (a.question ? '<span>' + esc(a.question) + '</span>' : '') + '</li>';
  }).join('') + '</ul><p class="note"><a href="#help">Everything on the help-wanted list</a></p></section>';
};

/* ---------- the list ---------- */
/* the list, with whom its steps concern: a card names each, and links to the address their name makes */
function readActions(): Promise<ActionsData> {
  return store.actions().then((d) => A.need(d.actions.flatMap((a) => (a.settles || []).map((q) => q.id))).then(() => d));
}
v.help = (seq) => {
  u.pageWhile('Help wanted', 'Fetching the help-wanted list…', readActions(), { shape: 'cards', count: 4 }).then((d) => { if (A.current(seq)) drawList(d); }, (e: StoreError) => { if (A.current(seq)) u.problem('The help-wanted list could not be opened', e, () => { A.route(); }); });
};
function drawList(d: ActionsData): void {
  const blank: HelpFilter = { kind: '', branch: '', who: '', status: 'todo' }, f = st.hf = Object.assign(blank, st.hf || {});
  let all = d.actions;
  const count = (fn: (a: Action) => boolean): number => all.filter(fn).length;
  const kinds = KIND_ORDER.concat(Object.keys(KIND).filter((k) => KIND_ORDER.indexOf(k) < 0)).filter((k) => count((a) => a.kind === k));
  const branches = (st.meta.branches || []).filter((b) => count((a) => (a.branches || []).indexOf(b.id) >= 0));
  const whos: string[] = []; all.forEach((a) => { const g = whoGroup(a.who); if (whos.indexOf(g) < 0) whos.push(g); });
  const statuses: [string, string][] = [['todo', 'Still to do'], ['open', 'Open: nobody has it yet'], ['taken', 'Taken'], ['reported', 'Reported, waiting for review'], ['done', 'Done'], ['set aside', 'Set aside'], ['all', 'Everything']];
  const opt = (list: [string, string][], cur: string): string => list.map((x) => '<option value="' + esc(x[0]) + '"' + (x[0] === cur ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('');
  show('<div class="wrap"><div class="page-h"><h1>Help wanted</h1><p>' + (all.length ? 'The research keeps reaching points only a person can get past: a record behind a sign-in, a certificate that must be ordered, a relative to ask, a cemetery office to telephone. Here are ' + plural(all.length, 'such step', 'such steps') + ', the ones that would settle the most first. Each says exactly what to do and what to bring back.' : 'Nothing is on the list yet. When the research reaches a point only a person can get past, the step will be set out here.') + '</p>' +
    (st.api ? '' : '<p class="act-static">' + esc(STATIC_NOTE) + '</p>') + '</div>' +
    (all.length ? '<div class="filters"><label class="sr" for="hf-k">Kind of step</label><select id="hf-k"><option value="">Every kind of step</option>' + opt(kinds.map((k): [string, string] => [k, KIND[k] + ' (' + count((a) => a.kind === k) + ')']), f.kind) + '</select>' +
      '<label class="sr" for="hf-b">Branch of the family</label><select id="hf-b"><option value="">Every branch</option>' + opt(branches.map((b): [string, string] => [b.id, b.label]), f.branch) + '</select>' +
      '<label class="sr" for="hf-w">Who can do it</label><select id="hf-w"><option value="">Whoever can do it</option>' + opt(whos.map((w): [string, string] => [w, 'Can be done by: ' + w.charAt(0).toLowerCase() + w.slice(1)]), f.who) + '</select>' +
      (st.api ? '<label class="sr" for="hf-s">Status</label><select id="hf-s">' + opt(statuses, f.status) + '</select>' : '') +
      (st.api ? '<a class="btn quiet" href="#help-new">Suggest something we should do</a>' : '') + '</div>' : (st.api ? '<p><a class="btn" href="#help-new">Suggest something we should do</a></p>' : '')) +
    '<p class="note" id="hf-n" aria-live="polite"></p><p class="form-err" id="hf-err" role="alert" tabindex="-1" hidden></p><div id="hf-body"></div>' +
    (d.resources.length ? '<section class="res-sec" id="hf-res"><div class="section-h"><h2>Resources</h2><span class="note">What each subscription, archive and test holds for this family, what it costs, and the free ways in</span></div><div class="res-grid">' +
      d.resources.map((r) => resourceCard(r, count((a) => a.resource === r.id))).join('') + '</div></section>' : '') + '</div>');
  function draw(): void {
    const list = all.filter((a) => {
      if (f.kind && a.kind !== f.kind) return false;
      if (f.branch && !a.whole && (a.branches || []).indexOf(f.branch) < 0) return false;
      if (f.who && whoGroup(a.who) !== f.who) return false;
      if (!st.api || f.status === 'all') return true;
      return f.status === 'todo' ? !closed(a) : a.state.status === f.status;
    });
    const lead = list.filter((a) => a.value === 'decisive' || a.value === 'high'), rest = list.filter((a) => lead.indexOf(a) < 0);
    u.el('hf-body').innerHTML = (lead.length ? '<div class="section-h act-h"><h2>What would settle the most</h2><span class="note">' + plural(lead.length, 'step', 'steps') + ' that are decisive or of high value</span></div><div class="act-grid">' + lead.map(card).join('') + '</div>' : '') +
      (rest.length ? '<div class="section-h act-h"><h2>Also worth doing</h2><span class="note">' + plural(rest.length, 'step', 'steps') + '</span></div><div class="act-grid">' + rest.map(card).join('') + '</div>' : '') +
      (!list.length && all.length ? '<p class="note">Nothing on the list matches these filters.</p>' : '');
    u.el('hf-n').textContent = all.length ? 'Showing ' + list.length + ' of ' + plural(all.length, 'step', 'steps') + (d.updated ? ' · list last revised ' + day(d.updated) : '') : '';
  }
  /* the filters are only on the page when there is something to filter (and the status only in api mode) */
  const filters: [string, keyof HelpFilter][] = [['hf-k', 'kind'], ['hf-b', 'branch'], ['hf-w', 'who'], ['hf-s', 'status']];
  filters.forEach((x) => { const el = u.$(x[0], HTMLSelectElement); if (el) el.addEventListener('change', () => { f[x[1]] = el.value; draw(); }); });
  u.el('hf-body').addEventListener('click', (e) => {
    const b = u.hit(e, '[data-take]'); if (!b) return;
    u.busy(b, true, 'Taking…'); u.el('hf-err').hidden = true;
    store.takeAction(b.dataset.take || '').then((a) => {
      const i = all.findIndex((x) => x.id === a.id); if (i >= 0) all[i] = a;
      draw();
      const next = u.main.querySelector<HTMLElement>('[data-id="' + a.id + '"] .actions a'); if (next) next.focus();
    }, (err: StoreError) => { u.busy(b, false); const box = u.el('hf-err'); box.textContent = err.message; box.hidden = false; box.focus(); if (err.code === 'already_taken') readActions().then((d2) => { all = d2.actions; draw(); }, () => { }); });
  });
  draw(); u.title('Help wanted');
}

/* ---------- attachments: a file input that sends each file as soon as it is chosen; the list keeps the page order ---------- */
const MAX_BYTES = 15 * 1024 * 1024, TYPES: Record<string, 1> = { 'image/jpeg': 1, 'image/png': 1, 'image/tiff': 1, 'application/pdf': 1 };
function size(n: number): string { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
/* a file on its way: its upload id once it has arrived, or what went wrong */
interface Sending {
  name: string;
  size: number;
  state: 'sending' | 'ok' | 'failed';
  id: string;
  error: string;
}
A.uploader = (box, o) => {
  const id = o.id, files: Sending[] = [];
  let sending = 0;
  box.innerHTML = '<fieldset class="group"><legend>Scans and photographs <span class="opt">(optional)</span></legend><p class="hint" id="' + id + '-hint">JPEG, PNG or TIFF pictures, or a PDF, up to 15 MB each. Scans of one source go in page order: the first file is page 1, and “Move up” and “Move down” change the order. Until an administrator approves what you send, only you and the administrators can open them.</p>' +
    '<input type="file" id="' + id + '" multiple accept="image/jpeg,image/png,image/tiff,application/pdf" aria-describedby="' + id + '-hint ' + id + '-err"><ol class="up-list up-order" id="' + id + '-list" aria-label="Attached files, in page order"></ol><p class="sr" id="' + id + '-say" role="status" aria-live="polite"></p><p class="field-err" id="' + id + '-err" hidden></p></fieldset>';
  const input = u.el(id, HTMLInputElement), list = u.el(id + '-list'), err = u.el(id + '-err'), status = u.el(id + '-say');
  /* the files that count as pages: everything but the ones that could not be sent */
  function pages(): Sending[] { return files.filter((f) => f.state !== 'failed'); }
  function say(text: string): void { if (status.isConnected) status.textContent = text; }
  function draw(): void {
    const good = pages();
    list.innerHTML = files.map((f, i) => {
      const page = good.indexOf(f), named = '<span class="sr"> ' + esc(f.name) + '</span>';
      return '<li class="' + esc(f.state) + '">' + (page >= 0 ? '<span class="up-p">Page ' + (page + 1) + '</span>' : '') + '<span class="up-n">' + esc(f.name) + '</span><span class="up-s">' + esc(size(f.size)) + ' · ' + (f.state === 'sending' ? 'Sending…' : f.state === 'failed' ? esc(f.error) : 'Attached · reference <code>' + esc(f.id) + '</code>') + '</span><span class="up-b">' +
        (files.length > 1 ? '<button type="button" class="btn quiet small" data-mv="-1" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + '>Move up' + named + '</button><button type="button" class="btn quiet small" data-mv="1" data-i="' + i + '"' + (i === files.length - 1 ? ' disabled' : '') + '>Move down' + named + '</button>' : '') +
        (f.state === 'sending' ? '' : '<button type="button" class="btn quiet small" data-rm="' + i + '">Remove' + named + '</button>') + '</span></li>';
    }).join('');
  }
  input.addEventListener('change', () => {
    err.hidden = true; const problems: string[] = [];
    Array.from(input.files || []).forEach((file) => {
      if (!TYPES[file.type]) { problems.push(file.name + ' is not a JPEG, a PNG, a TIFF or a PDF.'); return; }
      if (file.size > MAX_BYTES) { problems.push(file.name + ' is ' + size(file.size) + '; the limit is 15 MB.'); return; }
      if (!file.size) { problems.push(file.name + ' is empty.'); return; }
      if (files.filter((x) => x.state !== 'failed').length >= 10) { problems.push('At most 10 files can be attached.'); return; }
      const rec: Sending = { name: file.name, size: file.size, state: 'sending', id: '', error: '' }; files.push(rec); sending++;
      store.upload(file).then((up) => { rec.id = up.id; rec.name = up.name; rec.state = 'ok'; }, (e: StoreError) => { rec.state = 'failed'; rec.error = e.message; }).then(() => {
        sending--;
        if (!list.isConnected || files.indexOf(rec) < 0) return;
        /* the list is drawn again: the button the person was on keeps the focus */
        const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null, sel = had ? (had.dataset.rm != null ? '[data-rm="' + had.dataset.rm + '"]' : '[data-mv="' + had.dataset.mv + '"][data-i="' + had.dataset.i + '"]') : '';
        draw();
        const back = sel ? list.querySelector<HTMLElement>(sel) : null; if (back) back.focus();
        say(rec.state === 'ok' ? rec.name + ' is attached as page ' + (pages().indexOf(rec) + 1) + ' of ' + pages().length + '.' : rec.name + ' could not be sent: ' + rec.error);
      });
    });
    input.value = '';
    if (problems.length) { err.textContent = problems.join(' '); err.hidden = false; }
    draw();
  });
  list.addEventListener('click', (e) => {
    const rm = u.hit(e, '[data-rm]'), mv = u.hit(e, '[data-mv]');
    if (rm) { const gone = files.splice(Number(rm.dataset.rm), 1)[0]; draw(); input.focus(); if (gone) say(gone.name + ' was removed.' + (pages().length ? ' ' + pages().length + (pages().length === 1 ? ' file is' : ' files are') + ' attached.' : '')); return; }
    if (!mv) return;
    const i = Number(mv.dataset.i), by = Number(mv.dataset.mv), j = i + by, f = files[i];
    if (!f || j < 0 || j >= files.length) return;
    files[i] = files[j]; files[j] = f;
    draw();
    /* the focus stays with the file that moved: on the same button, or on the other one at an end of the list */
    const same = list.querySelector<HTMLButtonElement>('[data-mv="' + by + '"][data-i="' + j + '"]'), other = list.querySelector<HTMLButtonElement>('[data-mv="' + -by + '"][data-i="' + j + '"]');
    if (same && !same.disabled) same.focus(); else if (other) other.focus();
    const page = pages().indexOf(f);
    say(page >= 0 ? f.name + ' is now page ' + (page + 1) + ' of ' + pages().length + '.' : f.name + ' moved ' + (by < 0 ? 'up' : 'down') + '.');
  });
  /* in the order shown: the order of the upload ids is the page order of the scans */
  return { ids: () => files.filter((f) => f.state === 'ok').map((f) => f.id), busy: () => sending > 0, input };
};
/* attachments of a suggestion, as download links (they never open as a page) */
A.attachmentList = (list) => {
  const files = list || [];
  return files.length ? '<p class="fam-label">Attached</p><ul class="up-list plain">' + files.map((x) => '<li><a href="' + esc(store.uploadHref(x.id)) + '" target="_blank" rel="noopener" data-copy>' + esc(x.name) + '</a><span class="up-s">' + esc(size(x.size || 0)) + ' · downloads to your device</span></li>').join('') + '</ul>' : '';
};
/* source rows as in the suggest form: title, then a web address or a citation, and a quote */
A.sourceRows = sourceRows;
function sourceRows(box: HTMLElement, prefix: string): SourceRows {
  let n = 0;
  function row(): number {
    const i = ++n, el = document.createElement('div'); el.className = 'rowset src'; el.dataset.i = String(i);
    el.innerHTML = '<p class="rowset-h">Source</p>' + field({ id: prefix + 't-' + i, label: 'Title', hint: i === 1 ? 'What it is, for example “Death certificate no. 1234, county register office, 1868”.' : '' }) + '<div class="two">' + field({ id: prefix + 'u-' + i, label: 'Web address', type: 'url', hint: 'Starting with https://', attrs: ' inputmode="url" autocomplete="url" spellcheck="false" maxlength="1000"' }) + field({ id: prefix + 'c-' + i, label: 'Or a citation' }) + '</div>' +
      field({ id: prefix + 'q-' + i, label: 'Quote from the source', optional: true, textarea: true, rows: 2 }) + '<button type="button" class="btn quiet small rm">Remove this source</button>';
    const rm = el.querySelector('.rm');
    if (rm) rm.addEventListener('click', () => { if (box.children.length > 1) el.remove(); else el.querySelectorAll('input,textarea').forEach((x) => { if (x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement) x.value = ''; }); });
    box.appendChild(el); return i;
  }
  const first = row();
  return {
    /* puts a source in the first row when nothing has been typed there (the page that was searched, say) */
    fill: (title, url) => { const t = u.$(prefix + 't-' + first, HTMLInputElement), w = u.$(prefix + 'u-' + first, HTMLInputElement); if (t && w && !t.value && !w.value && !val(prefix + 'c-' + first)) { t.value = title || ''; w.value = u.safeUrl(url) || ''; } },
    add: () => { const i = row(); u.el(prefix + 't-' + i).focus(); },
    /* → {sources:[…], errors:[{id,msg}]} */
    read: () => {
      const srcs: SuggestionSource[] = [], errs: FormError[] = [];
      let good = 0, firstI: string | undefined | null = null;
      box.querySelectorAll<HTMLElement>('.src').forEach((r, k) => {
        const i = r.dataset.i, s = { title: val(prefix + 't-' + i), url: val(prefix + 'u-' + i), citation: val(prefix + 'c-' + i), quote: val(prefix + 'q-' + i) }, label = 'Source ' + (k + 1);
        if (firstI === null) firstI = i;
        if (!s.title && !s.url && !s.citation && !s.quote) return;
        if (!s.title) errs.push({ id: prefix + 't-' + i, msg: label + ': give it a title.' });
        if (!s.url && !s.citation) errs.push({ id: prefix + 'u-' + i, msg: label + ': add a web address or a citation.' });
        if (s.url && !u.safeUrl(s.url)) errs.push({ id: prefix + 'u-' + i, msg: label + ': the web address should start with https:// or http://.' });
        if (s.title && (s.citation || u.safeUrl(s.url))) good++;
        const o: SuggestionSource = { title: s.title }; if (s.url) o.url = s.url; if (s.citation) o.citation = s.citation; if (s.quote) o.quote = s.quote; srcs.push(o);
      });
      if (!good && !errs.length) errs.push({ id: prefix + 't-' + firstI, msg: 'Add at least one source: a title plus a web address or a citation. A report without a source cannot be reviewed.' });
      return { sources: srcs.filter((s) => s.title), errors: errs };
    },
  };
}

/* ---------- one action ---------- */
/* one action, with everyone its page draws: whom it concerns, and whoever the reports so far name */
function readAction(id: string): Promise<ActionDetail> {
  return store.action(id).then((d) => A.need([...(d.action.settles || []).map((q) => q.id), ...(d.reports || []).flatMap(suggestionPeople)]).then(() => d));
}
v.helpAction = (id, seq) => {
  u.whileLoading(u.main, 'Opening the step…', readAction(id), { shape: 'lines', count: 6 }).then((d) => { if (A.current(seq)) drawAction(d, seq); },
    (e: StoreError) => { if (A.current(seq)) u.problem(e.status === 404 ? 'Not on the list' : 'This step could not be opened', e.status === 404 ? { message: 'That step is not on the help-wanted list. It may have been finished and taken off.' } : e, e.status === 404 ? null : () => { A.route(); }); });
};
function drawAction(d: ActionDetail, seq: number): void {
  const a = d.action, r = d.resource, admin = st.api && st.user && st.user.isAdmin, mine = a.state.takenBy && a.state.takenBy.mine;
  const side: { side?: string } = (a.settles[0] && st.P[a.settles[0].id]) || {};
  const branchNames = a.whole ? ['The whole family'] : (a.branches || []).map((b) => { const g = st.GROUP[b]; return g ? g.label : undefined; }).filter(Boolean);
  const settles = a.settles || [], steps = a.steps || [], bring = a.bring_back || [], walls = d.walls || [];
  show('<div class="wrap narrow"><article class="act-page ' + u.sideClass(side) + ' val-' + esc(a.value) + '"><p class="act-back"><a href="#help">← Help wanted</a></p>' +
    '<p class="eyebrow">' + esc(kindWord(a.kind)) + ' <span class="act-val">' + esc(VALUE[a.value] || '') + '</span>' + (branchNames.length ? ' · ' + esc(branchNames.join(', ')) : '') + '</p><h1>' + esc(a.title) + '</h1>' +
    (a.question ? '<p class="p-summary">' + esc(a.question) + '</p>' : '') + (st.api ? '<p class="act-state" id="ha-state"></p>' : '<p class="act-static">' + esc(STATIC_NOTE) + '</p>') +
    (settles.length ? '<section><h2 class="h3">Who it concerns</h2><div class="act-cast">' + settles.map((q) => { const p = st.P[q.id]; return p ? u.chip(p, [u.when(p), u.relOf(p)].filter(Boolean).join(' · ')) : ''; }).join('') + '</div>' +
      (walls.length ? '<ul class="plain act-walls">' + walls.map((w) => '<li>The trail stops at ' + esc(w.name) + ': <a href="#wall-' + esc(w.id) + '">see what has been searched already</a></li>').join('') + '</ul>' : '') + '</section>' : '') +
    (a.value_why || a.unlocks ? '<section><h2 class="h3">Why it matters</h2><div class="prose">' + (a.value_why ? '<p>' + esc(a.value_why) + '</p>' : '') + (a.unlocks ? '<p><b>If it comes back as hoped:</b> ' + esc(a.unlocks) + '</p>' : '') + '</div></section>' : '') +
    '<section>' + meta(a) + '</section>' +
    (steps.length ? '<section><h2 class="h3">Steps</h2><ol class="act-steps big">' + steps.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ol></section>' : '') +
    (bring.length ? '<section><h2 class="h3">What to bring back</h2><ul class="act-bring">' + bring.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></section>' : '') +
    (whereHtml(a.where) ? '<section><h2 class="h3">Where</h2>' + whereHtml(a.where) + '</section>' : '') +
    (r ? '<section><h2 class="h3">The resource it uses</h2>' + resourceCard(r, 0) + '</section>' : '') +
    (noted(a) ? '<p class="note act-from">Noted in the research for: ' + esc(noted(a)) + '</p>' : '') +
    (a.checked || a.checked_note || a.proposedBy ? '<p class="changes">' + (a.proposedBy ? '<b>Suggested by ' + esc(a.proposedBy) + '.</b> ' : '') + (a.checked ? '<b>Instructions checked ' + esc(day(a.checked)) + '.</b> ' : '') + esc(a.checked_note || '') + (a.edited ? ' Reworded by an administrator since.' : '') + '</p>' : '') +
    (st.api ? '<section id="ha-report"></section><section id="ha-reports"></section><section id="ha-notes"></section>' + (admin ? '<section id="ha-admin"></section>' : '') : '') + '</article></div>');
  u.title(a.title);
  if (!st.api) return;

  function reload(): void { readAction(a.id).then((d2) => { if (A.current(seq)) drawAction(d2, seq); }, () => { A.route(); }); }
  /* --- state: who has it --- */
  function drawState(): void {
    const box = u.el('ha-state'), s = a.state;
    box.innerHTML = statusPill(a) + ' <span>' + (s.status === 'done' ? 'This has been done.' : s.status === 'set aside' ? 'This has been set aside.' : s.takenBy ? (s.takenBy.mine ? 'You took this' : esc(s.takenBy.name) + ' took this') + (s.takenAt ? ' on ' + esc(u.date(s.takenAt)) : '') + '.' : s.status === 'reported' ? 'A report is waiting for an administrator; more are welcome.' : 'Nobody has taken this yet.') + (s.statusNote ? ' ' + esc(s.statusNote) : '') + '</span> ' +
      (closed(a) ? '' : s.takenBy ? (s.takenBy.mine || admin ? '<button type="button" class="btn quiet small" id="ha-release">' + (s.takenBy.mine ? 'Hand it back' : 'Release it') + '</button>' : '') : '<button type="button" class="btn small" id="ha-take">I’ll take this</button>') + '<span class="field-err" id="ha-state-err" role="alert" hidden></span>';
    const go = (btn: HTMLElement | null, fn: (id: string) => Promise<unknown>, label: string): void => { if (!btn) return; btn.addEventListener('click', () => { u.busy(btn, true, label); fn(a.id).then(reload, (e: StoreError) => { u.busy(btn, false); const x = u.el('ha-state-err'); x.textContent = ' ' + e.message; x.hidden = false; }); }); };
    go(u.$('ha-take'), (id) => store.takeAction(id), 'Taking…'); go(u.$('ha-release'), (id) => store.releaseAction(id), 'Handing back…');
  }
  drawState();

  /* --- report what you found: a form built from bring_back --- */
  function drawReport(): void {
    const box = u.el('ha-report'), ask = bring;
    if (closed(a)) { box.innerHTML = ''; return; }
    box.innerHTML = '<h2 class="h3">Report what you found</h2><p class="note">' + esc(REPORT_NOTE) + ' Write names, dates and places exactly as the document has them, and say what could not be read.</p><p><button type="button" class="btn' + (mine ? '' : ' quiet') + '" id="ha-open" aria-expanded="false" aria-controls="f-rp">Report what you found</button></p>' +
      '<form id="f-rp" class="form panel" novalidate hidden>' + u.formTop() + '<div id="rp-scope" class="scope-msg" aria-live="polite"></div><fieldset class="bare" id="rp-rest">' +
      (a.settles.length > 1 ? field({ id: 'rp-person', label: 'Which person is this about', options: a.settles.map((q): [string, string] => [q.id, q.name]), hint: 'The report is filed on this person’s profile.' }) : '') +
      (ask.length ? '<fieldset class="group"><legend>What you brought back</legend>' + ask.map((x, i) => field({ id: 'rp-a-' + i, label: x, textarea: true, rows: 2, optional: true })).join('') + '</fieldset>' : '') +
      field({ id: 'rp-details', label: ask.length ? 'Anything else' : 'What you found', textarea: true, rows: 4, optional: ask.length > 0, hint: 'How you did it, what was not there, how sure the reading is.' }) +
      '<fieldset class="group"><legend>Sources <span class="req">(at least one)</span></legend><p class="hint">Where the information came from: the certificate, the page, the person who told you. Each needs a title and either a web address or a citation.</p><div id="rp-srcs"></div><button type="button" class="btn quiet small" id="rp-src-add">Add another source</button></fieldset>' +
      '<div id="rp-up"></div><p class="act-review">' + esc(REPORT_NOTE) + '</p><div class="actions"><button class="btn" type="submit" id="rp-go">Send the report for review</button><button type="button" class="btn quiet" id="rp-cancel">Not now</button></div></fieldset></form>';
    const form = u.el('f-rp'), open = u.el('ha-open'), rest = u.el('rp-rest', HTMLFieldSetElement), sbox = u.el('rp-scope'), rows = sourceRows(u.el('rp-srcs'), 'rp-s'), up = A.uploader(u.el('rp-up'), { id: 'rp-files' });
    /* the choice of a person (it is only on the form when the step concerns more than one) */
    const person = a.settles.length > 1 ? u.el('rp-person', HTMLSelectElement) : null;
    let scopeSeq = 0;
    function scope(): void {
      const pid = person ? person.value : a.settles[0] ? a.settles[0].id : undefined, n = ++scopeSeq;
      rest.disabled = false; sbox.innerHTML = '';
      if (!pid) return;
      u.whileLoading(sbox, 'Checking whether this branch is open for research…', store.researchScope(pid), { shape: 'note' }).then((rs) => { if (n !== scopeSeq) return; const shut = rs && rs.open === false; rest.disabled = shut; sbox.innerHTML = shut ? v.researchLine(rs) : ''; }, () => { });
    }
    function toggle(on: boolean): void { form.hidden = !on; open.setAttribute('aria-expanded', String(on)); open.hidden = on; if (on) { scope(); (form.querySelector<HTMLElement>('textarea, select') || form).focus(); } else open.focus(); }
    open.addEventListener('click', () => { toggle(true); });
    u.el('rp-cancel').addEventListener('click', () => { toggle(false); });
    u.el('rp-src-add').addEventListener('click', rows.add);
    if (person) person.addEventListener('change', scope);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const answers = ask.map((x, i) => val('rp-a-' + i)), details = val('rp-details'), src = rows.read(), errs = src.errors.slice();
      if (!answers.some(Boolean) && !details) errs.unshift({ id: ask.length ? 'rp-a-0' : 'rp-details', msg: 'Say what you found: fill in at least one of the things to bring back, or write it under “' + (ask.length ? 'Anything else' : 'What you found') + '”.' });
      if (up.busy()) errs.push({ id: 'rp-files', msg: 'A file is still being sent. Wait a moment and send the report again.' });
      if (u.showErrors(form, errs)) return;
      const body: ActionReportInput = { answers, details, sources: src.sources, attachments: up.ids() };
      if (person) body.personId = person.value;
      const btn = u.el('rp-go'); u.busy(btn, true, 'Sending…');
      store.reportAction(a.id, body).then(() => {
        show('<div class="wrap narrow"><div class="page-h"><h1>Thank you</h1><p>Your report on “' + esc(a.title) + '” is waiting for an administrator to review it. Nothing has been added to the family record yet; you can follow it on your suggestions page.</p></div><div class="actions"><a class="btn" href="#mine">See my suggestions</a><a class="btn quiet" href="#help">Back to the help-wanted list</a></div></div>');
        u.main.focus();
      }, (e2: StoreError) => {
        u.busy(btn, false);
        if (e2.code === 'branch_closed') { sbox.innerHTML = v.researchLine({ open: false }); rest.disabled = true; }
        u.showErrors(form, [{ id: '', msg: e2.message || 'The report could not be sent. Try again.' }]);
      });
    });
  }
  drawReport();

  /* --- reports so far (your own, approved ones, and for an admin all of them) --- */
  u.el('ha-reports').innerHTML = (d.reports || []).length ? '<h2 class="h3">Reports so far</h2>' + d.reports.map((s) => {
    return '<article class="card sg st-' + esc(s.status) + '"><header class="card-h"><span class="status ' + esc(s.status) + '">' + esc(A.statusWord(s.status)) + '</span><p class="note">' + (s.mine ? 'From you' : 'From ' + esc(s.by || 'a family member')) + (s.created ? ' · sent ' + esc(u.date(s.created)) : '') + '</p></header>' +
      (s.note ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(s.note) + '</p>' : '') + A.suggestionBody(s) + '</article>';
  }).join('') : '';

  /* --- notes --- */
  function drawNotes(): void {
    const box = u.el('ha-notes'), notes = d.notes || [];
    box.innerHTML = '<h2 class="h3">Notes</h2>' + (notes.length ? '<ol class="act-notes">' + notes.map((n) => '<li><p class="note"><b>' + (n.mine ? 'You' : esc(n.by)) + '</b> · ' + esc(u.date(n.created)) + '</p><p class="sg-details">' + esc(n.text) + '</p></li>').join('') + '</ol>' : '<p class="note">No notes yet. Leave one to say you have written off for it, or what you tried.</p>') +
      '<form id="f-note" class="form" novalidate>' + u.formTop() + field({ id: 'nt-text', label: 'Add a note', textarea: true, rows: 2, hint: 'Everyone signed in can read notes. They are not part of the family record.', attrs: ' maxlength="2000"' }) + '<div class="actions"><button class="btn quiet" type="submit" id="nt-go">Add the note</button></div></form>';
    const form = u.el('f-note');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = val('nt-text');
      if (u.showErrors(form, text ? [] : [{ id: 'nt-text', msg: 'Write the note first.' }])) return;
      const btn = u.el('nt-go'); u.busy(btn, true, 'Adding…');
      store.noteAction(a.id, text).then(reload, (e2: StoreError) => { u.busy(btn, false); u.showErrors(form, [{ id: '', msg: e2.message }]); });
    });
  }
  drawNotes();

  /* --- admin: status and wording --- */
  function drawAdmin(): void {
    const box = u.el('ha-admin'), s = a.state.status;
    box.innerHTML = '<div class="panel"><h2 class="h3">For administrators</h2><form id="f-ast" class="form" novalidate>' + u.formTop() +
      field({ id: 'as-note', label: 'A word on why', optional: true, hint: 'Shown beside the status, for example “The certificate came and is on the profile”.', attrs: ' maxlength="1000"' }) +
      '<div class="actions">' + (s !== 'done' ? '<button type="button" class="btn" data-status="done">Mark as done</button>' : '') + (s !== 'set aside' ? '<button type="button" class="btn quiet" data-status="set aside">Set aside</button>' : '') + (closed(a) ? '<button type="button" class="btn quiet" data-status="open">Reopen</button>' : '') + '</div></form>' +
      '<details class="act-edit"><summary>Edit the wording</summary><form id="f-aed" class="form" novalidate>' + u.formTop() +
      field({ id: 'ae-title', label: 'Title', value: a.title, required: true }) + field({ id: 'ae-question', label: 'What it would settle', textarea: true, rows: 2, value: a.question }) +
      '<div class="three">' + field({ id: 'ae-value', label: 'Value', options: Object.keys(VALUE).map((k): [string, string] => [k, VALUE[k]]), value: a.value }) + field({ id: 'ae-cost', label: 'Cost', value: a.cost }) + field({ id: 'ae-time', label: 'Time', value: a.time }) + '</div>' +
      field({ id: 'ae-who', label: 'Who can do it', value: a.who }) + field({ id: 'ae-steps', label: 'Steps', textarea: true, rows: 5, value: steps.join('\n'), hint: 'One step on each line.' }) + field({ id: 'ae-bring', label: 'What to bring back', textarea: true, rows: 4, value: bring.join('\n'), hint: 'One thing on each line. The report form asks for each.' }) +
      '<div class="actions"><button class="btn" type="submit" id="ae-go">Save the wording</button>' + (a.edited ? '<button type="button" class="btn quiet" id="ae-reset">Go back to the built text</button>' : '') + '</div></form></details></div>';
    const sform = u.el('f-ast'), eform = u.el('f-aed');
    box.querySelectorAll<HTMLElement>('[data-status]').forEach((b) => {
      b.addEventListener('click', () => { u.busy(b, true, 'Saving…'); store.admin.actionStatus(a.id, { status: b.dataset.status || '', note: val('as-note') }).then(reload, (e: StoreError) => { u.busy(b, false); u.showErrors(sform, [{ id: '', msg: e.message }]); }); });
    });
    eform.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = val('ae-title');
      if (u.showErrors(eform, title.length >= 5 ? [] : [{ id: 'ae-title', msg: 'The title needs at least 5 characters.' }])) return;
      const btn = u.el('ae-go'); u.busy(btn, true, 'Saving…');
      store.admin.editAction(a.id, { title, question: val('ae-question'), value: u.el('ae-value', HTMLSelectElement).value, cost: val('ae-cost'), time: val('ae-time'), who: val('ae-who'), steps: u.el('ae-steps', HTMLTextAreaElement).value.split('\n'), bring_back: u.el('ae-bring', HTMLTextAreaElement).value.split('\n') }).then(reload, (e2: StoreError) => { u.busy(btn, false); u.showErrors(eform, [{ id: '', msg: e2.message }]); });
    });
    const reset = u.$('ae-reset');
    if (reset) reset.addEventListener('click', () => { store.admin.editAction(a.id, null).then(reload, (e: StoreError) => { u.showErrors(eform, [{ id: '', msg: e.message }]); }); });
  }
  if (admin) drawAdmin();
}

/* ---------- suggest something we should do ---------- */
v.helpNew = (seq) => {
  show('<div class="wrap narrow"><div class="page-h"><h1>Suggest something we should do</h1><p>Know of a record that should be ordered, a relative who should be asked, a place someone should visit? Set it out here. An administrator looks at every proposal before it joins the help-wanted list.</p></div>' +
    '<form id="f-pa" class="form panel" novalidate>' + u.formTop() +
    field({ id: 'pa-title', label: 'What should be done', required: true, hint: 'A short title, for example “Order the 1868 death certificate from the county”.', attrs: ' maxlength="200"' }) +
    field({ id: 'pa-kind', label: 'What kind of step it is', options: KIND_ORDER.map((k): [string, string] => [k, KIND[k]]), value: 'ask-family', required: true }) +
    field({ id: 'pa-question', label: 'What it would settle', textarea: true, rows: 2, required: true, attrs: ' maxlength="600"' }) +
    '<div class="field" id="pa-who-box"></div>' +
    '<div class="three">' + field({ id: 'pa-cost', label: 'Cost', optional: true, hint: 'If you know it.' }) + field({ id: 'pa-time', label: 'Time', optional: true, hint: 'How long it takes.' }) + field({ id: 'pa-who', label: 'Who can do it', optional: true, hint: 'For example “anyone”.' }) + '</div>' +
    field({ id: 'pa-steps', label: 'Steps', textarea: true, rows: 4, optional: true, hint: 'One step on each line: the office, the form, the number to quote.' }) +
    field({ id: 'pa-bring', label: 'What to bring back', textarea: true, rows: 3, optional: true, hint: 'One thing on each line.' }) +
    '<fieldset class="group"><legend>Where <span class="opt">(optional)</span></legend><div class="two">' + field({ id: 'pa-inst', label: 'Office, archive or person', attrs: ' maxlength="200" autocomplete="off"' }) + field({ id: 'pa-url', label: 'Web address', type: 'url', hint: 'Starting with https://', attrs: ' inputmode="url" autocomplete="url" spellcheck="false" maxlength="1000"' }) + '</div><div class="two">' + field({ id: 'pa-addr', label: 'Address of the office or archive', hint: 'Its postal address, as it gives it. Never a relative’s home.', attrs: ' maxlength="300" autocomplete="off"' }) + field({ id: 'pa-phone', label: 'Telephone', type: 'tel', hint: 'With the country code if it is abroad.', attrs: ' inputmode="tel" autocomplete="off" maxlength="40"' }) + '</div></fieldset>' +
    field({ id: 'pa-why', label: 'How you know about it', textarea: true, rows: 2, optional: true, hint: 'For the administrator only.' }) +
    '<div class="actions"><button class="btn" type="submit" id="pa-go">Send it to an administrator</button><a class="btn quiet" href="#help">Back to the list</a></div></form><div id="pa-mine"></div></div>');
  const form = u.el('f-pa'), pk = u.picker(u.el('pa-who-box'), { id: 'pa-person', label: 'Who it is about', optional: true, hint: 'The person in the record it would tell us about, if there is one.' });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = val('pa-title'), question = val('pa-question'), url = val('pa-url'), errs: FormError[] = [];
    if (title.length < 5) errs.push({ id: 'pa-title', msg: 'Say what should be done (at least 5 characters).' });
    if (question.length < 5) errs.push({ id: 'pa-question', msg: 'Say what it would settle.' });
    if (url && !u.safeUrl(url)) errs.push({ id: 'pa-url', msg: 'The web address should start with https:// or http://.' });
    if (u.showErrors(form, errs)) return;
    const body: ProposalInput = { title, kind: u.el('pa-kind', HTMLSelectElement).value, question, cost: val('pa-cost'), time: val('pa-time'), who: val('pa-who'), steps: u.el('pa-steps', HTMLTextAreaElement).value.split('\n'), bring_back: u.el('pa-bring', HTMLTextAreaElement).value.split('\n'), why: val('pa-why'), where: { institution: val('pa-inst'), url, address: val('pa-addr'), phone: val('pa-phone') } };
    const about = pk.get();
    if (about) body.settles = [about.id];
    const btn = u.el('pa-go'); u.busy(btn, true, 'Sending…');
    store.proposeAction(body).then(() => {
      show('<div class="wrap narrow"><div class="page-h"><h1>Thank you</h1><p>Your proposal is waiting for an administrator. If it is approved it joins the help-wanted list.</p></div><div class="actions"><a class="btn" href="#help">Back to the help-wanted list</a><a class="btn quiet" href="#help-new">Suggest something else</a></div></div>');
      u.main.focus();
    }, (e2: StoreError) => { u.busy(btn, false); u.showErrors(form, [{ id: e2.code === 'unknown_person' ? 'pa-person' : '', msg: e2.message }]); });
  });
  u.whileLoading(u.el('pa-mine'), 'Fetching what you have proposed…', store.myProposals()).then((list) => {
    const box = u.$('pa-mine');
    if (!A.current(seq) || !box || !list.length) return;
    const word: Record<string, string> = { pending: 'Waiting for an administrator', approved: 'On the list', declined: 'Not taken up' }, cls: Record<string, string> = { pending: 'pending', approved: 'approved', declined: 'rejected' };
    box.innerHTML = '<h2 class="h3" style="margin-top:28px">What you have proposed</h2>' + list.map((p) => {
      return '<article class="card st-' + cls[p.status] + '"><header class="card-h"><span class="status ' + cls[p.status] + '">' + esc(word[p.status] || p.status) + '</span><h2>' + (p.status === 'approved' ? '<a href="#help-' + esc(p.action.id) + '">' + esc(p.action.title) + '</a>' : esc(p.action.title)) + '</h2><p class="note">' + esc(kindWord(p.action.kind)) + (p.created ? ' · sent ' + esc(u.date(p.created)) : '') + '</p></header>' + (p.note ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(p.note) + '</p>' : '') + '</article>';
    }).join('');
  }, () => { });
  u.title('Suggest something we should do');
};

A.actionKind = kindWord; A.actionValue = VALUE; A.actionHow = how; A.actionMeta = meta;
