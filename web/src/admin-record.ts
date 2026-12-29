/* Api mode, admins only: the record itself. Four pages:

     #admin-people        find a person, the people hidden from members, add a person
     #admin-person-<id>   one person: names and fields, parent links and partnerships with their citations,
                          pictures, hide and unhide, merge into another row, remove for good
     #admin-sources       find, add and edit a source; its files in page order; attach an approved scan
                          (#admin-sources?upload=<id> arrives with the upload chosen)
     #admin-unsourced     the links and partnerships no source is cited for

   Nothing here is kept between a write and the next drawing: after every write the page draws what the API
   answers (the saved person from the answer of the save itself, everything else by reading the record again).
   The people and pictures a record mentions are asked for by id before it is drawn (admin-names.ts), so these
   pages load neither the index nor the pictures.
   Removing a link, a partnership or a citation asks for a reason, which the change log keeps.
   The calls and their shapes are in admin-record-api.ts. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { personPicker } from './admin.ts';
import { familyLines, familyLinesReady, linked, named, needLinks, needNames, personName } from './admin-names.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import type { FormError, Picker } from './ui.ts';
import type { Media, Person, PersonLine, StoreError, Suggestion } from './types.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import type { DateControl } from './datefield.ts';
import { placeField, placesReady, placeWire } from './placefield.ts';
import type { PlaceControl } from './placefield.ts';
import { LINK_GRADES, LINK_KINDS, recordApi } from './admin-record-api.ts';
import type { AdminLink, AdminPartnership, AdminPersonRecord, AdminPicture, CitationTarget, CopyFailure, HeldSource, HiddenMarks, LinkCitation, LinkGrade, LinkInput, LinkKind, MergePreview, MissingCopy, ModeratedKind, NewPerson, PartnershipInput, PersonFields, PersonPatch, RemovedAnswer, SourceFile, SourceInput, UnsourcedParentLink, UnsourcedPartnership } from './admin-record-api.ts';

const esc = u.esc, field = u.field, val = u.val;
type Options = readonly (readonly [string, string])[];

function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function button(root: ParentNode, selector: string): HTMLButtonElement {
  const b = root.querySelector(selector);
  if (!(b instanceof HTMLButtonElement)) throw new TypeError('The markup has no button ' + selector);
  return b;
}
/* the record changed on the server: what the rest of the app holds of it (index, pictures) is read again */
function refresh(): Promise<void> { store.invalidate(); return A.reloadIndex(); }

/* ---------- the head of every page: the admin tabs when admin.ts provides them ---------- */
const PAGES: Options = [['admin-people', 'People'], ['admin-sources', 'Sources and files'], ['admin-unsourced', 'Unsourced links']];
function head(cur: string): string {
  if ('adminTabs' in A) {
    const tabs: unknown = A.adminTabs;
    if (typeof tabs === 'function') { const out: unknown = tabs.call(A, cur); if (typeof out === 'string') return out; }
  }
  return '<div class="page-h"><h1>Admin</h1></div><nav class="seg tabs" aria-label="The record"><a href="#admin">Review queue</a>' + PAGES.map((t) => '<a href="#' + t[0] + '"' + (t[0] === cur ? ' aria-current="page"' : '') + '>' + t[1] + '</a>').join('') + '</nav>';
}

/* a message for the page a write leads to (the new person's page, the list after a removal): shown once */
let carried: { hash: string; html: string } | null = null;
function carry(hash: string, html: string): void { carried = { hash, html }; nav.go(hash.replace(/^#/, '')); }
function carriedFor(hash: string): string { const c = carried; carried = null; return c && c.hash === hash ? '<p class="flash" role="status">' + c.html + '</p>' : ''; }

/* ---------- words ---------- */
const SEX: Options = [['', 'Not recorded'], ['M', 'Male'], ['F', 'Female'], ['U', 'Unknown']];
const SIDE: Options = [['', 'Not set'], ['p', 'Father’s side'], ['m', 'Mother’s side'], ['r', 'Root']];
const STATUS: Options = [['', 'Not set'], ['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'Lead only'], ['unknown', 'Name not yet found'], ['rejected', 'Rejected']];
const KIND_WORD: Record<LinkKind, string> = { birth: 'By birth', adoptive: 'Adoptive', step: 'Step', foster: 'Foster' };
const GRADE_WORD: Record<LinkGrade, string> = { confirmed: 'Confirmed', probable: 'Probable', lead: 'Lead only', rejected: 'Rejected', alternative: 'Alternative', unknown: 'Not known' };
const PAIR_KINDS: Options = [['marriage', 'Marriage'], ['partnership', 'Partnership (not married)']];
const CHECKED: Options = [['opened', 'Opened and read'], ['earlier', 'From an earlier tree, not read again'], ['suggested', 'Sent in with a suggestion']];
const ROLE_WORD: Record<string, string> = { scan: 'Scan', 'saved-page': 'Saved copy of the page', 'page-text': 'Text of the page', pdf: 'Saved as PDF', wayback: 'Archived capture' };
/* why the site could not save the page a source cites */
const COPY_WHY: Record<CopyFailure, string> = {
  'bad-address': 'the address is not one the site may fetch (it takes https only)', 'not-public': 'the address is not on the public web', unreachable: 'the site did not answer', timeout: 'the site took too long to answer', redirects: 'the address led from one page to another without end',
  'too-large': 'the page or file is too large', status: 'the site answered with an error', 'not-found': 'the page is not there', blocked: 'the site refused an automatic visit', consent: 'the site asked for consent first', login: 'the page needs a sign-in',
  empty: 'there was next to nothing to read on the page', unsupported: 'it is not a page, a PDF or a picture', storage: 'the copy could not be stored', interrupted: 'the visit was cut short',
};
/* the fields of a person that can be hidden or removed one at a time, by their API names */
const FIELD_WORD: Options = [['born', 'Birth (date and place)'], ['died', 'Death (date and place)'], ['buried', 'Burial'], ['lived', 'Where they lived'], ['years', 'Years'], ['aka', 'Other names'], ['summary', 'Summary'], ['bio', 'Biography'], ['timeline', 'Timeline'], ['evidence', 'Evidence note'], ['wall', 'End-of-line note'], ['changes', 'Research notes'], ['src', 'Sources cited for the person'], ['media', 'Pictures'], ['photo', 'Profile picture'], ['parents', 'Parents'], ['leadParents', 'Possible parents (leads)'], ['adoptive', 'Adoptive parents'], ['steps', 'Step-parents'], ['spouses', 'Partners'], ['rel', 'Relation to the roots'], ['side', 'Side of the family'], ['group', 'Family line']];
function fieldWord(f: string): string { const hit = FIELD_WORD.find((x) => x[0] === f); return hit ? hit[1] : f; }
function gradeOf(s: string): LinkGrade | undefined { return LINK_GRADES.find((g) => g === s); }
function kindOf(s: string): LinkKind | undefined { return LINK_KINDS.find((k) => k === s); }
function gradePill(g: LinkGrade): string { return '<span class="pill ' + esc(g) + '">' + esc(GRADE_WORD[g] || g) + '</span>'; }
function size(bytes: number | null): string { return bytes == null ? '' : bytes < 1024 ? bytes + ' bytes' : bytes < 1048576 ? Math.round(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'; }
/* an option list that always holds the value the record has now */
function withCurrent(options: Options, value: string): Options { return !value || options.some((o) => o[0] === value) ? options : options.concat([[value, value]]); }
function branches(): Options { const none: [string, string][] = [['', 'Not set']]; return none.concat(familyLines().map((b): [string, string] => [b.id, b.label])); }
/* what a page with a form waits for before it is drawn, so that no list fills in afterwards: the countries of the
   record's places (placefield.ts), or, for an account with no record access, the family lines; null when nothing is */
function formsReady(): Promise<unknown> | null { return linked() ? placesReady()?.catch(() => undefined) || null : familyLinesReady(); }
function check(id: string, label: string, on?: boolean): string { return '<label class="ar-ck" for="' + id + '"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '> <span>' + label + '</span></label>'; }
const REASON_ATTRS = ' maxlength="500"';

/* ---------- small pieces the pages share ---------- */
/* a refusal that belongs to a button, not to a form: the API's message, under the button's row */
function say(btn: HTMLElement, msg: string): void {
  const host = btn.closest<HTMLElement>('.actions') || btn;
  host.parentElement?.querySelectorAll('.ar-said').forEach((e) => { e.remove(); });
  host.insertAdjacentHTML('afterend', '<p class="field-err ar-said" role="alert">' + esc(msg) + '</p>');
}
function act(btn: HTMLElement, label: string, run: () => Promise<unknown>, done: () => void): void {
  u.busy(btn, true, label);
  run().then(done, (e: StoreError) => { u.busy(btn, false); say(btn, e.message); });
}
function send(form: HTMLFormElement, btn: HTMLElement, label: string, run: () => Promise<unknown>, done: () => void, where?: (e: StoreError) => string): void {
  u.clearErrors(form); u.busy(btn, true, label);
  run().then(done, (e: StoreError) => { u.busy(btn, false); u.showErrors(form, [{ id: where ? where(e) : '', msg: e.message }]); });
}

/* One small form at a time opens under the row it belongs to; opening another closes it. */
let slot: { box: HTMLElement; opener: HTMLElement } | null = null;
function closeSlot(focus?: boolean): void {
  if (!slot) return;
  const was = slot; slot = null;
  was.box.innerHTML = ''; was.box.hidden = true; was.opener.setAttribute('aria-expanded', 'false');
  if (focus) was.opener.focus();
}
function openSlot(box: HTMLElement, opener: HTMLElement, html: string): HTMLFormElement {
  closeSlot();
  box.innerHTML = html; box.hidden = false; opener.setAttribute('aria-expanded', 'true');
  slot = { box, opener };
  const form = box.querySelector('form');
  if (!(form instanceof HTMLFormElement)) throw new TypeError('The slot has no form');
  form.querySelectorAll('.ar-cancel').forEach((b) => { b.addEventListener('click', () => { closeSlot(true); }); });
  form.scrollIntoView({ block: 'nearest' });
  return form;
}
function slotActions(go: string, id: string, danger?: boolean): string {
  return '<div class="actions"><button type="submit" class="btn' + (danger ? ' danger' : '') + '" id="' + id + '">' + go + '</button><button type="button" class="btn quiet ar-cancel">Cancel</button></div>';
}

/* ---------- sources by number or by words ---------- */
/* the sources this page has read, by number: the titles beside citations come from here */
const SRC = new Map<number, HeldSource>();
function remember(list: HeldSource[]): HeldSource[] { list.forEach((s) => { SRC.set(s.n, s); }); return list; }
function sourceByNumber(n: number): Promise<HeldSource | null> {
  const had = SRC.get(n);
  if (had) return Promise.resolve(had);
  return recordApi.source(n).then((d) => (d ? remember([{ ...d.source, citedBy: d.citedBy, citedCount: d.citedCount }])[0] : null));
}
function findSources(q: string, limit: number): Promise<{ total: number; sources: HeldSource[] }> {
  if (/^#?\d{1,7}$/.test(q)) return sourceByNumber(Number(q.replace('#', ''))).then((s) => ({ total: s ? 1 : 0, sources: s ? [s] : [] }));
  return recordApi.sources(q, limit).then((r) => ({ total: r.total, sources: remember(r.sources) }));
}
function sourceLine(s: HeldSource): string { return '<b>' + s.n + '</b> · ' + esc(s.title) + (s.kind ? ' <span class="note">· ' + esc(v.KIND_LABEL[s.kind] || s.kind) + '</span>' : ''); }

/* choosing one source in a form: type its number or words from it, then pick from the list */
interface SourcePick { get(): HeldSource | null; input: HTMLInputElement }
function sourcePicker(box: HTMLElement, id: string): SourcePick {
  const listId = id + '-list';
  let sel: HeldSource | null = null, hits: HeldSource[] = [], cur = -1, seq = 0;
  box.innerHTML = '<label for="' + id + '">Source</label><p class="hint" id="' + id + '-hint">Its number, or words from its title or from what it says.</p>' +
    '<div class="picker"><div class="picked" id="' + id + '-picked" hidden></div>' +
    '<input id="' + id + '" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + listId + '" aria-describedby="' + id + '-hint ' + id + '-err" autocomplete="off" spellcheck="false" placeholder="A number or a few words">' +
    '<div class="find-results" id="' + listId + '" role="listbox" aria-label="Matching sources" hidden></div></div><p class="field-err" id="' + id + '-err" hidden></p>';
  const input = u.el(id, HTMLInputElement), list = u.el(listId), picked = u.el(id + '-picked');
  function close(): void { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function set(s: HeldSource | null): void {
    sel = s; input.value = ''; close();
    if (s) {
      picked.innerHTML = '<span class="ar-src">' + sourceLine(s) + '</span><button type="button" class="btn quiet small" id="' + id + '-clear">Choose another source</button>';
      picked.hidden = false; input.hidden = true;
      u.el(id + '-clear').addEventListener('click', () => { set(null); input.focus(); });
    } else { picked.hidden = true; picked.innerHTML = ''; input.hidden = false; }
  }
  function mark(): void { list.querySelectorAll('[role=option]').forEach((n, i) => { n.classList.toggle('on', i === cur); n.setAttribute('aria-selected', String(i === cur)); }); if (cur >= 0) input.setAttribute('aria-activedescendant', listId + '-' + cur); }
  const run = u.debounce(() => {
    const q = input.value.trim(), n = ++seq;
    if (!q) { close(); return; }
    findSources(q, 8).then((r) => {
      if (n !== seq) return;
      hits = r.sources; cur = hits.length ? 0 : -1;
      list.innerHTML = hits.length ? hits.map((s, i) => '<div role="option" id="' + listId + '-' + i + '" class="opt-row" data-i="' + i + '"><span class="ar-src">' + sourceLine(s) + '</span></div>').join('') : '<div class="none">' + (/^#?\d+$/.test(q) ? 'No source has that number.' : 'No source matches those words.') + '</div>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true'); mark();
    }, (e: StoreError) => { if (n === seq) { list.innerHTML = '<div class="none">' + esc(e.message) + '</div>'; list.hidden = false; } });
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter') { if (!list.hidden && hits[cur]) { e.preventDefault(); set(hits[cur]); } }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; mark(); }
  });
  input.addEventListener('blur', () => { setTimeout(close, 150); });
  list.addEventListener('mousedown', (e) => { e.preventDefault(); });
  list.addEventListener('click', (e) => { const t = u.hit(e, '[data-i]'); if (t) set(hits[+(t.dataset.i || 0)]); });
  return { get: () => sel, input };
}

/* ---------- hide, and remove for good: the two small forms every kind of thing shares ---------- */
interface Moderate {
  kind: ModeratedKind;
  id: string;
  /** "this picture", "the scan of page 2" */
  what: string;
  /** What members stop seeing, for the hide form. */
  unseen: string;
  done(flash: string): void;
}
function hideForm(box: HTMLElement, opener: HTMLElement, o: Moderate): void {
  const form = openSlot(box, opener, '<form class="form" novalidate>' + u.formTop() +
    '<p class="hint">Hiding is instant and can be taken back at any time: nothing is deleted. ' + esc(o.unseen) + '</p>' +
    field({ id: 'hd-why', label: 'Reason', required: true, hint: 'Kept in the audit record.', attrs: REASON_ATTRS }) + slotActions('Hide it now', 'hd-go') + '</form>');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const why = val('hd-why');
    if (u.showErrors(form, why ? [] : [{ id: 'hd-why', msg: 'Say why this is being hidden.' }])) return;
    send(form, u.el('hd-go'), 'Hiding…', () => recordApi.hide(o.kind, o.id, why), () => { o.done(esc(cap(o.what)) + ' is hidden now. Members no longer see it; “Unhide” brings it back.'); });
  });
  u.el('hd-why').focus();
}
/* what a removal for good takes with it, in the words the dialog uses */
const NO_WAY_BACK = '<p><b>This cannot be undone.</b> To take something out of view without losing it, hide it instead.</p>';
const GONE = '<p>The rows are deleted and <b>every stored version of the files goes</b>. Earlier change-log entries lose what they kept of it: only who removed it, when and why stays.</p>' + NO_WAY_BACK;
function removedWords(r: RemovedAnswer): string {
  const parts = Object.keys(r.detail || {}).filter((k) => r.detail[k] !== 0 && r.detail[k] !== false).map((k) => esc(k.replace(/([A-Z])/g, ' $1').toLowerCase()) + ': ' + esc(r.detail[k]));
  return (r.versions ? plural(r.versions, 'stored file version', 'stored file versions') + ' deleted. ' : '') + (parts.length ? 'The API reports: ' + parts.join(', ') + '.' : '');
}
function removeForm(box: HTMLElement, opener: HTMLElement, o: Moderate): void {
  const form = openSlot(box, opener, '<form class="form" novalidate>' + u.formTop() +
    '<p class="hint">For something that should never have been in the record: it is deleted, not hidden, and cannot be brought back.</p>' +
    field({ id: 'rm-why', label: 'Reason', required: true, hint: 'Kept in the audit record. Do not repeat what is being removed.', attrs: REASON_ATTRS }) + slotActions('Remove for good…', 'rm-go', true) + '</form>');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const why = val('rm-why');
    if (u.showErrors(form, why ? [] : [{ id: 'rm-why', msg: 'Say why this is being removed.' }])) return;
    u.ask({ title: 'Remove ' + o.what + ' for good?', body: GONE, ok: 'Remove for good', cancel: 'Go back', danger: true }).then((yes) => {
      if (!yes) return;
      send(form, u.el('rm-go'), 'Removing…', () => recordApi.remove(o.kind, o.id, why).then((r) => { o.done(esc(cap(o.what)) + ' was removed for good. ' + removedWords(r)); }), () => { });
    });
  });
  u.el('rm-why').focus();
}

/* ====================================================================================================
   People: find, the hidden ones, add
   ==================================================================================================== */
function adminPeople(seq: number): void {
  const wait = formsReady();
  if (wait) void u.whileLoading(u.main, 'Opening the record…', wait, { shape: 'lines', count: 6 }).then(() => { if (A.current(seq)) drawPeople(seq); });
  else drawPeople(seq);
}
function drawPeople(seq: number): void {
  let limit = 20, n = 0;
  u.show('<div class="wrap">' + head('admin-people') + carriedFor('admin-people') +
    '<section class="panel" aria-labelledby="ap-h"><h2 id="ap-h" class="h3">Find a person</h2><p class="note">Open someone to edit their names and fields, their parents, children and partners, to hide or remove them, or to merge two rows that are one person.</p>' +
    '<div class="filters"><label class="sr" for="ap-q">Name</label><input id="ap-q" type="search" placeholder="Type a name" autocomplete="off" spellcheck="false"></div>' +
    '<p class="note" id="ap-n" aria-live="polite"></p><div id="ap-list"></div><div id="ap-hidden"></div></section>' +
    '<section class="panel" aria-labelledby="ac-h"><h2 id="ac-h" class="h3">Add a person</h2><p class="note">For someone the record does not have yet. Look for them above first: two rows for one person have to be merged afterwards. Parents, children and partners are added on the new person’s page.</p>' +
    '<form id="f-ac" class="form" novalidate>' + u.formTop() +
    '<div class="two">' + field({ id: 'ac-name', label: 'Name', required: true, hint: 'As it should read everywhere: given names, then surname.', attrs: ' maxlength="200"' }) + field({ id: 'ac-sex', label: 'Sex', options: SEX }) + '</div>' +
    dateField('ac-born-d', 'Born', false, '', { sure: true }) + placeField('ac-born-p', 'Birthplace') +
    dateField('ac-died-d', 'Died', false, '', { sure: true }) + placeField('ac-died-p', 'Place of death') +
    check('ac-living', 'Living') +
    '<div class="three">' + field({ id: 'ac-side', label: 'Side of the family', options: SIDE }) + field({ id: 'ac-group', label: 'Family line', options: branches() }) + field({ id: 'ac-status', label: 'How sure the record is', options: STATUS, value: 'probable' }) + '</div>' +
    field({ id: 'ac-why', label: 'Reason', optional: true, hint: 'Kept in the change log: where this person comes from.', attrs: REASON_ATTRS }) +
    '<div class="actions"><button class="btn" type="submit" id="ac-go">Add the person</button></div></form></section></div>');
  const q = u.el('ap-q', HTMLInputElement), box = u.el('ap-list'), count = u.el('ap-n');
  function find(): void {
    const mine = ++n, text = q.value.trim();
    u.whileLoading(box, 'Finding the people…', recordApi.people(text, limit).then((r) => needLinks(r.people.map((p) => p.id)).then(() => r)), { shape: 'rows', count: 6 }).then((r) => {
      if (!A.current(seq) || mine !== n) return;
      count.textContent = r.total ? (r.people.length < r.total ? 'Showing ' + r.people.length + ' of ' + r.total : plural(r.total, 'person', 'people')) + (text ? ' matching “' + text + '”' : ', by name') + '.' : '';
      box.innerHTML = r.people.length ? '<table class="tbl"><caption class="sr">People</caption><thead><tr><th scope="col">Name</th><th scope="col">Years</th><th scope="col">Relation</th><th scope="col">Marked</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
        r.people.map((p) => '<tr><td data-th="Name"><div><a href="#admin-person-' + esc(p.id) + '"><b>' + esc(p.name) + '</b></a></div></td><td data-th="Years">' + esc(u.when(p) || '—') + '</td><td data-th="Relation">' + esc(p.rel || '—') + '</td>' +
          '<td data-th="Marked">' + ([p.living ? 'Living' : '', p.minor ? 'Child' : ''].filter(Boolean).join(', ') || '—') + '</td>' +
          '<td class="acts"><a class="btn quiet small" href="#admin-person-' + esc(p.id) + '">Edit<span class="sr"> ' + esc(p.name) + '</span></a><a class="btn quiet small" href="#p-' + esc(p.id) + '">Profile<span class="sr"> of ' + esc(p.name) + '</span></a></td></tr>').join('') + '</tbody></table>' +
        (r.people.length < r.total && limit < 100 ? '<p><button type="button" class="btn quiet small" id="ap-more">Show more</button></p>' : r.people.length < r.total ? '<p class="note">Type more of the name to narrow the list.</p>' : '')
        : '<p class="note">' + (text ? 'No one by that name in the record. If they are hidden from members, they are in the list below.' : 'The record has no people yet.') + '</p>';
      const more = u.$('ap-more');
      if (more) more.addEventListener('click', () => { limit = 100; find(); });
    }, (e: StoreError) => { if (A.current(seq) && mine === n) { count.textContent = ''; box.innerHTML = '<p class="field-err">People could not be loaded: ' + esc(e.message) + '</p>'; } });
  }
  q.addEventListener('input', u.debounce(() => { limit = 20; find(); }, 250));
  find();
  /* hidden people are in no search (the index leaves them out), so they are listed from the hidden marks */
  recordApi.hidden().then((h) => {
    const at = u.$('ap-hidden');
    if (!A.current(seq) || !at || !h.people.length) return;
    at.innerHTML = '<p class="fam-label">Hidden from members (' + h.people.length + ')</p><ul class="up-list">' + h.people.map((p) => '<li><a href="#admin-person-' + esc(p.id) + '"><b>' + esc(p.name) + '</b></a><span class="note">hidden ' + esc(u.date(p.hiddenAt)) + (p.reason ? ': ' + esc(p.reason) : '') + '</span></li>').join('') + '</ul>';
  }, () => { });

  const form = u.el('f-ac', HTMLFormElement);
  dateWire('ac-born-d'); dateWire('ac-died-d');
  const bornDate = dateControl('ac-born-d'), diedDate = dateControl('ac-died-d'), bornAt = placeWire('ac-born-p'), diedAt = placeWire('ac-died-p');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = val('ac-name'), errs: FormError[] = name ? [] : [{ id: 'ac-name', msg: 'Give the person a name.' }];
    const bd = bornDate.check(errs, { what: 'the date of birth', maxLen: 120 }), bp = bornAt.check(errs, { what: 'the birthplace', maxLen: 200 }).text;
    const dd = diedDate.check(errs, { what: 'the date of death', maxLen: 120 }), dp = diedAt.check(errs, { what: 'the place of death', maxLen: 200 }).text;
    if (u.showErrors(form, errs)) return;
    const person: NewPerson = { name }, sex = val('ac-sex'), side = val('ac-side');
    if (sex === 'M' || sex === 'F' || sex === 'U') person.sex = sex;
    if (side === 'p' || side === 'm' || side === 'r') person.side = side;
    if (bd || bp) { person.born = {}; if (bd) person.born.d = bd; if (bp) person.born.p = bp; }
    if (dd || dp) { person.died = {}; if (dd) person.died.d = dd; if (dp) person.died.p = dp; }
    if (u.el('ac-living', HTMLInputElement).checked) person.living = 1;
    if (val('ac-group')) person.group = val('ac-group');
    if (val('ac-status')) person.status = val('ac-status');
    send(form, u.el('ac-go'), 'Adding…', () => recordApi.createPerson(person, val('ac-why') || undefined).then((p) => refresh().then(() => { carry('admin-person-' + p.id, '<b>' + esc(p.name) + '</b> was added to the record. Add their parents, children and partners below.'); })), () => { });
  });
  u.title('Admin · people');
}

/* ====================================================================================================
   One person
   ==================================================================================================== */
interface Ctx {
  seq: number;
  id: string;
  rec: AdminPersonRecord;
  /** Everything hidden now; null when that list could not be read. */
  hidden: HiddenMarks | null;
  /** The pictures members can see that this person is in, by id. */
  pictures: ReadonlyMap<string, Media>;
}
/** Where the page goes back to after a write: the section, what to say there, what to focus. */
interface After { section: string; flash?: string; focus?: string }

function nameOf(id: string): string { return personName(id); }
function lineOf(id: string): PersonLine { return named(id)?.line || { id, name: id }; }
function relatedIds(rec: AdminPersonRecord): string[] {
  const ids = new Set<string>();
  rec.parentLinks.forEach((l) => { ids.add(l.parentId); });
  rec.childLinks.forEach((l) => { ids.add(l.childId); });
  rec.partnerships.forEach((s) => { ids.add(s.a); ids.add(s.b); });
  ids.delete(rec.person.id);
  return Array.from(ids);
}
/* Who and what this record mentions: relatives, whom a step tie runs through, "Related through", and who else is in
   their pictures. → those pictures */
function lookUp(rec: AdminPersonRecord): Promise<Map<string, Media>> {
  const ids = [...relatedIds(rec), ...rec.parentLinks.concat(rec.childLinks).map((l) => l.via), rec.person.relVia];
  const shown = rec.media.filter((m) => !m.hidden).map((m) => m.id);
  return (shown.length ? recordApi.picturesById(shown) : Promise.resolve([])).then((list) => needNames(ids.concat(list.flatMap((m) => m.people || []))).then(() => new Map(list.map((m): [string, Media] => [m.id, m]))));
}

function adminPerson(seq: number, id: string, after?: After): void {
  closeSlot();
  /* the admin tabs at once; the record waits under them (after a save the page stays as it is until it is drawn again) */
  let box: HTMLElement | null = null;
  if (!after) { u.show('<div class="wrap">' + head('admin-people') + '<div id="ar-wait"></div></div>'); box = u.el('ar-wait'); }
  const stop = box ? u.wait(box, 'Opening the record…', { shape: 'lines', count: 6 }) : (): Promise<void> => Promise.resolve();
  Promise.all([recordApi.person(id), recordApi.hidden().then((h): HiddenMarks | null => h, (): HiddenMarks | null => null)]).then(([rec, hidden]) => {
    const numbers = Array.from(new Set(rec.linkCitations.map((c) => c.source)));
    return Promise.all([
      lookUp(rec),
      Promise.all(numbers.map((n) => sourceByNumber(n).then(null, () => null))),
      formsReady(),
    ]).then(([pictures]) => stop().then(() => {
      if (!A.current(seq)) return;
      drawPerson({ seq, id, rec, hidden, pictures }, after);
    }));
  }).catch((e: StoreError) => stop().then(() => {
    if (!A.current(seq)) return;
    if (e.status === 404) u.show('<div class="wrap">' + head('admin-people') + '<section class="panel"><h2 class="h3">No such person</h2><p>Nobody in the record has the id “' + esc(id) + '”. They may have been merged into another row, or removed.</p><p><a class="btn quiet" href="#admin-people">Back to People</a></p></section></div>');
    else u.problem('This record could not be opened', e, () => { adminPerson(seq, id); });
  }));
}
/* after a write: the index and the record are read again and the page is drawn from them */
function again(ctx: Ctx, after: After): void { refresh().then(() => { if (A.current(ctx.seq)) adminPerson(ctx.seq, ctx.id, after); }); }

const SECTIONS: Options = [['ar-edit', 'Names and fields'], ['ar-parents', 'Parents'], ['ar-children', 'Children'], ['ar-partners', 'Partners'], ['ar-pictures', 'Pictures'], ['ar-hide', 'Hide'], ['ar-merge', 'Merge'], ['ar-remove', 'Remove']];

function drawPerson(ctx: Ctx, after?: After): void {
  const rec = ctx.rec, p = rec.person, y = window.scrollY;
  const tags = [rec.hidden ? '<span class="ar-tag warn">Hidden from members</span>' : '', rec.hiddenFields.length ? '<span class="ar-tag warn">' + plural(rec.hiddenFields.length, 'field', 'fields') + ' hidden</span>' : '', p.living ? '<span class="ar-tag">Living</span>' : '', p.minor ? '<span class="ar-tag">Child</span>' : '',
    rec.account ? '<span class="ar-tag">Has an account: ' + esc(rec.account.email) + (rec.account.status !== 'active' ? ' (' + esc(rec.account.status) + ')' : '') + '</span>' : ''].filter(Boolean).join('');
  u.show('<div class="wrap">' + head('admin-people') + '<p class="act-back"><a href="#admin-people">← People</a></p>' +
    '<header class="ar-head"><h2 class="ar-name" id="ar-top" tabindex="-1">' + esc(p.name) + '</h2><p class="note">' + esc([u.when(p), p.rel, 'id ' + p.id].filter(Boolean).join(' · ')) + '</p>' + (tags ? '<p class="ar-tags">' + tags + '</p>' : '') +
    '<p class="actions">' + (rec.hidden ? '<span class="note">The public profile does not open while the person is hidden.</span>' : '<a class="btn quiet" href="#p-' + esc(p.id) + '">Open the public profile</a>') +
      /* somebody who can hold an account and has none */
      (!rec.hidden && !rec.account && p.living && !p.minor && !p.died ? '<button type="button" class="btn quiet" id="ar-invite">Invite to the site</button>' : '') + '</p>' +
    '<nav class="ar-jump" aria-label="On this page">' + SECTIONS.map((s) => '<button type="button" class="btn quiet small" data-jump="' + s[0] + '">' + s[1] + '</button>').join('') + '</nav></header>' +
    carriedFor('admin-person-' + ctx.id) +
    editHtml(ctx) + linksHtml(ctx) + picturesHtml(ctx) + hideHtml(ctx) + mergeHtml(ctx) + removeHtml(ctx) + '</div>');
  u.main.querySelectorAll<HTMLElement>('[data-jump]').forEach((b) => { b.addEventListener('click', () => { const h = u.el(b.dataset.jump + '-h'); h.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); h.focus({ preventScroll: true }); }); });
  const inv = u.$('ar-invite'); if (inv) inv.addEventListener('click', () => { st.inviteFor = { id: p.id, name: p.name, ...(p.years ? { years: p.years } : {}) }; nav.go('admin-invites'); });
  wireEdit(ctx); wireLinks(ctx); wirePictures(ctx); wireHide(ctx); wireMerge(ctx); wireRemove(ctx);
  u.title('Admin · ' + p.name);
  if (!after) return;
  /* back where the admin was: the section they acted in, with what happened said there */
  window.scrollTo(0, y);
  const sec = u.$(after.section), h = u.$(after.section + '-h');
  if (sec && h && after.flash) h.insertAdjacentHTML('afterend', '<p class="flash" role="status">' + after.flash + '</p>');
  const target = (after.focus && u.$(after.focus)) || h;
  if (sec) sec.scrollIntoView({ block: 'nearest' });
  if (target) { target.scrollIntoView({ block: 'nearest' }); target.focus({ preventScroll: true }); }
}
function panel(id: string, title: string, body: string, cls?: string): string {
  return '<section class="panel' + (cls ? ' ' + cls : '') + '" id="' + id + '" aria-labelledby="' + id + '-h"><h3 class="h3" id="' + id + '-h" tabindex="-1">' + title + '</h3>' + body + '</section>';
}

/* ---------- names and fields ---------- */
type Values = Record<string, string | boolean>;
function timelineText(rec: AdminPersonRecord): string { return (rec.person.timeline || []).map((e) => [e.d, e.t].concat(e.s && e.s.length ? [e.s.join(', ')] : []).join(' | ')).join('\n'); }
/* what the form starts from: every control's value, as the record has it */
function valuesOf(rec: AdminPersonRecord): Values {
  const p = rec.person, born = p.born || {}, died = p.died || {}, buried = p.buried || {};
  return {
    'ed-name': p.name, 'ed-given': rec.names.given, 'ed-middle': rec.names.middle, 'ed-surname': rec.names.surname, 'ed-birthmiddle': rec.names.birthMiddle, 'ed-birthname': rec.names.birthSurname, 'ed-aka': (p.aka || []).join('\n'),
    'ed-sex': p.sex || '', 'ed-born-d': born.d || '', 'ed-born-p': born.p || '', 'ed-died-d': died.d || '', 'ed-died-p': died.p || '', 'ed-buried-p': buried.p || '', 'ed-buried-u': buried.u || '', 'ed-lived': p.lived || '',
    'ed-living': !!p.living, 'ed-minor': !!p.minor,
    'ed-side': p.side || '', 'ed-group': p.group || '', 'ed-status': p.status || '', 'ed-years': p.years || '', 'ed-rel': p.rel || '',
    'ed-summary': p.summary || '', 'ed-evidence': p.evidence || '', 'ed-bio': (p.bio || []).join('\n\n'), 'ed-wall': p.wall || '', 'ed-changes': p.changes || '',
    'ed-timeline': timelineText(rec), 'ed-src': (p.src || []).join(', '),
    'ed-gen': p.gen == null ? '' : String(p.gen), 'ed-possible': p.possible == null ? '' : String(p.possible), 'ed-relvia': p.relVia || '', 'ed-isnew': !!p.isNew,
  };
}
function tidy(s: string): string { return s.replace(/\r\n?/g, '\n').trim(); }
/* a date or a place the control writes the way it was stored, apart from spacing, is the stored text itself (byte for byte) */
function sameText(a: string, b: string): boolean { return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim(); }
function asStored(now: string, stored: string): string { return sameText(now, stored) ? stored : now; }
/* the problems of a source-number list, said at the first thing that is not a whole number */
function sourceListProblem(text: string): string {
  const bad = text.split(/[\s,]+/).filter(Boolean).find((x) => !/^\d{1,7}$/.test(x));
  return bad === undefined ? '' : '“' + (bad.length > 12 ? bad.slice(0, 12) + '…' : bad) + '” is not a source number. Give whole numbers separated by commas, like 8, 9, 14.';
}
function editHtml(ctx: Ctx): string {
  const v0 = valuesOf(ctx.rec), s = (k: string): string => String(v0[k]), on = (k: string): boolean => v0[k] === true;
  const text = (id: string, label: string, hint?: string, max?: number): string => field({ id, label, value: s(id), hint, attrs: ' maxlength="' + (max || 200) + '"' });
  const area = (id: string, label: string, rows: number, hint?: string): string => field({ id, label, value: s(id), textarea: true, rows, hint });
  return panel('ar-edit', 'Names and fields', '<form id="f-ed" class="form" novalidate>' + u.formTop() +
    '<p class="note">Only what you change is sent. Parents, children and partners are not fields here: they are the links further down.</p>' +
    '<fieldset class="group"><legend>Names</legend>' + text('ed-name', 'Name as shown', 'The name on every page. It cannot be empty.') +
    '<div class="three">' + text('ed-given', 'First name') + text('ed-middle', 'Middle name or names') + text('ed-surname', 'Last name') + '</div>' +
    '<div class="two">' + text('ed-birthmiddle', 'Middle name or names at birth', 'When the name changed.') + text('ed-birthname', 'Last name at birth', 'When it differs from the last name.') + '</div>' +
    area('ed-aka', 'Other names', 2, 'One on each line: a nickname, another spelling, a married name.') + '</fieldset>' +
    '<fieldset class="group"><legend>Life</legend><div class="three">' + field({ id: 'ed-sex', label: 'Sex', options: SEX, value: s('ed-sex') }) + '</div>' +
    dateField('ed-born-d', 'Born', false, s('ed-born-d'), { sure: true }) + placeField('ed-born-p', 'Birthplace', { value: s('ed-born-p') }) +
    dateField('ed-died-d', 'Died', false, s('ed-died-d'), { sure: true }) + placeField('ed-died-p', 'Place of death', { value: s('ed-died-p') }) +
    placeField('ed-buried-p', 'Buried at', { value: s('ed-buried-p') }) + '<div class="two">' + field({ id: 'ed-buried-u', label: 'Link to the grave', type: 'url', value: s('ed-buried-u'), hint: 'A web address starting with https:// or http://.' }) + '</div>' +
    text('ed-lived', 'Where they lived') +
    '<div class="ck-group">' + check('ed-living', 'Living', on('ed-living')) + check('ed-minor', 'A child (under 18)', on('ed-minor')) + '</div><p class="hint">Living and Child are labels only: they hide nothing. To keep something from members, use Hide below.</p></fieldset>' +
    '<fieldset class="group"><legend>Place in the family</legend><div class="three">' + field({ id: 'ed-side', label: 'Side of the family', options: withCurrent(SIDE, s('ed-side')), value: s('ed-side') }) + field({ id: 'ed-group', label: 'Family line', options: withCurrent(branches(), s('ed-group')), value: s('ed-group') }) + field({ id: 'ed-status', label: 'How sure the record is', options: withCurrent(STATUS, s('ed-status')), value: s('ed-status') }) + '</div>' +
    '<div class="two">' + text('ed-years', 'Years', 'As shown under the name: “1907 – 1970”, “b. 1961”.') + text('ed-rel', 'Relation to the roots', 'For example “Great-grandmother”.') + '</div></fieldset>' +
    '<fieldset class="group"><legend>Texts</legend>' + area('ed-summary', 'Summary', 2, 'One or two sentences at the top of the profile.') + area('ed-bio', 'Biography', 6, 'Paragraphs, with an empty line between them. Only &lt;b&gt;, &lt;i&gt; and &lt;em&gt; are kept as markup.') +
    area('ed-evidence', 'Evidence note', 3, 'How the record knows who this person is.') + area('ed-wall', 'End-of-line note', 2, 'Shown where the trail stops, when this person’s parents are not known.') + area('ed-changes', 'Research notes', 3, 'What changed in the research, newest last.') + '</fieldset>' +
    '<details class="ar-more"><summary>Timeline and sources cited for the person</summary><div class="form">' +
    area('ed-timeline', 'Timeline', 6, 'One entry on each line: <code>date | what happened | source numbers</code>, for example <code>1946 | Married at Millbrook | 8, 9</code>. The source numbers may be left out.') +
    text('ed-src', 'Sources cited for the person', 'Source numbers, separated by commas, like 8, 9, 14. Sources for a parent or a partner are cited on the link, further down.', 2000) + '</div></details>' +
    '<details class="ar-more"><summary>Set by the record’s build (rarely changed by hand)</summary><div class="form"><div class="three">' + field({ id: 'ed-gen', label: 'Generations above the roots', type: 'number', value: s('ed-gen'), hint: '0 for a root; empty for someone who is not a direct ancestor.', attrs: ' inputmode="numeric" min="0" max="80" step="1"' }) +
    field({ id: 'ed-possible', label: 'Reached through a lead', type: 'number', value: s('ed-possible'), hint: 'A number when the person is only reached through a possible parent.', attrs: ' inputmode="numeric" min="0" max="1000" step="1"' }) + '<div class="field" id="ed-relvia-box"></div></div>' + check('ed-isnew', 'Marked as new in the record', on('ed-isnew')) + '</div></details>' +
    field({ id: 'ed-why', label: 'Reason', optional: true, hint: 'Kept in the change log with what changed.', attrs: REASON_ATTRS }) +
    '<div class="actions"><button class="btn" type="submit" id="ed-go">Save the changes</button><button class="btn quiet" type="reset">Put the form back</button></div></form>');
}
/* the changes between what the form started from and what it holds now, as the API takes them: one request.
   A part of a date-and-place field that was emptied is sent as null (the API clears that part and keeps the rest). */
function patchOf(init: Values, cur: Values): { patch: PersonPatch; errors: FormError[]; changed: number } {
  const f: PersonFields = {}, names: PersonPatch['names'] = {}, errors: FormError[] = [];
  const ch = (k: string): boolean => init[k] !== cur[k], s = (k: string): string => String(cur[k]);
  if (ch('ed-name')) { if (s('ed-name')) f.name = s('ed-name'); else errors.push({ id: 'ed-name', msg: 'The name cannot be empty.' }); }
  if (ch('ed-given')) names.given = s('ed-given');
  if (ch('ed-middle')) names.middle = s('ed-middle');
  if (ch('ed-surname')) names.surname = s('ed-surname');
  if (ch('ed-birthmiddle')) names.birthMiddle = s('ed-birthmiddle');
  if (ch('ed-birthname')) names.birthSurname = s('ed-birthname');
  const TEXT: readonly (readonly [string, 'lived' | 'years' | 'rel' | 'relVia' | 'evidence' | 'summary' | 'wall' | 'changes' | 'status' | 'group'])[] = [['ed-lived', 'lived'], ['ed-years', 'years'], ['ed-rel', 'rel'], ['ed-relvia', 'relVia'], ['ed-evidence', 'evidence'], ['ed-summary', 'summary'], ['ed-wall', 'wall'], ['ed-changes', 'changes'], ['ed-status', 'status'], ['ed-group', 'group']];
  TEXT.forEach(([k, key]) => { if (ch(k)) f[key] = s(k) || null; });
  if (ch('ed-sex')) { const x = s('ed-sex'); f.sex = x === 'M' || x === 'F' || x === 'U' ? x : null; }
  if (ch('ed-side')) { const x = s('ed-side'); f.side = x === 'p' || x === 'm' || x === 'r' ? x : null; }
  if (ch('ed-living')) f.living = cur['ed-living'] === true ? 1 : null;
  if (ch('ed-minor')) f.minor = cur['ed-minor'] === true ? 1 : null;
  if (ch('ed-isnew')) f.isNew = cur['ed-isnew'] === true ? 1 : null;
  const NUM: readonly (readonly [string, 'gen' | 'possible', number])[] = [['ed-gen', 'gen', 80], ['ed-possible', 'possible', 1000]];
  NUM.forEach(([k, key, max]) => {
    if (!ch(k)) return;
    if (!s(k)) f[key] = null;
    else if (/^\d+$/.test(s(k)) && +s(k) <= max) f[key] = +s(k);
    else errors.push({ id: k, msg: 'Give a whole number from 0 to ' + max + ', or leave it empty.' });
  });
  /* born, died, buried: only the parts that changed; an emptied part goes as null */
  function parts<K extends string>(defs: readonly (readonly [string, K])[]): { [P in K]?: string | null } | undefined {
    const out: { [P in K]?: string | null } = {};
    let any = false;
    defs.forEach((d) => { if (ch(d[0])) { out[d[1]] = s(d[0]) || null; any = true; } });
    return any ? out : undefined;
  }
  const born = parts<'d' | 'p'>([['ed-born-d', 'd'], ['ed-born-p', 'p']]), died = parts<'d' | 'p'>([['ed-died-d', 'd'], ['ed-died-p', 'p']]), buried = parts<'p' | 'u'>([['ed-buried-p', 'p'], ['ed-buried-u', 'u']]);
  if (born) f.born = born;
  if (died) f.died = died;
  if (buried) f.buried = buried;
  if (ch('ed-buried-u') && s('ed-buried-u') && !u.safeUrl(s('ed-buried-u'))) errors.push({ id: 'ed-buried-u', msg: 'The link to the grave should start with https:// or http://.' });
  if (ch('ed-aka')) { const list = s('ed-aka').split('\n').map((x) => x.trim()).filter(Boolean); f.aka = list.length ? list : null; }
  if (ch('ed-bio')) { const paras = s('ed-bio').split(/\n\s*\n/).map((x) => x.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean); f.bio = paras.length ? paras : null; }
  const numbers = (text: string): number[] | null => { const list = text.split(/[\s,]+/).filter(Boolean); return list.every((x) => /^\d{1,7}$/.test(x)) ? list.map(Number) : null; };
  if (ch('ed-src')) { const list = numbers(s('ed-src')); if (list) f.src = list; else errors.push({ id: 'ed-src', msg: sourceListProblem(s('ed-src')) || 'Sources cited are source numbers, separated by commas.' }); }
  if (ch('ed-timeline')) {
    const lines = s('ed-timeline').split('\n').map((x) => x.trim()).filter(Boolean), entries: { d: string; t: string; s: number[] }[] = [];
    lines.forEach((line, i) => {
      const cells = line.split('|').map((x) => x.trim()), last = cells[cells.length - 1], cited = cells.length >= 3 && /^[\d,\s]*$/.test(last) ? numbers(last) : null;
      const t = cells.slice(1, cited ? -1 : undefined).join(' | ');
      if (cells.length < 2 || !t) errors.push({ id: 'ed-timeline', msg: 'Timeline line ' + (i + 1) + ' should read: date | what happened | source numbers.' });
      else entries.push({ d: cells[0], t, s: cited || [] });
    });
    f.timeline = entries.length ? entries : null;
  }
  const patch: PersonPatch = {}, nf = Object.keys(f).length, nn = Object.keys(names).length;
  if (nf) patch.fields = f;
  if (nn) patch.names = names;
  return { patch, errors, changed: nf + nn };
}
function wireEdit(ctx: Ctx): void {
  const form = u.el('f-ed', HTMLFormElement), init = valuesOf(ctx.rec);
  Object.keys(init).forEach((k) => { const x = init[k]; if (typeof x === 'string') init[k] = tidy(x); });
  /* dates and places: one control each; "Related through": the person picker */
  const dates: Record<string, { c: DateControl; what: string; max: number }> = {}, places: Record<string, { c: PlaceControl; what: string }> = {};
  ([['ed-born-d', 'the date of birth'], ['ed-died-d', 'the date of death']] as const).forEach(([k, what]) => { dateWire(k); dates[k] = { c: dateControl(k), what, max: 120 }; });
  ([['ed-born-p', 'the birthplace'], ['ed-died-p', 'the place of death'], ['ed-buried-p', 'the burial place']] as const).forEach(([k, what]) => { places[k] = { c: placeWire(k), what }; });
  const via = personPicker(u.el('ed-relvia-box'), { id: 'ed-relvia', label: 'Related through', optional: true, hint: 'The person through whom the relation runs. Choose someone else to change it.', value: init['ed-relvia'] ? lineOf(String(init['ed-relvia'])) : null });
  function read(errs: FormError[]): Values {
    const out: Values = {};
    Object.keys(init).forEach((k) => {
      if (dates[k]) { const t = dates[k].c.check(errs, { what: dates[k].what, maxLen: dates[k].max, original: String(init[k]) }); out[k] = asStored(t, String(init[k])); return; }
      if (places[k]) { const t = places[k].c.check(errs, { what: places[k].what, maxLen: 200, original: String(init[k]) }).text; out[k] = asStored(t, String(init[k])); return; }
      if (k === 'ed-relvia') {
        const typed = via.input.value.trim();
        if (typed) errs.push({ id: 'ed-relvia', msg: 'Choose the person from the list, or clear the box.' });
        const c = via.get(); out[k] = c ? c.id : ''; return;
      }
      const e = u.el(k); out[k] = e instanceof HTMLInputElement && e.type === 'checkbox' ? e.checked : tidy(u.val(k));
    });
    return out;
  }
  /* "Put the form back": the controls go back to what the record has (after the browser has reset the plain fields) */
  form.addEventListener('reset', () => {
    u.clearErrors(form);
    setTimeout(() => {
      Object.keys(dates).forEach((k) => { dates[k].c.set(String(init[k])); });
      Object.keys(places).forEach((k) => { places[k].c.set(String(init[k])); });
      via.set(init['ed-relvia'] ? lineOf(String(init['ed-relvia'])) : null);
    }, 0);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const found: FormError[] = [], cur = read(found), r = patchOf(init, cur), why = val('ed-why'), btn = u.el('ed-go');
    r.errors.push(...found);
    /* a problem in a closed part of the form is opened so its field can be reached */
    r.errors.forEach((x) => { const d = u.$(x.id)?.closest('details'); if (d) d.open = true; });
    if (u.showErrors(form, r.errors)) return;
    if (!r.changed) { u.okMsg(form, 'Nothing to save: the form is as the record has it.'); return; }
    if (why) r.patch.reason = why;
    /* the answer is the person and the names as they are now: the page is drawn from it, and only what the
       rest of the app holds of the record (the index) is read again */
    send(form, btn, 'Saving…', () => recordApi.editPerson(ctx.id, r.patch).then((saved) => refresh().then(() => needNames([saved.person.relVia])).then(() => {
      if (!A.current(ctx.seq)) return;
      closeSlot();
      drawPerson({ ...ctx, rec: { ...ctx.rec, person: saved.person, names: saved.names } }, { section: 'ar-edit', flash: 'Saved: ' + plural(r.changed, 'field', 'fields') + ' changed. The form shows the record as it is now.' });
    })), () => { });
  });
}

/* ---------- parent links, child links, partnerships ---------- */
type Target = { type: 'link'; key: string; link: AdminLink; other: string } | { type: 'pair'; key: string; pair: AdminPartnership; other: string };
function citesOf(ctx: Ctx, t: Target): LinkCitation[] {
  return ctx.rec.linkCitations.filter((c) => (t.type === 'link' ? c.childId === t.link.childId && c.parentId === t.link.parentId : c.partnershipId === t.pair.id));
}
function targets(ctx: Ctx): Target[] {
  const me = ctx.id, r = ctx.rec;
  return r.parentLinks.map((link, i): Target => ({ type: 'link', key: 'pl-' + i, link, other: link.parentId }))
    .concat(r.childLinks.map((link, i): Target => ({ type: 'link', key: 'cl-' + i, link, other: link.childId })))
    .concat(r.partnerships.map((pair, i): Target => ({ type: 'pair', key: 'pt-' + i, pair, other: pair.a === me ? pair.b : pair.a })));
}
function rowHtml(ctx: Ctx, t: Target): string {
  const name = nameOf(t.other), x = named(t.other), other = x && !x.hidden ? x.line : null, cites = citesOf(ctx, t), grade = t.type === 'link' ? t.link.grade : t.pair.grade, evidence = t.type === 'link' ? t.link.evidence : t.pair.evidence;
  const what = t.type === 'link' ? 'link' : 'partnership';
  const facts = t.type === 'link' ? '<span class="ar-tag">' + esc(KIND_WORD[t.link.kind] || t.link.kind) + '</span>' + (t.link.possible ? '<span class="ar-tag warn">Possible: an unproven lead</span>' : '') + (t.link.via ? '<span class="note">through ' + esc(nameOf(t.link.via)) + '</span>' : '')
    : '<span class="ar-tag">' + esc(cap(t.pair.kind || 'marriage')) + '</span>' + ([t.pair.startDate || t.pair.startPlace ? 'from ' + [t.pair.startDate, t.pair.startPlace].filter(Boolean).join(', ') : '', t.pair.endDate || t.pair.endReason ? 'ended ' + [t.pair.endDate, t.pair.endReason].filter(Boolean).join(', ') : ''].filter(Boolean).map((x) => '<span class="note">' + esc(x) + '</span>').join(''));
  const b = (actName: string, label: string, tail: string): string => '<button type="button" class="btn quiet small" id="' + t.key + '-' + actName + '" data-act="' + actName + '" data-key="' + t.key + '" aria-expanded="false" aria-controls="' + t.key + '-slot">' + label + '<span class="sr"> ' + tail + '</span></button>';
  return '<li id="' + t.key + '"><div class="ar-row-h"><b><a href="#admin-person-' + esc(t.other) + '">' + esc(name) + '</a></b>' + (other && u.when(other) ? '<span class="note">' + esc(u.when(other)) + '</span>' : !other ? '<span class="ar-tag warn">Hidden from members</span>' : '') + gradePill(grade) + facts +
    '<span class="note">' + (cites.length ? plural(cites.length, 'source', 'sources') + ' cited' : 'No source cited') + '</span></div>' +
    (evidence ? '<p class="ar-ev">' + esc(evidence) + '</p>' : '<p class="note">No evidence note.</p>') +
    (cites.length ? '<ul class="ar-cites">' + cites.map((c) => { const src = SRC.get(c.source); return '<li><span><b>Source ' + c.source + '</b>' + (src ? ': ' + esc(src.title) : '') + (c.note ? ' <span class="note">— ' + esc(c.note) + '</span>' : '') + '</span><button type="button" class="btn quiet small" data-uncite="' + esc(c.id) + '" data-n="' + c.source + '" data-key="' + t.key + '" aria-expanded="false" aria-controls="' + t.key + '-slot">Remove citation<span class="sr"> of source ' + c.source + ' for ' + esc(name) + '</span></button></li>'; }).join('') + '</ul>' : '') +
    '<div class="actions">' + b('edit', 'Change', 'the ' + what + ' with ' + esc(name)) + b('cite', 'Cite a source', 'for the ' + what + ' with ' + esc(name)) + b('remove', 'Remove ' + what, 'with ' + esc(name)) + '</div><div class="ar-slot" id="' + t.key + '-slot" hidden></div></li>';
}
function linksHtml(ctx: Ctx): string {
  const all = targets(ctx), first = esc(ctx.rec.person.name.split(' ')[0]);
  const list = (prefix: string, none: string): string => { const mine = all.filter((t) => t.key.indexOf(prefix) === 0); return mine.length ? '<ul class="ar-list">' + mine.map((t) => rowHtml(ctx, t)).join('') + '</ul>' : '<p class="note">' + none + '</p>'; };
  const add = (what: string, label: string): string => '<div class="actions"><button type="button" class="btn quiet" id="add-' + what + '" data-add="' + what + '" aria-expanded="false" aria-controls="add-' + what + '-slot">' + label + '</button></div><div class="ar-slot" id="add-' + what + '-slot" hidden></div>';
  return panel('ar-parents', 'Parents', '<p class="note">Each link carries its kind, how sure the record is, and the sources cited for it. A link graded Rejected stays on record as a claim that was turned down, and is left out of the tree.</p>' + list('pl-', 'No parent is linked to ' + first + '.') + add('parent', 'Add a parent')) +
    panel('ar-children', 'Children', list('cl-', 'No child is linked to ' + first + '.') + add('child', 'Add a child')) +
    panel('ar-partners', 'Partners', list('pt-', 'No marriage or partnership is on record for ' + first + '.') + add('partner', 'Add a partnership'));
}
const GRADE_OPTIONS: Options = LINK_GRADES.map((g): [string, string] => [g, GRADE_WORD[g]]), KIND_OPTIONS: Options = LINK_KINDS.map((k): [string, string] => [k, KIND_WORD[k]]);
const GRADE_HINT = 'Rejected keeps the claim on record and leaves it out of the tree.', EVIDENCE_HINT = 'Why the record says this: what was found, and where. Members see it beside the link.', LOG_HINT = 'Kept in the change log.';

function linkForm(ctx: Ctx, box: HTMLElement, opener: HTMLElement, mode: { add: 'parent' | 'child' } | { edit: Extract<Target, { type: 'link' }> }): void {
  const old = 'edit' in mode ? mode.edit.link : null, adding = 'add' in mode ? mode.add : null, name = ctx.rec.person.name, section = adding === 'parent' || (old && old.childId === ctx.id) ? 'ar-parents' : 'ar-children';
  const form = openSlot(box, opener, '<form class="form" novalidate>' + u.formTop() + (adding ? '<div class="field" id="lk-who-box"></div>' : '') +
    '<div class="two">' + field({ id: 'lk-kind', label: 'Kind of parent', options: KIND_OPTIONS, value: old ? old.kind : 'birth' }) + field({ id: 'lk-grade', label: 'How sure the record is', options: GRADE_OPTIONS, value: old ? old.grade : 'probable', hint: GRADE_HINT }) + '</div>' +
    check('lk-possible', 'Only a possible parent: an unproven lead, drawn when leads are switched on', !!(old && old.possible)) +
    field({ id: 'lk-evidence', label: 'Evidence', optional: true, textarea: true, rows: 3, value: old ? old.evidence : '', hint: EVIDENCE_HINT, attrs: ' maxlength="4000"' }) +
    field({ id: 'lk-why', label: 'Reason', optional: true, hint: LOG_HINT, attrs: REASON_ATTRS }) + slotActions(adding ? 'Add the ' + adding : 'Save the link', 'lk-go') + '</form>');
  let who: Picker | null = null;
  if (adding) who = personPicker(u.el('lk-who-box'), { id: 'lk-who', label: adding === 'parent' ? 'The parent of ' + name : 'The child of ' + name, hint: 'Find them in the record. Someone who is not in it yet is added on the People page first; someone hidden from members has to be unhidden first.' });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = kindOf(val('lk-kind')), grade = gradeOf(val('lk-grade')), possible = u.el('lk-possible', HTMLInputElement).checked, evidence = tidy(val('lk-evidence')), why = val('lk-why'), body: LinkInput = {};
    if (!kind || !grade) return;
    if (!old || kind !== old.kind) body.kind = kind;
    if (!old || grade !== old.grade) body.grade = grade;
    if (old ? possible !== old.possible : possible) body.possible = possible;
    if (old ? evidence !== tidy(old.evidence) : evidence) body.evidence = evidence;
    if (old && !Object.keys(body).length) { u.clearErrors(form); u.okMsg(form, 'Nothing to save: the link is as the record has it.'); return; }
    if (why) body.reason = why;
    if (old) {
      const t = 'edit' in mode ? mode.edit : null, other = t ? nameOf(t.other) : '';
      send(form, u.el('lk-go'), 'Saving…', () => recordApi.editLink(old.childId, old.parentId, body), () => { again(ctx, { section, flash: 'The link with ' + esc(other) + ' was changed.', focus: t ? t.key + '-edit' : undefined }); });
      return;
    }
    const person = who ? who.get() : null;
    if (u.showErrors(form, person ? [] : [{ id: 'lk-who', msg: 'Search for the person and choose them from the list.' }]) || !person || !adding) return;
    const child = adding === 'parent' ? ctx.id : person.id, parent = adding === 'parent' ? person.id : ctx.id;
    send(form, u.el('lk-go'), 'Adding…', () => recordApi.addLink(child, parent, body), () => { again(ctx, { section, flash: esc(person.name) + ' was added as a ' + adding + '. Cite a source for the link when you have one.', focus: 'add-' + adding }); }, (err) => (err.code === 'invalid_person' ? 'lk-who' : ''));
  });
  (who ? who.input : u.el('lk-kind')).focus();
}
function pairForm(ctx: Ctx, box: HTMLElement, opener: HTMLElement, t: Extract<Target, { type: 'pair' }> | null): void {
  const old = t ? t.pair : null;
  const form = openSlot(box, opener, '<form class="form" novalidate>' + u.formTop() + (old ? '' : '<div class="field" id="pr-who-box"></div>') +
    '<div class="two">' + field({ id: 'pr-kind', label: 'Kind', options: withCurrent(PAIR_KINDS, old ? old.kind : ''), value: old ? old.kind : 'marriage' }) + field({ id: 'pr-grade', label: 'How sure the record is', options: GRADE_OPTIONS, value: old ? old.grade : 'probable', hint: GRADE_HINT }) + '</div>' +
    dateField('pr-start', 'From', false, old ? old.startDate : '', { sure: true, hint: 'The date of the marriage. The year is enough.' }) + placeField('pr-place', 'Place', { value: old ? old.startPlace : '' }) +
    dateField('pr-end', 'Ended', false, old ? old.endDate : '', { sure: true }) +
    field({ id: 'pr-reason', label: 'How it ended', optional: true, value: old ? old.endReason : '', hint: 'For example “death” or “divorce”. Free text (up to 60 characters): the record keeps no fixed list.', attrs: ' maxlength="60"' }) +
    field({ id: 'pr-evidence', label: 'Evidence', optional: true, textarea: true, rows: 3, value: old ? old.evidence : '', hint: EVIDENCE_HINT, attrs: ' maxlength="4000"' }) +
    field({ id: 'pr-why', label: 'Reason', optional: true, hint: LOG_HINT, attrs: REASON_ATTRS }) + slotActions(old ? 'Save the partnership' : 'Add the partnership', 'pr-go') + '</form>');
  const who = old ? null : personPicker(u.el('pr-who-box'), { id: 'pr-who', label: 'The partner of ' + ctx.rec.person.name, hint: 'Find them in the record.' });
  dateWire('pr-start'); dateWire('pr-end');
  const startOn = dateControl('pr-start'), endOn = dateControl('pr-end'), startAt = placeWire('pr-place');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const grade = gradeOf(val('pr-grade')), why = val('pr-why'), body: PartnershipInput = {}, errs: FormError[] = [];
    if (!grade) return;
    /* a stored date or place that is left alone is sent back as it was stored */
    const startDate = startOn.check(errs, { what: 'the date of the marriage', maxLen: 120, original: old ? old.startDate : undefined }), endDate = endOn.check(errs, { what: 'the date it ended', maxLen: 120, original: old ? old.endDate : undefined });
    const startPlace = startAt.check(errs, { what: 'the place', maxLen: 200, original: old ? old.startPlace : undefined }).text;
    if (u.showErrors(form, errs)) return;
    const now = { kind: val('pr-kind'), startDate: old ? asStored(startDate, old.startDate) : startDate, startPlace: old ? asStored(startPlace, old.startPlace) : startPlace, endDate: old ? asStored(endDate, old.endDate) : endDate, endReason: val('pr-reason'), evidence: tidy(val('pr-evidence')) };
    const was = old ? { kind: old.kind, startDate: old.startDate, startPlace: old.startPlace, endDate: old.endDate, endReason: old.endReason, evidence: tidy(old.evidence) } : null;
    if (was ? now.kind !== was.kind : true) body.kind = now.kind;
    if (was ? now.startDate !== was.startDate : now.startDate) body.startDate = now.startDate;
    if (was ? now.startPlace !== was.startPlace : now.startPlace) body.startPlace = now.startPlace;
    if (was ? now.endDate !== was.endDate : now.endDate) body.endDate = now.endDate;
    if (was ? now.endReason !== was.endReason : now.endReason) body.endReason = now.endReason;
    if (was ? now.evidence !== was.evidence : now.evidence) body.evidence = now.evidence;
    if (!old || grade !== old.grade) body.grade = grade;
    if (old && !Object.keys(body).length) { u.clearErrors(form); u.okMsg(form, 'Nothing to save: the partnership is as the record has it.'); return; }
    if (why) body.reason = why;
    if (old && t) { send(form, u.el('pr-go'), 'Saving…', () => recordApi.editPartnership(old.id, body), () => { again(ctx, { section: 'ar-partners', flash: 'The partnership with ' + esc(nameOf(t.other)) + ' was changed.', focus: t.key + '-edit' }); }); return; }
    const person = who ? who.get() : null;
    if (u.showErrors(form, person ? [] : [{ id: 'pr-who', msg: 'Search for the person and choose them from the list.' }]) || !person) return;
    send(form, u.el('pr-go'), 'Adding…', () => recordApi.addPartnership(ctx.id, person.id, body), () => { again(ctx, { section: 'ar-partners', flash: 'The partnership with ' + esc(person.name) + ' was added. Cite a source for it when you have one.', focus: 'add-partner' }); }, (err) => (err.code === 'invalid_person' ? 'pr-who' : ''));
  });
  (who ? who.input : u.el('pr-kind')).focus();
}
function citeForm(ctx: Ctx, box: HTMLElement, opener: HTMLElement, t: Target): void {
  const section = t.type === 'pair' ? 'ar-partners' : t.link.childId === ctx.id ? 'ar-parents' : 'ar-children', other = nameOf(t.other);
  const form = openSlot(box, opener, '<form class="form" novalidate>' + u.formTop() + '<div class="field" id="ct-src-box"></div>' +
    field({ id: 'ct-note', label: 'What it shows', optional: true, textarea: true, rows: 2, hint: 'For example “names him as her father”. Members see it with the source.', attrs: ' maxlength="1000"' }) +
    '<p class="hint">A source that is not in the record yet is added on the <a href="#admin-sources">Sources and files</a> page first.</p>' + slotActions('Cite the source', 'ct-go') + '</form>');
  const pick = sourcePicker(u.el('ct-src-box'), 'ct-src');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const src = pick.get();
    if (u.showErrors(form, src ? [] : [{ id: 'ct-src', msg: 'Find the source by its number or by a few words, and choose it from the list.' }]) || !src) return;
    const what: CitationTarget = t.type === 'link' ? { childId: t.link.childId, parentId: t.link.parentId } : { partnershipId: t.pair.id };
    send(form, u.el('ct-go'), 'Saving…', () => recordApi.cite(src.n, what, tidy(val('ct-note')) || undefined), () => { again(ctx, { section, flash: 'Source ' + src.n + ' is now cited for the ' + (t.type === 'link' ? 'link' : 'partnership') + ' with ' + esc(other) + '.', focus: t.key + '-cite' }); });
  });
  pick.input.focus();
}
function wireLinks(ctx: Ctx): void {
  const all = targets(ctx), first = ctx.rec.person.name;
  u.main.querySelectorAll<HTMLButtonElement>('[data-add]').forEach((b) => {
    b.addEventListener('click', () => {
      const what = b.dataset.add, box = u.el('add-' + what + '-slot');
      if (slot && slot.box === box) { closeSlot(true); return; }
      if (what === 'partner') pairForm(ctx, box, b, null); else linkForm(ctx, box, b, { add: what === 'child' ? 'child' : 'parent' });
    });
  });
  u.main.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = all.find((x) => x.key === b.dataset.key), what = b.dataset.act;
      if (!t) return;
      const box = u.el(t.key + '-slot'), other = nameOf(t.other), cites = citesOf(ctx, t).length;
      if (what !== 'remove' && slot && slot.box === box && slot.opener === b) { closeSlot(true); return; }
      if (what === 'edit') { if (t.type === 'link') linkForm(ctx, box, b, { edit: t }); else pairForm(ctx, box, b, t); return; }
      if (what === 'cite') { citeForm(ctx, box, b, t); return; }
      /* removing: the link goes with its citations; undoing the removal in the change log puts both back */
      const isLink = t.type === 'link', section = !isLink ? 'ar-partners' : t.link.childId === ctx.id ? 'ar-parents' : 'ar-children', thing = isLink ? 'link' : 'partnership';
      if (slot && slot.box === box && slot.opener === b) { closeSlot(true); return; }
      const says = isLink ? (t.link.childId === ctx.id ? esc(other) + ' will no longer be on record as a parent of ' + esc(first) : esc(other) + ' will no longer be on record as a child of ' + esc(first)) : 'The marriage or partnership of ' + esc(first) + ' and ' + esc(other) + ' will no longer be on record';
      const back = cites ? ' with the ' + plural(cites, 'source citation', 'source citations') + ' on it, where the ' + (cites === 1 ? 'source is' : 'sources are') + ' still in the record' : '';
      const form = openSlot(box, b, '<form class="form" novalidate>' + u.formTop() +
        '<p class="hint">' + says + '. Both people stay in the record' + (cites ? ', and so do the sources: the ' + plural(cites, 'citation', 'citations') + ' on the ' + thing + ' ' + (cites === 1 ? 'goes' : 'go') + ' with it' : '') + '.</p>' +
        field({ id: 'rl-why', label: 'Reason', required: true, hint: 'Kept in the change log with the removal.', attrs: REASON_ATTRS }) + slotActions('Remove the ' + thing + '…', 'rl-go', true) + '</form>');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const why = val('rl-why');
        if (u.showErrors(form, why ? [] : [{ id: 'rl-why', msg: 'Say why this ' + thing + ' is being removed.' }])) return;
        u.ask({ title: isLink ? 'Remove the link with ' + other + '?' : 'Remove the partnership with ' + other + '?',
          body: '<p>' + says + '. Both people stay in the record.</p><p>The removal is written to the change log with your reason. <b>It can be undone there:</b> “Undo this change” puts the ' + thing + ' back' + back + '.</p>' +
            '<p><b>What cannot be undone:</b> nothing here' + (cites ? ', unless a source it cited is removed from the record meanwhile: that citation then stays away' : '') + '.</p>',
          ok: isLink ? 'Remove the link' : 'Remove the partnership', cancel: 'Keep it', danger: true }).then((yes) => {
          if (!yes) return;
          send(form, u.el('rl-go'), 'Removing…', () => (t.type === 'link' ? recordApi.removeLink(t.link.childId, t.link.parentId, why) : recordApi.removePartnership(t.pair.id, why)),
            () => { again(ctx, { section, flash: 'The ' + thing + ' with ' + esc(other) + ' was removed. It can be put back from the <a href="#admin-changes?table=' + (isLink ? 'parent_link' : 'partnership') + '">change log</a>' + (cites ? ', with its ' + plural(cites, 'citation', 'citations') : '') + '.' }); });
        });
      });
      u.el('rl-why').focus();
    });
  });
  u.main.querySelectorAll<HTMLButtonElement>('[data-uncite]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = all.find((x) => x.key === b.dataset.key), n = b.dataset.n || '';
      if (!t) return;
      const section = t.type === 'pair' ? 'ar-partners' : t.link.childId === ctx.id ? 'ar-parents' : 'ar-children', thing = t.type === 'link' ? 'link' : 'partnership', other = nameOf(t.other), box = u.el(t.key + '-slot');
      if (slot && slot.box === box && slot.opener === b) { closeSlot(true); return; }
      const form = openSlot(box, b, '<form class="form" novalidate>' + u.formTop() +
        '<p class="hint">Source ' + esc(n) + ' stays in the record; it is only no longer cited for this ' + thing + ' with ' + esc(other) + '.</p>' +
        field({ id: 'rc-why', label: 'Reason', required: true, hint: 'Kept in the change log with the removal.', attrs: REASON_ATTRS }) + slotActions('Remove the citation…', 'rc-go', true) + '</form>');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const why = val('rc-why');
        if (u.showErrors(form, why ? [] : [{ id: 'rc-why', msg: 'Say why this citation is being removed.' }])) return;
        u.ask({ title: 'Remove the citation of source ' + n + '?', body: '<p>Source ' + esc(n) + ' stays in the record; it is only no longer cited for this ' + thing + ' with ' + esc(other) + '.</p><p>The removal is written to the change log with your reason. <b>What cannot be undone from there:</b> a citation removed on its own. To put it back, cite the source again.</p>', ok: 'Remove the citation', cancel: 'Keep it', danger: true }).then((yes) => {
          if (!yes) return;
          send(form, u.el('rc-go'), 'Removing…', () => recordApi.removeCitation(b.dataset.uncite || '', why), () => { again(ctx, { section, flash: 'Source ' + esc(n) + ' is no longer cited for the ' + thing + ' with ' + esc(other) + '.', focus: t.key + '-cite' }); });
        });
      });
      u.el('rc-why').focus();
    });
  });
}

/* ---------- pictures: the ones this person is in (the record's own list, hidden ones included), and finding another ---------- */
/* the first 12 pictures members can see that match what is typed, with the names of those in them */
function matchPictures(q: string): Promise<Media[]> {
  return q ? recordApi.findPictures(q, 12).then((list) => needNames(list.flatMap((m) => m.people || [])).then(() => list)) : Promise.resolve([]);
}
const PIC_ORIGIN: Record<string, string> = { self: 'added by a member', record: 'from the research' };
/* a picture members can see (found by the search under "Find another picture") */
function pictureRow(m: Media): string {
  const who = (m.people || []).map((x) => personName(x)).join(', ');
  return pictureItem(m.id, m.caption || '', [m.year ? String(m.year) : '', who ? 'shows ' + who : 'shows nobody in the record', 'id ' + m.id], false, m);
}
/* a picture this person is in, as their record lists it */
function ownPicture(ctx: Ctx, p: AdminPicture): string {
  const m = ctx.pictures.get(p.id), mark = p.hidden && ctx.hidden ? ctx.hidden.media.find((x) => x.id === p.id) : undefined;
  const others = mark ? mark.people.filter((x) => x.id !== ctx.id).map((x) => x.name) : m ? (m.people || []).filter((x) => x !== ctx.id).map((x) => nameOf(x)) : [];
  return pictureItem(p.id, p.caption, [m && m.year ? String(m.year) : '', PIC_ORIGIN[p.origin] || '', others.length ? 'also shows ' + others.join(', ') : '', 'id ' + p.id,
    mark ? 'hidden ' + u.date(mark.hiddenAt) + (mark.reason ? ': ' + mark.reason : '') : ''], p.hidden, m);
}
function pictureItem(id: string, caption: string, notes: string[], hidden: boolean, m: Media | undefined): string {
  /* an account with no record access cannot open the picture itself: its place is kept */
  const src = !hidden && m && linked() ? u.img(m) : '', label = caption || id;
  const b = (actName: string, text: string, opens: boolean): string => '<button type="button" class="btn quiet small" data-pic-act="' + actName + '"' + (opens ? ' aria-expanded="false"' : '') + '>' + text + '<span class="sr">: the picture “' + esc(label) + '”</span></button>';
  return '<li data-pic="' + esc(id) + '" data-label="' + esc(label) + '">' + (src ? '<img src="' + esc(src) + '" alt="" loading="lazy" width="88" height="66">' : '<span class="ar-nopic" aria-hidden="true"></span>') + '<div class="ar-pic-t"><span><b>' + esc(label) + '</b></span>' + (hidden ? '<span><span class="ar-tag warn">Hidden from members</span></span>' : '') + '<span class="note">' + esc(notes.filter(Boolean).join(' · ')) + '</span>' +
    '<div class="actions">' + (hidden ? b('unhide', 'Unhide', false) : b('hide', 'Hide', true)) + b('remove', 'Remove for good', true) + '</div><div class="ar-slot" hidden></div></div></li>';
}
function picturesHtml(ctx: Ctx): string {
  const mine = ctx.rec.media, first = esc(ctx.rec.person.name.split(' ')[0]), off = mine.filter((p) => p.hidden).length;
  return panel('ar-pictures', 'Pictures', '<p class="note">A hidden picture is in no page and no answer to a member, and comes back with “Unhide”. A picture removed for good is deleted with every stored version of its file.</p>' +
    (mine.length ? '<p class="note">' + first + ' is in ' + plural(mine.length, 'picture', 'pictures') + (off ? ', ' + off + ' of them hidden from members' : '') + '.</p><ul class="ar-list ar-pics" id="pic-mine">' + mine.map((p) => ownPicture(ctx, p)).join('') + '</ul>' : '<p class="note">' + first + ' is in no picture.</p>') +
    '<details class="ar-more"><summary>Find another picture</summary><div class="form"><div class="field"><label for="pic-q">Words from the caption, a name, or the picture’s id</label><input id="pic-q" type="search" autocomplete="off" spellcheck="false"></div><p class="note" id="pic-n" aria-live="polite"></p><ul class="ar-list ar-pics" id="pic-found"></ul>' +
    '<p class="hint">This finds the pictures members can see. A hidden picture is listed with the people it shows, and on the <a href="#admin-hidden">Hidden</a> page.</p></div></details>');
}
function wirePictures(ctx: Ctx): void {
  const sec = u.el('ar-pictures'), q = u.el('pic-q', HTMLInputElement), found = u.el('pic-found'), count = u.el('pic-n');
  let latest = 0;
  q.addEventListener('input', u.debounce(() => {
    const text = q.value.trim(), mine = ++latest;
    /* (what was found stays until the answer to what is typed now is here) */
    matchPictures(text).then((hits) => {
      if (mine !== latest || !found.isConnected) return;
      closeSlot();
      found.innerHTML = hits.map(pictureRow).join('');
      count.textContent = text ? (hits.length ? plural(hits.length, 'picture', 'pictures') + (hits.length === 12 ? ' (the first 12: type more to narrow it)' : '') : 'No picture members can see matches that.') : '';
    }, (e: StoreError) => { if (mine === latest) count.textContent = e.message; });
  }, 200));
  sec.addEventListener('click', (e) => {
    const b = u.hit<HTMLButtonElement>(e, '[data-pic-act]'), row = b ? b.closest<HTMLElement>('[data-pic]') : null;
    if (!b || !row) return;
    const id = row.dataset.pic || '', label = row.dataset.label || id, box = row.querySelector<HTMLElement>('.ar-slot');
    const done = (flash: string): void => { again(ctx, { section: 'ar-pictures', flash }); };
    if (b.dataset.picAct === 'unhide') { act(b, 'Unhiding…', () => recordApi.unhide('media', id), () => { done('The picture “' + esc(label) + '” is visible to members again.'); }); return; }
    if (!box) return;
    if (slot && slot.box === box && slot.opener === b) { closeSlot(true); return; }
    const o: Moderate = { kind: 'media', id, what: 'the picture “' + label + '”', unseen: 'Members stop seeing the picture everywhere: on profiles, in the gallery, in chapters, and through an assistant.', done };
    if (b.dataset.picAct === 'hide') hideForm(box, b, o); else removeForm(box, b, o);
  });
}

/* ---------- hide and unhide: the person, or one field ---------- */
function hideHtml(ctx: Ctx): string {
  const rec = ctx.rec, name = esc(rec.person.name), since = ctx.hidden ? ctx.hidden.people.find((x) => x.id === ctx.id) : undefined;
  const marks = ctx.hidden ? ctx.hidden.fields.filter((x) => x.personId === ctx.id) : [];
  const whole: [string, string][] = [['', 'The whole person']], what: Options = rec.hidden ? FIELD_WORD : whole.concat(FIELD_WORD.map((x): [string, string] => [x[0], 'Only: ' + x[1]]));
  return panel('ar-hide', 'Hide from members',
    '<p class="note">Hiding is <b>instant</b> and <b>can be taken back</b> at any time; nothing is deleted. A hidden person is in no list, search, tree, profile or answer to a member or to an assistant they connect. A hidden field is left out of the person’s profile and of every answer in the same way. Administrators still see everything here.</p>' +
    '<p class="ar-line">' + (rec.hidden ? '<span class="status rejected">Hidden</span> ' + name + ' is hidden from members' + (since && since.hiddenAt ? ' since ' + esc(u.date(since.hiddenAt)) : '') + '.' + (since && since.reason ? ' <span class="note">Reason given: ' + esc(since.reason) + '</span>' : '') : '<span class="status approved">Visible</span> Members can see ' + name + '.') + '</p>' +
    (rec.hidden || rec.hiddenFields.length ? '<p class="fam-label">Hidden now</p><ul class="up-list" id="hd-now">' + (rec.hidden ? '<li><b>The whole person</b><span class="actions"><button type="button" class="btn small" data-unhide="" id="unhide-person">Unhide ' + name + '</button></span></li>' : '') +
      rec.hiddenFields.map((f) => { const mark = marks.find((x) => x.field === f); return '<li><b>' + esc(fieldWord(f)) + '</b>' + (mark && mark.hiddenAt ? '<span class="note">hidden ' + esc(u.date(mark.hiddenAt)) + (mark.reason ? ': ' + esc(mark.reason) : '') + '</span>' : '') + '<span class="actions"><button type="button" class="btn quiet small" data-unhide="' + esc(f) + '">Unhide<span class="sr"> ' + esc(fieldWord(f)) + '</span></button></span></li>'; }).join('') + '</ul>' : '') +
    '<form id="f-hd" class="form" novalidate>' + u.formTop() + '<div class="two">' + field({ id: 'hp-what', label: 'What to hide', options: what }) + field({ id: 'hp-why', label: 'Reason', required: true, hint: 'Kept in the audit record.', attrs: REASON_ATTRS }) + '</div>' +
    '<div class="actions"><button class="btn" type="submit" id="hp-go">Hide it now</button></div></form>');
}
function wireHide(ctx: Ctx): void {
  const form = u.el('f-hd', HTMLFormElement), name = ctx.rec.person.name;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = val('hp-what'), why = val('hp-why');
    if (u.showErrors(form, why ? [] : [{ id: 'hp-why', msg: 'Say why this is being hidden.' }])) return;
    send(form, u.el('hp-go'), 'Hiding…', () => (f ? recordApi.hide('field', ctx.id, why, f) : recordApi.hide('person', ctx.id, why)),
      () => { again(ctx, { section: 'ar-hide', flash: (f ? esc(fieldWord(f)) + ' of ' + esc(name) + ' is' : esc(name) + ' is') + ' hidden from members now. “Unhide” takes it back.' }); });
  });
  u.main.querySelectorAll<HTMLButtonElement>('[data-unhide]').forEach((b) => {
    b.addEventListener('click', () => {
      const f = b.dataset.unhide || '';
      act(b, 'Unhiding…', () => (f ? recordApi.unhide('field', ctx.id, f) : recordApi.unhide('person', ctx.id)), () => { again(ctx, { section: 'ar-hide', flash: (f ? esc(fieldWord(f)) + ' of ' + esc(name) : esc(name)) + ' is visible to members again.' }); });
    });
  });
}

/* ---------- merge this row into another ---------- */
function mergeHtml(ctx: Ctx): string {
  const name = esc(ctx.rec.person.name);
  return panel('ar-merge', 'Merge into another person',
    '<p class="note">For two rows that are one person. <b>This row (' + name + ') is merged into the one you choose to keep</b>: its links, citations, life entries and pictures move there, the kept record takes the details it lacks, and this row disappears. Choose the row to keep and the page shows exactly what would move, before anything changes. A merge cannot be undone from the change log.</p>' +
    '<form id="f-mg" class="form" novalidate>' + u.formTop() + '<div class="field" id="mg-who-box"></div><div id="mg-preview" aria-live="polite"></div>' +
    field({ id: 'mg-why', label: 'Reason', required: true, hint: 'Why these two rows are the same person. Kept in the change log.', attrs: REASON_ATTRS }) +
    '<div class="actions"><button class="btn danger" type="submit" id="mg-go" disabled>Merge…</button></div></form>');
}
/* the API's counts of a merge, by the names it gives them */
const MOVED_WORD: Record<string, readonly [string, string]> = {
  parentLinks: ['parent link', 'parent links'], citations: ['citation', 'citations'], partnerships: ['partnership', 'partnerships'], events: ['life entry', 'life entries'], pictures: ['picture', 'pictures'], chapters: ['chapter mention', 'chapter mentions'],
  service: ['service record', 'service records'], placesToVisit: ['place to visit', 'places to visit'], journeys: ['journey', 'journeys'], invites: ['invite', 'invites'], accounts: ['account', 'accounts'], suggestions: ['suggestion', 'suggestions'],
  contributions: ['contribution by a member', 'contributions by members'],
};
function movedWords(moved: Record<string, number>): string[] {
  return Object.keys(moved).filter((k) => moved[k]).map((k) => { const w = MOVED_WORD[k]; return w ? plural(moved[k], w[0], w[1]) : moved[k] + ' ' + esc(k.replace(/([A-Z])/g, ' $1').toLowerCase()); });
}
/* What the merge would do, from the API's dry run: the rows it would move, by kind, and the kept person as the
   merge would leave them. Nothing is worked out here. */
function mergePreview(ctx: Ctx, pv: MergePreview): string {
  const from = ctx.rec, b = from.person, a: Person = pv.person, moved = movedWords(pv.moved);
  const born = a.born || {}, died = a.died || {}, buried = a.buried || {};
  const both = (d?: string, p?: string): string => [d, p].filter(Boolean).join(', ');
  const short = (x: string): string => (x.length > 160 ? x.slice(0, 157) + '…' : x);
  const facts: [string, string][] = [['Name', a.name], ['Other names', (a.aka || []).join('; ')], ['Years', u.when(a)], ['Born', both(born.d, born.p)], ['Died', both(died.d, died.p)], ['Buried', buried.p || ''], ['Where they lived', a.lived || ''],
    ['Parents', (a.parents || []).map((x) => nameOf(x)).join(', ')], ['Partners', (a.spouses || []).map((x) => nameOf(x.id)).join(', ')], ['Summary', short(a.summary || '')], ['Evidence note', short(a.evidence || '')]];
  return '<div class="ar-preview"><p><b>Disappears:</b> ' + esc(b.name) + ' <span class="note">(id ' + esc(b.id) + ')</span><br><b>Kept:</b> <a href="#admin-person-' + esc(pv.into) + '">' + esc(nameOf(pv.into)) + '</a> <span class="note">(id ' + esc(pv.into) + ')</span></p>' +
    '<p class="fam-label">Moves to the kept record</p>' + (moved.length ? '<ul>' + moved.map((x) => '<li>' + x + '</li>').join('') + '</ul>' : '<p class="note">No rows: this row has no links, citations, life entries, pictures or anything else to move.</p>') +
    '<p class="fam-label">The kept record after the merge</p><dl class="facts small">' + facts.filter((x) => x[1]).map((x) => '<dt>' + x[0] + '</dt><dd>' + esc(x[1]) + '</dd>').join('') + '</dl>' +
    '<p class="note">Where the two rows say different things, the kept record’s own value stays; it takes from this row only what it lacks, and this row’s name is remembered among its other names.</p>' +
    (from.hiddenFields.length ? '<p class="field-err">This row has hidden fields (' + from.hiddenFields.map((f) => esc(fieldWord(f))).join(', ') + '). The hidden marks do not move: what the kept record takes from them will be visible to members. Hide those fields on the kept record after the merge if they should stay hidden.</p>' : '') +
    (from.hidden ? '<p class="note">This row is hidden from members. Whether the merged record is hidden is the kept record’s own mark, not this one’s.</p>' : '') +
    '<p class="hint">These are the API’s own figures: it carried the merge out and took it back again, so nothing has changed yet.</p></div>';
}
const MERGE_REFUSED: Record<string, string> = {
  both_have_accounts: 'Both rows have an account. The merge is refused: remove one account, or link it to someone else, on the Accounts page first.',
  conflict: 'These two rows cannot be merged as they stand: something on one of them stands in the way of the other. Look at their links and partnerships first.',
  not_found: 'One of the two rows is no longer in the record.',
};
function wireMerge(ctx: Ctx): void {
  const form = u.el('f-mg', HTMLFormElement), box = u.el('mg-preview'), go = u.el('mg-go', HTMLButtonElement), name = ctx.rec.person.name;
  let keep: PersonLine | null = null, n = 0;
  const who = personPicker(u.el('mg-who-box'), { id: 'mg-who', label: 'The person to keep', hint: 'The row that stays. What is on this page moves to it.',
    onChange: (p) => {
      const mine = ++n;
      keep = null; go.disabled = true; go.textContent = 'Merge…'; u.clearErrors(form);
      if (!p) { box.innerHTML = ''; return; }
      if (p.id === ctx.id) { box.innerHTML = '<p class="field-err">That is this same row. Choose the other row for this person.</p>'; return; }
      box.innerHTML = '<p class="note" role="status">Asking what the merge would move…</p>';
      recordApi.mergePreview(ctx.id, p.id).then((pv) => needNames([pv.into, ...(pv.person.parents || []), ...(pv.person.spouses || []).map((x) => x.id)]).then(() => pv)).then((pv) => {
        if (mine !== n || !A.current(ctx.seq)) return;
        box.innerHTML = mergePreview(ctx, pv);
        keep = p; go.disabled = false; go.textContent = 'Merge ' + name + ' into ' + p.name + '…';
      }, (e: StoreError) => { if (mine === n) box.innerHTML = '<p class="field-err" role="alert">' + esc(MERGE_REFUSED[e.code] || 'The merge could not be tried: ' + e.message) + '</p>'; });
    } });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const why = val('mg-why'), target = keep, errs: FormError[] = [];
    if (!who.get() || !target) errs.push({ id: 'mg-who', msg: 'Choose the person to keep, and read what the merge would do.' });
    if (!why) errs.push({ id: 'mg-why', msg: 'Say why these two rows are the same person.' });
    if (u.showErrors(form, errs) || !target) return;
    u.ask({ title: 'Merge ' + name + ' into ' + target.name + '?', body: '<p><b>' + esc(name) + '</b> (id ' + esc(ctx.id) + ') disappears as a row of its own. Its links, citations, life entries and pictures move to <b>' + esc(target.name) + '</b>, which also takes the details it lacks.</p><p><b>This cannot be undone:</b> the merge is written to the change log, but it cannot be taken back from there. The two rows cannot be separated again except by hand.</p>', ok: 'Merge the two rows', cancel: 'Go back', danger: true }).then((yes) => {
      if (!yes) return;
      u.clearErrors(form); u.busy(go, true, 'Merging…');
      recordApi.merge(ctx.id, target.id, why).then((m) => refresh().then(() => {
        const moved = movedWords(m.moved);
        carry('admin-person-' + m.into, '<b>' + esc(name) + '</b> was merged into this record and is gone as a row of its own. ' + (moved.length ? 'Moved: ' + moved.join(', ') + '.' : 'No rows had to move.'));
      }), (err: StoreError) => { u.busy(go, false); u.showErrors(form, [{ id: '', msg: MERGE_REFUSED[err.code] || err.message }]); });
    });
  });
}

/* ---------- remove for good: the person, or one field ---------- */
function removeHtml(ctx: Ctx): string {
  const name = esc(ctx.rec.person.name), whole: [string, string][] = [['', 'The whole person']];
  const what = whole.concat(FIELD_WORD.filter((x) => x[0] !== 'media' && x[0] !== 'photo').map((x): [string, string] => [x[0], 'Only: ' + x[1]]));
  return panel('ar-remove', 'Remove for good',
    '<p class="note">For something that should never have been in the record. It is <b>deleted, not hidden</b>: the rows go, every stored version of the files goes, earlier change-log entries lose the content, and only who removed it, when and why is kept. <b>It cannot be undone.</b> If members should simply stop seeing it, hide it instead.</p>' +
    (ctx.rec.account ? '<p class="note">' + name + ' has an account (' + esc(ctx.rec.account.email) + '): the API refuses to remove the person until the account is removed or linked to someone else, on the Users page.</p>' : '') +
    '<form id="f-rm" class="form" novalidate>' + u.formTop() + field({ id: 'rp-what', label: 'What to remove', options: what, hint: 'Pictures are removed one at a time, under Pictures.' }) +
    '<div class="two">' + field({ id: 'rp-name', label: 'Type the person’s name to confirm', required: true, hint: 'Exactly as shown: ' + name, autocomplete: 'off', attrs: ' spellcheck="false"' }) + field({ id: 'rp-why', label: 'Reason', required: true, hint: 'Kept in the audit record. Do not repeat what is being removed.', attrs: REASON_ATTRS }) + '</div>' +
    '<div class="actions"><button class="btn danger" type="submit" id="rp-go">Remove for good…</button></div></form>', 'ar-danger');
}
function wireRemove(ctx: Ctx): void {
  const form = u.el('f-rm', HTMLFormElement), name = ctx.rec.person.name;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = val('rp-what'), why = val('rp-why'), typed = u.el('rp-name', HTMLInputElement).value.trim(), errs: FormError[] = [];
    if (typed !== name) errs.push({ id: 'rp-name', msg: typed ? 'That is not the name as shown. Type it exactly: ' + name : 'Type the person’s name to confirm: ' + name });
    if (!why) errs.push({ id: 'rp-why', msg: 'Say why this is being removed.' });
    if (u.showErrors(form, errs)) return;
    const what = f ? fieldWord(f) + ' of ' + name : name;
    u.ask({ title: f ? 'Remove one field of ' + name + ' for good?' : 'Remove ' + name + ' for good?', body: f ? '<p><b>' + esc(fieldWord(f)) + '</b> is taken off ' + esc(name) + '’s row, and out of every earlier change-log entry that kept it: only who removed it, when and why stays.</p>' + NO_WAY_BACK
        : '<p>' + esc(name) + '’s row is deleted with their parent links, partnerships, timeline entries and citations. Pictures that show only them are left for you to decide on.</p>' + GONE, ok: 'Remove for good', cancel: 'Go back', danger: true }).then((yes) => {
      if (!yes) return;
      send(form, u.el('rp-go'), 'Removing…', () => (f ? recordApi.remove('field', ctx.id, why, f) : recordApi.remove('person', ctx.id, why)).then((r) => refresh().then(() => {
        if (f) { if (A.current(ctx.seq)) adminPerson(ctx.seq, ctx.id, { section: 'ar-remove', flash: esc(what) + ' was removed for good. ' + removedWords(r) }); }
        else carry('admin-people', '<b>' + esc(name) + '</b> was removed for good. ' + removedWords(r));
      })), () => { });
    });
  });
}

/* ====================================================================================================
   Sources and their files
   ==================================================================================================== */
/* the source open on the page, kept while the admin moves between pages */
let chosen: number | null = null;
function kinds(value: string): Options { return withCurrent(Object.keys(v.KIND_LABEL).map((k): [string, string] => [k, v.KIND_LABEL[k]]), value); }
function sourceFields(prefix: string, s: HeldSource | null): string {
  const id = (k: string): string => prefix + '-' + k;
  return field({ id: id('title'), label: 'Title', required: true, value: s ? s.title : '', attrs: ' maxlength="300"' }) +
    '<div class="two">' + field({ id: id('url'), label: 'Web address', type: 'url', optional: true, value: s ? s.url : '', hint: 'Starting with https:// or http://.' }) + field({ id: id('kind'), label: 'Kind of source', options: kinds(s && s.kind ? s.kind : ''), value: s && s.kind ? s.kind : 'other' }) + '</div>' +
    field({ id: id('says'), label: 'What it says', optional: true, textarea: true, rows: 3, value: s ? s.says : '', attrs: ' maxlength="6000"' }) + field({ id: id('quote'), label: 'Quote', optional: true, textarea: true, rows: 2, value: s ? s.quote : '', hint: 'The exact words, when they matter.', attrs: ' maxlength="6000"' }) +
    field({ id: id('checked'), label: 'How it was checked', options: withCurrent(CHECKED, s && s.checked ? s.checked : ''), value: s && s.checked ? s.checked : 'opened' }) +
    '<div class="two">' + field({ id: id('held'), label: 'Held by', optional: true, value: s && s.heldBy ? s.heldBy : '', hint: 'The archive or person that holds it.', attrs: ' maxlength="300"' }) +
    field({ id: id('ref'), label: 'Reference', optional: true, value: s && s.reference ? s.reference : '', hint: 'Volume, page or call number.', attrs: ' maxlength="300"' }) + '</div>';
}
/* the source form as the API takes it: everything when adding, only what changed when editing */
function sourceBody(prefix: string, s: HeldSource | null): { body: SourceInput; errors: FormError[] } {
  const id = (k: string): string => prefix + '-' + k, body: SourceInput = {}, errors: FormError[] = [];
  const now = { title: val(id('title')), url: val(id('url')), kind: val(id('kind')), says: tidy(val(id('says'))), quote: tidy(val(id('quote'))), checked: val(id('checked')), heldBy: val(id('held')), reference: val(id('ref')) };
  if (!now.title) errors.push({ id: id('title'), msg: 'Give the source a title.' });
  if (now.url && !u.safeUrl(now.url)) errors.push({ id: id('url'), msg: 'The web address should start with https:// or http://.' });
  if (!s || now.title !== s.title) body.title = now.title;
  if (s ? now.url !== (s.url || '') : now.url) body.url = now.url;
  if (s ? now.kind !== (s.kind || '') : true) body.kind = now.kind;
  if (s ? now.says !== tidy(s.says || '') : now.says) body.says = now.says;
  if (s ? now.quote !== tidy(s.quote || '') : now.quote) body.quote = now.quote;
  if (s ? now.checked !== (s.checked || '') : true) body.checked = now.checked;
  /* an emptied one is sent empty: that clears it */
  if (s ? now.heldBy !== (s.heldBy || '') : now.heldBy) body.heldBy = now.heldBy;
  if (s ? now.reference !== (s.reference || '') : now.reference) body.reference = now.reference;
  return { body, errors };
}

function adminSources(seq: number, uploadId: string | null): void {
  let n = 0;
  u.show('<div class="wrap">' + head('admin-sources') + carriedFor('admin-sources') +
    (uploadId ? '<p class="flash" role="status">You came here with a file from a suggestion (upload <code>' + esc(uploadId) + '</code>). Find the source it is a scan of, or add the source: the file is then filled in under “Attach an approved scan”. It can be attached once its suggestion is approved.</p>' : '') +
    '<section class="panel" aria-labelledby="as-h"><h2 id="as-h" class="h3">Find a source</h2><p class="note">By its number, or by words from its title or from what it says. Open one to edit it and to manage its files.</p>' +
    '<div class="filters"><label class="sr" for="as-q">Number or words</label><input id="as-q" type="search" placeholder="A number or a few words" autocomplete="off" spellcheck="false"></div><p class="note" id="as-n" aria-live="polite"></p><div id="as-list"></div></section>' +
    '<div id="as-one"></div>' +
    '<section class="panel" aria-labelledby="ac-h"><h2 id="ac-h" class="h3" tabindex="-1">Web pages without a saved copy</h2><p class="note">The site saves a copy of each web page cited by a source that was added here. These are the pages it does not have.</p><div id="ac-body"></div></section>' +
    '<section class="panel" aria-labelledby="an-h"><h2 id="an-h" class="h3">Add a source</h2><details class="ar-more" id="an-box"><summary>A source the record does not have yet</summary>' +
    '<form id="f-an" class="form" novalidate>' + u.formTop() + sourceFields('an', null) + field({ id: 'an-why', label: 'Reason', optional: true, hint: 'Kept in the change log.', attrs: REASON_ATTRS }) + '<div class="actions"><button class="btn" type="submit" id="an-go">Add the source</button></div></form></details></section></div>');
  const q = u.el('as-q', HTMLInputElement), box = u.el('as-list'), count = u.el('as-n');
  function find(): void {
    const mine = ++n, text = q.value.trim();
    u.whileLoading(box, 'Finding the sources…', findSources(text, 20), { shape: 'lines', count: 5 }).then((r) => {
      if (!A.current(seq) || mine !== n) return;
      count.textContent = text ? (r.total ? (r.sources.length < r.total ? 'Showing ' + r.sources.length + ' of ' + r.total + ' sources' : plural(r.total, 'source', 'sources')) + ' matching “' + text + '”.' : '') : r.total ? 'The first ' + r.sources.length + ' of ' + plural(r.total, 'source', 'sources') + ', by number.' : '';
      box.innerHTML = r.sources.length ? '<ul class="ar-list ar-srcs">' + r.sources.map((s) => '<li><div class="ar-row-h"><span class="ar-src">' + sourceLine(s) + '</span><button type="button" class="btn quiet small" data-open="' + s.n + '"' + (s.n === chosen ? ' aria-current="true"' : '') + '>Open<span class="sr"> source ' + s.n + '</span></button></div></li>').join('') + '</ul>'
        : '<p class="note">' + (text ? (/^#?\d+$/.test(text) ? 'No source has the number ' + esc(text.replace('#', '')) + '.' : 'No source matches “' + esc(text) + '”.') + ' It can be added below.' : 'The record has no sources yet.') + '</p>';
    }, (e: StoreError) => { if (A.current(seq) && mine === n) { count.textContent = ''; box.innerHTML = '<p class="field-err">Sources could not be loaded: ' + esc(e.message) + '</p>'; } });
  }
  q.addEventListener('input', u.debounce(find, 250));
  box.addEventListener('click', (e) => { const b = u.hit(e, '[data-open]'); if (b) openSource(seq, Number(b.dataset.open), uploadId, { focus: 'as-one-h' }); });
  find();
  const form = u.el('f-an', HTMLFormElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const r = sourceBody('an', null), why = val('an-why');
    if (u.showErrors(form, r.errors)) return;
    if (why) r.body.reason = why;
    send(form, u.el('an-go'), 'Adding…', () => recordApi.createSource(r.body).then((s) => refresh().then(() => {
      if (!A.current(seq)) return;
      form.reset(); u.el('an-box', HTMLDetailsElement).open = false; find();
      openSource(seq, s.n, uploadId, { flash: 'Source ' + s.n + ' was added to the record. Its files and scans are managed here.', focus: 'as-one-h' });
    })), () => { });
  });
  if (chosen !== null) openSource(seq, chosen, uploadId);
  missingCopies(seq, uploadId);
  u.title('Admin · sources and files');
}

/* the sources added on the site whose page could not be saved, why, and another try */
function copyLine(c: MissingCopy): string {
  const why = c.reason ? COPY_WHY[c.reason] + (c.reason === 'status' && c.httpStatus ? ' (' + c.httpStatus + ')' : '') : '';
  const then = c.state === 'given-up' && !c.attempts ? 'Not fetched: more pages were cited that day than the site copies for one account by itself' : c.state === 'given-up' ? 'Given up after ' + plural(c.attempts, 'try', 'tries') : c.state === 'removed' ? 'Its copy was hidden or removed' : c.state === 'trying' ? 'Being fetched now' : c.state === 'waiting' ? (c.attempts ? 'Tried ' + plural(c.attempts, 'time', 'times') + ', again on ' : 'Left for ') + u.date(c.nextAt) : 'Will be fetched soon';
  return then + (why ? ': ' + why : '') + '.' + (c.olderCopy ? ' The copy shown is of the address it had before.' : '');
}
function missingCopies(seq: number, uploadId: string | null): void {
  const box = u.el('ac-body');
  u.whileLoading(box, 'Reading what is missing…', recordApi.missingCopies(), { shape: 'lines', count: 3 }).then((r) => {
    if (!A.current(seq)) return;
    box.innerHTML = r.missing.length ? '<ul class="ar-list">' + r.missing.map((c) => '<li><div class="ar-row-h"><span class="ar-src"><b>' + c.n + '</b> ' + (u.safeUrl(c.url) ? '<a href="' + esc(u.safeUrl(c.url)) + '" target="_blank" rel="noopener">' + esc(c.title) + '</a>' : esc(c.title)) + '</span>' +
      '<button type="button" class="btn quiet small" data-copy-open="' + c.n + '">Open<span class="sr"> source ' + c.n + '</span></button>' +
      (c.state === 'given-up' || c.state === 'waiting' || c.state === 'removed' ? '<button type="button" class="btn quiet small" data-copy-retry="' + c.n + '">Try again<span class="sr">: source ' + c.n + '</span></button>' : '') + '</div><span class="note">' + esc(copyLine(c)) + '</span></li>').join('') + '</ul>'
      : '<p class="note">' + (r.kept ? 'Every web page cited by a source added here has its copy.' : 'No source with a web address has been added here yet.') + '</p>';
  }, (e: StoreError) => { if (A.current(seq)) box.innerHTML = '<p class="field-err" role="alert">The list could not be loaded: ' + esc(e.message) + '</p>'; });
  box.onclick = (e) => {
    const open = u.hit(e, '[data-copy-open]'), again = u.hit(e, '[data-copy-retry]');
    if (open) openSource(seq, Number(open.dataset.copyOpen), uploadId, { focus: 'as-one-h' });
    else if (again) act(again, 'Asking…', () => recordApi.retryCopy(Number(again.dataset.copyRetry)), () => { if (A.current(seq)) { missingCopies(seq, uploadId); u.el('ac-h').focus({ preventScroll: true }); } });
  };
}

/* one source: its fields, its files in page order, attaching an approved scan */
function openSource(seq: number, n: number, uploadId: string | null, after?: { flash?: string; focus?: string }): void {
  const at = u.el('as-one'), y = window.scrollY;
  chosen = n;
  SRC.delete(n);
  /* one request gives the source as it is now (who holds it and its reference included) and its files in page order */
  const asked = Promise.all([recordApi.source(n), recordApi.hidden().then((h): HiddenMarks | null => h, (): HiddenMarks | null => null), recordApi.approvedSuggestions().then(null, (): Suggestion[] | null => null)]);
  /* a source being opened waits in its box; one drawn again after a change stays as it is until then */
  (after ? asked : u.whileLoading(at, 'Opening source ' + n + '…', asked, { shape: 'panel', height: 220 })).then(([d, hidden, approved]) => {
    if (!A.current(seq) || chosen !== n) return;
    closeSlot();
    if (!d) { chosen = null; at.innerHTML = '<section class="panel"><p class="field-err" role="alert">Source ' + n + ' is not in the record any more.</p></section>'; return; }
    const s: HeldSource = { ...d.source, citedBy: d.citedBy, citedCount: d.citedCount };
    remember([s]);
    drawSource(seq, s, d.files, hidden, approved, uploadId);
    u.main.querySelectorAll('[data-open]').forEach((b) => { if (b.getAttribute('data-open') === String(n)) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    const h = u.el('as-one-h');
    if (after && after.flash) h.insertAdjacentHTML('afterend', '<p class="flash" role="status">' + after.flash + '</p>');
    if (!after) return;
    window.scrollTo(0, y);
    const target = (after.focus && u.$(after.focus)) || h;
    target.scrollIntoView({ block: 'nearest' }); target.focus({ preventScroll: true });
  }, (e: StoreError) => { if (A.current(seq)) at.innerHTML = '<section class="panel"><p class="field-err" role="alert">Source ' + n + ' could not be opened: ' + esc(e.message) + '</p></section>'; });
}
function drawSource(seq: number, s: HeldSource, files: SourceFile[], hidden: HiddenMarks | null, approved: Suggestion[] | null, uploadId: string | null): void {
  const n = s.n, at = u.el('as-one'), scans = files.filter((f) => f.role === 'scan'), hiddenFiles = hidden ? hidden.sourceFiles.filter((f) => f.source === n) : [];
  const again2 = (flash: string, focus?: string): void => { refresh().then(() => { if (A.current(seq)) openSource(seq, n, uploadId, { flash, focus }); }); };
  /* the approved attachments an admin may turn into a scan: every file of every approved suggestion */
  const uploads = (approved || []).reduce<{ id: string; label: string }[]>((list, sg) => list.concat((sg.attachments || []).map((f) => ({ id: f.id, label: f.name + ' (' + size(f.size) + ') · from “' + sg.summary + '”' + (files.some((x) => x.name === f.name && x.bytes === f.size) ? ' · already a file of this source' : '') }))), []);
  const known = uploadId !== null && uploads.some((x) => x.id === uploadId), none: [string, string][] = [['', uploads.length ? 'Choose a file…' : 'No approved file is waiting']];
  const fileName = (f: { name: string; role: string; page: number | null }): string => f.name || (ROLE_WORD[f.role] || f.role) + (f.page ? ', page ' + f.page : '');
  at.innerHTML = '<section class="panel" id="as-panel" aria-labelledby="as-one-h"><h2 class="ar-name" id="as-one-h" tabindex="-1">Source ' + n + ': ' + esc(s.title) + '</h2>' +
    '<p class="note">' + esc([s.kind ? v.KIND_LABEL[s.kind] || s.kind : '', s.citedCount ? 'cited for ' + plural(s.citedCount, 'person', 'people') : 'cited for no person', s.from ? 'from ' + s.from : '', s.heldBy ? 'held by ' + s.heldBy : '', s.reference ? 'reference ' + s.reference : ''].filter(Boolean).join(' · ')) + (u.safeUrl(s.url) ? ' · <a href="' + esc(u.safeUrl(s.url)) + '" target="_blank" rel="noopener">Open the source</a>' : '') + '</p>' +
    '<details class="ar-more" id="se-box"><summary>Edit the source</summary><form id="f-se" class="form" novalidate>' + u.formTop() + sourceFields('se', s) + field({ id: 'se-why', label: 'Reason', optional: true, hint: 'Kept in the change log.', attrs: REASON_ATTRS }) + '<div class="actions"><button class="btn" type="submit" id="se-go">Save the source</button></div></form></details>' +
    '<h3 class="h3" id="sf-h" tabindex="-1">Files, in page order (' + files.length + ')</h3>' +
    (files.length ? '<table class="tbl" id="sf-tbl"><caption class="sr">Files of source ' + n + '</caption><thead><tr><th scope="col">Page</th><th scope="col">File</th><th scope="col">What it is</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' + files.map((f) => {
      const i = scans.indexOf(f), label = esc(fileName(f));
      const href = recordApi.fileHref(n, f.id);
      return '<tr data-file="' + esc(f.id) + '"><td data-th="Page">' + f.page + '</td><td data-th="File"><div>' + (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + label + '</a>' : '<span>' + label + '</span>') + '<span class="note"> ' + esc([f.type, size(f.bytes)].filter(Boolean).join(' · ')) + '</span></div></td><td data-th="What it is">' + esc(ROLE_WORD[f.role] || f.role) + '</td>' +
        '<td class="acts">' + (i >= 0 ? '<button type="button" class="btn quiet small" data-move="-1"' + (i === 0 ? ' disabled' : '') + '>Move up<span class="sr">: ' + label + '</span></button><button type="button" class="btn quiet small" data-move="1"' + (i === scans.length - 1 ? ' disabled' : '') + '>Move down<span class="sr">: ' + label + '</span></button>' : '') +
        '<button type="button" class="btn quiet small" data-file-act="hide" aria-expanded="false">Hide<span class="sr">: ' + label + '</span></button><button type="button" class="btn quiet small" data-file-act="remove" aria-expanded="false">Remove for good<span class="sr">: ' + label + '</span></button><div class="ar-slot" hidden></div></td></tr>';
    }).join('') + '</tbody></table>' + (scans.length > 1 ? '<p class="hint">“Move up” and “Move down” change the order of the scans, which are then numbered from page 1. Saved copies of a web page keep their place.</p>' : '')
      : '<p class="note">No file is kept for this source that members can see.</p>') +
    (hiddenFiles.length ? '<p class="fam-label">Hidden files of this source (' + hiddenFiles.length + ')</p><ul class="ar-list" id="sf-hidden">' + hiddenFiles.map((f) => '<li data-file="' + esc(f.id) + '"><div class="ar-row-h"><b>' + esc(fileName(f)) + '</b><span class="note">' + esc([ROLE_WORD[f.role] || f.role, f.page ? 'page ' + f.page : '', 'hidden ' + u.date(f.hiddenAt) + (f.reason ? ': ' + f.reason : '')].filter(Boolean).join(' · ')) + '</span></div>' +
      '<div class="actions"><button type="button" class="btn quiet small" data-file-act="unhide">Unhide<span class="sr">: ' + esc(fileName(f)) + '</span></button><button type="button" class="btn quiet small" data-file-act="remove" aria-expanded="false">Remove for good<span class="sr">: ' + esc(fileName(f)) + '</span></button></div><div class="ar-slot" hidden></div></li>').join('') + '</ul>' : '') +
    '<h3 class="h3" id="sa-h" tabindex="-1">Attach an approved scan</h3><p class="note">A file a relative sent with a suggestion becomes a scan of this source once that suggestion is <b>approved</b> in the <a href="#admin">review queue</a>. It is copied to where the scans of sources are kept; members can then download it from the source.</p>' +
    (approved === null ? '<p class="field-err">The approved suggestions could not be read, so their files are not listed. An upload id can still be entered.</p>' : '') +
    '<form id="f-sa" class="form" novalidate>' + u.formTop() + field({ id: 'sa-pick', label: 'Approved file', options: none.concat(uploads.map((x): [string, string] => [x.id, x.label])), value: known && uploadId ? uploadId : '' }) +
    '<div class="two">' + field({ id: 'sa-id', label: 'Or the id of an upload', optional: true, value: uploadId && !known ? uploadId : '', hint: 'From the link on an approved suggestion.', attrs: ' spellcheck="false" maxlength="80"' }) +
    field({ id: 'sa-page', label: 'Page', type: 'number', optional: true, hint: 'Empty puts it after the last scan' + (scans.length ? ' (page ' + (Math.max(...scans.map((f) => f.page)) + 1) + ')' : '') + '.', attrs: ' inputmode="numeric" min="1" max="9999" step="1"' }) + '</div>' +
    '<div class="actions"><button class="btn" type="submit" id="sa-go">Attach to source ' + n + '</button></div></form></section>';

  const edit = u.el('f-se', HTMLFormElement);
  edit.addEventListener('submit', (e) => {
    e.preventDefault();
    const r = sourceBody('se', s), why = val('se-why');
    if (u.showErrors(edit, r.errors)) return;
    if (!Object.keys(r.body).length) { u.okMsg(edit, 'Nothing to save: the source is as the record has it.'); return; }
    if (why) r.body.reason = why;
    send(edit, u.el('se-go'), 'Saving…', () => recordApi.editSource(n, r.body), () => { again2('Source ' + n + ' was saved.'); });
  });

  /* the scans in their new order, in one request: they become pages 1, 2, 3… */
  function move(f: SourceFile, by: number, btn: HTMLElement): void {
    const order = scans.slice(), i = order.indexOf(f), j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    order[i] = scans[j]; order[j] = f;
    act(btn, 'Moving…', () => recordApi.orderFiles(n, order.map((x) => x.id)), () => { again2(esc(fileName(f)) + ' is now page ' + (j + 1) + ' of the scans.', 'sf-h'); });
  }
  const done = (flash: string): void => { again2(flash, 'sf-h'); };
  /* on the panel just drawn, not on its holder: the holder stays while the panel is drawn again */
  u.el('as-panel').addEventListener('click', (e) => {
    const b = u.hit<HTMLButtonElement>(e, '[data-move], [data-file-act]'), row = b ? b.closest<HTMLElement>('[data-file]') : null;
    if (!b || !row) return;
    const id = row.dataset.file || '', f = files.find((x) => x.id === id), hf = hiddenFiles.find((x) => x.id === id), label = f ? fileName(f) : hf ? fileName(hf) : id;
    if (b.dataset.move && f) { move(f, Number(b.dataset.move), b); return; }
    if (b.dataset.fileAct === 'unhide') { act(b, 'Unhiding…', () => recordApi.unhide('source-file', id), () => { done('“' + esc(label) + '” is visible to members again.'); }); return; }
    const box = row.querySelector<HTMLElement>('.ar-slot');
    if (!box) return;
    if (slot && slot.box === box && slot.opener === b) { closeSlot(true); return; }
    const o: Moderate = { kind: 'source-file', id, what: 'the file “' + label + '”', unseen: 'Members stop seeing the file with the source and can no longer download it.', done };
    if (b.dataset.fileAct === 'hide') hideForm(box, b, o); else removeForm(box, b, o);
  });

  const attach = u.el('f-sa', HTMLFormElement);
  attach.addEventListener('submit', (e) => {
    e.preventDefault();
    const typed = val('sa-id'), id = typed || val('sa-pick'), page = val('sa-page'), errs: FormError[] = [];
    if (!id) errs.push({ id: uploads.length ? 'sa-pick' : 'sa-id', msg: 'Choose the approved file, or give the id of an upload.' });
    else if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) errs.push({ id: 'sa-id', msg: 'An upload id is letters, digits, dashes and underscores.' });
    if (page && !(/^\d{1,4}$/.test(page) && +page >= 1)) errs.push({ id: 'sa-page', msg: 'The page is a whole number from 1, or empty.' });
    if (u.showErrors(attach, errs)) return;
    send(attach, u.el('sa-go'), 'Attaching…', () => recordApi.attachFile(n, id, page ? +page : undefined), () => { again2('The file is now a scan of source ' + n + '. Members can download it from the source.', 'sf-h'); },
      (err) => (err.code === 'not_approved' || err.status === 404 ? (typed ? 'sa-id' : 'sa-pick') : ''));
  });
}

/* ====================================================================================================
   Unsourced links
   ==================================================================================================== */
/* rows of each list read at a time */
const UNSOURCED = 100;
function adminUnsourced(seq: number): void {
  u.show('<div class="wrap">' + head('admin-unsourced') + '<section class="panel" aria-labelledby="au-h"><h2 id="au-h" class="h3">Links without a source</h2>' +
    '<p class="note">Every parent link and every partnership should say which source it rests on. This report lists the ones nothing is cited for yet, so they can be worked through: open either person, find the link, and use “Cite a source”. A link graded Rejected and a step relation are not asked for a source, and are not counted.</p>' +
    '<div id="au-body"></div></section></div>');
  u.whileLoading(u.el('au-body'), 'Reading the links…', recordApi.unsourced({ limit: UNSOURCED }), { shape: 'rows', count: 6 }).then((r) => {
    if (!A.current(seq)) return;
    const t = r.totals, who = (id: string, name: string): string => '<a href="#admin-person-' + esc(id) + '">' + esc(name) + '</a>';
    const total = (label: string, open: number, all: number): string => '<div class="ar-total"><b>' + open + ' <span class="note">of ' + all + '</span></b><span>' + label + '</span><span class="note">' + (all ? (open ? Math.round(100 * (all - open) / all) + '% have a source' : 'every one has a source') : 'none on record') + '</span></div>';
    const cite = (id: string, a: string, b: string): string => '<a class="btn quiet small" href="#admin-person-' + esc(id) + '">Cite a source<span class="sr"> for ' + esc(a) + ' and ' + esc(b) + '</span></a>';
    const child = (l: UnsourcedParentLink): string => '<li><div class="ar-row-h"><span class="ar-pair">' + who(l.childId, l.childName) + ' <span aria-hidden="true">→</span><span class="sr"> is the child of </span> ' + who(l.parentId, l.parentName) + '</span><span class="ar-tag">' + esc(KIND_WORD[l.kind] || l.kind) + '</span>' + (l.possible ? '<span class="ar-tag warn">Possible</span>' : '') + gradePill(l.grade) + cite(l.childId, l.childName, l.parentName) + '</div></li>';
    const partner = (x: UnsourcedPartnership): string => '<li><div class="ar-row-h"><span class="ar-pair">' + who(x.a, x.aName) + ' <span aria-hidden="true">↔</span><span class="sr"> and </span> ' + who(x.b, x.bName) + '</span>' + gradePill(x.grade) + cite(x.a, x.aName, x.bName) + '</div></li>';
    const part = <T,>(id: string, title: string, all: number, rows: T[], draw: (row: T) => string, none: string): string => '<h3 class="h3">' + title + ' (' + all + ')</h3>' +
      (rows.length ? '<ul class="ar-list ar-pairs" id="' + id + '">' + rows.map(draw).join('') + '</ul><div id="' + id + '-more"></div>' : '<p class="note">' + none + '</p>');
    u.el('au-body').innerHTML = '<div class="ar-totals">' + total('parent links without a source', t.unsourcedParentLinks, t.parentLinks) + total('partnerships without a source', t.unsourcedPartnerships, t.partnerships) + '</div>' +
      part('au-children', 'Child and parent', t.unsourcedParentLinks, r.parentLinks, child, 'Every parent link has a source.') +
      part('au-partners', 'Partners', t.unsourcedPartnerships, r.partnerships, partner, 'Every partnership has a source.');
    /* "Show more" under a list: the next rows go in under what is there, and the focus to the first of them */
    const more = <T,>(id: string, list: 'parentLinks' | 'partnerships', all: number, had: number, draw: (row: T) => string, failed?: string): void => {
      const foot = u.$(id + '-more');
      if (!foot) return;
      foot.innerHTML = all > had ? '<p>' + (failed ? '<span class="note" role="alert">' + esc(failed) + '</span><br>' : '') + '<button type="button" class="btn quiet small">Show more (' + (all - had) + ' left)</button></p>' : '';
      const b = foot.querySelector('button');
      if (b) b.addEventListener('click', () => {
        u.busy(b, true, 'Reading more…');
        recordApi.unsourced({ limit: UNSOURCED, offset: had, list }).then((next) => {
          if (!A.current(seq) || !foot.isConnected) return;
          const rows = next[list] as unknown as T[], box = u.el(id);
          box.insertAdjacentHTML('beforeend', rows.map(draw).join(''));
          /* (fewer than were counted: links were sourced meanwhile, and there are no more) */
          more(id, list, rows.length ? next.totals[list === 'parentLinks' ? 'unsourcedParentLinks' : 'unsourcedPartnerships'] : had, had + rows.length, draw);
          const first = box.children[had]; const link = first && first.querySelector('a'); if (link) link.focus();
        }, (e: StoreError) => { if (A.current(seq) && foot.isConnected && e.code !== 'signin') more(id, list, all, had, draw, e.message); });
      });
    };
    more('au-children', 'parentLinks', t.unsourcedParentLinks, r.parentLinks.length, child);
    more('au-partners', 'partnerships', t.unsourcedPartnerships, r.partnerships.length, partner);
  }, (e: StoreError) => { if (A.current(seq)) u.el('au-body').innerHTML = '<p class="field-err" role="alert">The report could not be loaded: ' + esc(e.message) + '</p>'; });
  u.title('Admin · unsourced links');
}

/* ---------- routes (api mode only; the static build has none of these pages) ---------- */
if (st.api) {
  addRoute({ match: 'admin-people', view: (n) => { adminPeople(n); }, admin: true, nav: 'admin' });
  addRoute({ match: /^admin-person-([A-Za-z0-9_-]{1,80})$/, view: (n, m) => { adminPerson(n, m ? m[1] : ''); }, admin: true, nav: 'admin' });
  addRoute({ match: /^admin-sources(?:\?upload=([A-Za-z0-9_-]{1,80}))?$/, view: (n, m) => { adminSources(n, m && m[1] ? m[1] : null); }, admin: true, nav: 'admin' });
  addRoute({ match: 'admin-unsourced', view: (n) => { adminUnsourced(n); }, admin: true, nav: 'admin' });
}
