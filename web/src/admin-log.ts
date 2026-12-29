/* Api mode, admins only: everything hidden now (with "Unhide"), and the change log (newest first, filtered by
   kind of record and row, with "Undo").

   The change log is one table on the server: changes to the record with the row before and after, and the
   audit entries (hidden, removed, disabled, invited…) which never carry content. A removal for good also
   empties what earlier entries kept of the removed thing: those say "content removed".

   The log names people and pictures by id: each page of it asks for them before it is drawn (log-refs.ts,
   admin-names.ts). Someone hidden from members is still named here, and leads to their admin page. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { adminApi } from './admin-api.ts';
import { fetchWords } from './fetch-words.ts';
import type { Fetched } from './fetch-words.ts';
import { storiesApi } from './stories-api.ts';
import type { AdminAccount, Change, HiddenList, HiddenStamp, ModerationTarget } from './admin-api.ts';
import { accountsBySub, refreshTabs, busy, buttons, flashAt, part, plural, reasonForm, say, stamp, whoIs } from './admin.ts';
import { linked, named, needLinks, needNames, pictureCaption } from './admin-names.ts';
import { recordApi } from './admin-record-api.ts';
import { logRefs } from './log-refs.ts';
import type { StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** everything hidden now, by kind */
    adminHidden(seq: number): void;
    /** the change log; `query` is what follows "?" in the hash (`table=person&row=<id>`) */
    adminChanges(seq: number, query?: string | null): void;
  }
}

const esc = u.esc;
type Accounts = Map<string, AdminAccount> | null;

/* the parts of a person's page that can be hidden one at a time, in words */
const FIELD_WORD: Record<string, string> = {
  born: 'Birth', died: 'Death', buried: 'Burial', lived: 'Where they lived', aka: 'Other names', evidence: 'Evidence', summary: 'Summary', bio: 'Biography', timeline: 'Timeline', wall: 'Where the trail stops',
  changes: 'Research note', src: 'Sources', media: 'Pictures', photo: 'Portrait', spouses: 'Partners', parents: 'Parents', leadParents: 'Possible parents', adoptive: 'Adoptive parents', steps: 'Step-parents', years: 'Years', rel: 'Relationship',
  side: 'Side of the family', group: 'Family line',
};

/* ================= hidden ================= */
interface HiddenRow {
  target: ModerationTarget;
  /** HTML */
  what: string;
  /** text, for the question and the line that says what was done */
  label: string;
  /** when, by whom and why, as the list of hidden things gives them */
  mark: HiddenStamp;
}
interface HiddenSection { title: string; note?: string; rows: HiddenRow[] }
const EVENT_KIND: Record<string, string> = { residence: 'Home', birth: 'Birth', baptism: 'Baptism', death: 'Death', burial: 'Burial', work: 'Work', military: 'Military service', migration: 'Move', marriage: 'Marriage', census: 'Census', other: 'Event' };
const EVENT_ORIGIN: Record<string, string> = { self: 'added by the member', research: 'from the research', record: 'from the record', milestone: 'a milestone' };

function hiddenSections(h: HiddenList): HiddenSection[] {
  const code = (s: string): string => '<code>' + esc(s) + '</code>';
  const person = (id: string, name: string): string => '<a href="#admin-person-' + esc(id) + '">' + esc(name) + '</a>';
  return [
    { title: 'People', note: 'A hidden person is in no answer to a member: not in the tree, the lists, the search or an assistant’s answers.', rows: h.people.map((x): HiddenRow => ({ target: { kind: 'person', id: x.id }, what: person(x.id, x.name) + ' <span class="note">' + code(x.id) + '</span>', label: x.name, mark: x })) },
    { title: 'Parts of a person’s page', rows: h.fields.map((x): HiddenRow => ({ target: { kind: 'field', id: x.personId, field: x.field }, what: esc(FIELD_WORD[x.field] || x.field) + ' of ' + person(x.personId, x.name), label: (FIELD_WORD[x.field] || x.field) + ' of ' + x.name, mark: x })) },
    { title: 'Pictures', rows: h.media.map((x): HiddenRow => ({ target: { kind: 'media', id: x.id }, what: (x.caption ? esc(x.caption) : '<span class="note">No caption</span>') + ' <span class="note">' + code(x.id) + '</span>' +
      (x.people.length ? '<br><span class="note">Shows ' + x.people.map((p) => person(p.id, p.name)).join(', ') + '</span>' : '<br><span class="note">Shows nobody in the record</span>'), label: x.caption || 'the picture ' + x.id, mark: x })) },
    { title: 'Life entries', rows: h.events.map((x): HiddenRow => {
      const word = EVENT_KIND[x.kind] || x.kind, bits = [x.date, x.place].filter(Boolean), said = [word].concat(bits).join(', ');
      return { target: { kind: 'event', id: x.id }, what: '<b>' + esc(word) + '</b>' + (bits.length ? ' · ' + esc(bits.join(' · ')) : '') + ' <span class="note">of ' + person(x.personId, x.name) + (EVENT_ORIGIN[x.origin] ? ', ' + EVENT_ORIGIN[x.origin] : '') + '</span>' + (x.text ? '<br><span class="note">' + esc(x.text) + '</span>' : ''), label: said + ' (' + x.name + ')', mark: x };
    }) },
    { title: 'Journeys', rows: h.journeys.map((x): HiddenRow => ({ target: { kind: 'journey', id: x.id }, what: esc(x.title) + ' <span class="note">' + code(x.id) + '</span>', label: x.title, mark: x })) },
    { title: 'Files of sources', rows: h.sourceFiles.map((x): HiddenRow => ({ target: { kind: 'source-file', id: x.id }, what: esc(x.name || 'A file') + ' <span class="note">' + esc(x.role) + (x.page ? ', page ' + x.page : '') + ' of <a href="#src-' + x.source + '">source ' + x.source + '</a></span>', label: (x.name || 'a file') + ' of source ' + x.source, mark: x })) },
    { title: 'Files attached to suggestions', rows: h.uploads.map((x): HiddenRow => ({ target: { kind: 'upload', id: x.id }, what: esc(x.name), label: x.name, mark: x })) },
    { title: 'Suggestions', note: 'Hiding a suggestion hides its attached files with it; they are listed above and are shown again one by one.', rows: h.suggestions.map((x): HiddenRow => ({ target: { kind: 'suggestion', id: x.id }, what: esc(x.summary), label: x.summary, mark: x })) },
  ];
}

v.adminHidden = (seq) => {
  u.show('<div class="wrap">' + A.adminTabs('admin-hidden') +
    '<p class="note adm-lede">Everything that is hidden now. Hiding takes something out of every member’s sight at once, and out of what assistants are told, and deletes nothing: “Unhide” shows it again. Things are hidden, and removed for good, where they are shown (a person’s admin page, a contribution, a source). A disabled account is on the <a href="#admin-users">Accounts</a> page.</p>' +
    '<div id="hid-flash"></div><div id="hid-list"></div></div>');
  drawHidden(seq);
  u.title('Admin · hidden');
};
function drawHidden(seq: number, said?: string): void {
  /* the list names everyone itself; those who are not hidden are asked for so that their links read as their names */
  const asked = Promise.all([adminApi.hidden(), accountsBySub().then((m) => m, () => null)]).then((r) => needLinks([...r[0].fields.map((x) => x.personId), ...r[0].events.map((x) => x.personId), ...r[0].media.flatMap((x) => x.people.map((p) => p.id))]).then(() => r));
  u.whileLoading(u.el('hid-list'), 'Fetching what is hidden…', asked, { shape: 'rows', count: 4 }).then((r) => {
    if (!A.current(seq)) return;
    const box = u.el('hid-list'), accounts: Accounts = r[1], sections = hiddenSections(r[0]).filter((s) => s.rows.length), rows: HiddenRow[] = [];
    box.innerHTML = sections.length ? sections.map((s) => '<section class="panel"><h2 class="h3">' + s.title + ' (' + s.rows.length + ')</h2>' + (s.note ? '<p class="note">' + s.note + '</p>' : '') +
      '<table class="tbl hid-tbl"><caption class="sr">Hidden: ' + s.title + '</caption><thead><tr><th scope="col">What</th><th scope="col">Hidden</th><th scope="col">By</th><th scope="col">Why</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
      s.rows.map((x) => {
        const i = rows.push(x) - 1;
        return '<tr><td data-th="What"><div>' + x.what + '</div></td><td data-th="Hidden">' + esc(stamp(x.mark.hiddenAt) || '—') + '</td><td data-th="By">' + esc(whoIs(accounts, x.mark.hiddenBy) || '—') + '</td>' +
          '<td data-th="Why">' + (x.mark.reason ? esc(x.mark.reason) : '<span class="note">' + (x.target.kind === 'upload' ? 'Hidden with its suggestion' : 'No reason on record') + '</span>') + '</td>' +
          '<td class="acts"><button type="button" class="btn quiet small" data-unhide="' + i + '">Unhide<span class="sr">: ' + esc(x.label) + '</span></button></td></tr>';
      }).join('') + '</tbody></table></section>').join('') : '<p class="note">Nothing is hidden.</p>';
    buttons(box, '[data-unhide]').forEach((b) => {
      b.addEventListener('click', () => {
        const x = rows[+(b.dataset.unhide || 0)];
        u.ask({ title: 'Show this again?', body: '<p>“' + esc(x.label) + '” goes back to being seen by everyone who could see it before it was hidden, and assistants are told of it again.</p>', ok: 'Unhide', cancel: 'Keep it hidden' }).then((yes) => {
          if (!yes) return;
          busy(b, true, 'Unhiding…');
          adminApi.unhide(x.target).then(() => {
            /* what everyone sees has changed: the record in memory is read again */
            store.invalidate(); A.reloadIndex();
            /* a caption usually ends in a full stop of its own */
            drawHidden(seq, 'Shown again: “' + x.label + '”' + (/[.!?]$/.test(x.label) ? '' : '.'));
          }, (e: StoreError) => { drawHidden(seq, say(e, { not_found: 'That is no longer there: it may have been removed for good.' })); });
        });
      });
    });
    if (said) flashAt('hid-flash', said);
  }, (e: StoreError) => { if (A.current(seq)) u.el('hid-list').innerHTML = '<p class="field-err">What is hidden could not be loaded: ' + esc(e.message) + '</p>'; });
}

/* ================= the change log ================= */
/* the kinds of record the log names (its `table`), in words */
const TABLE_WORD: Record<string, string> = {
  person: 'Person', 'person-names': 'Names of a person', person_name: 'Name', parent_link: 'Parent link', partnership: 'Partnership', source: 'Source', source_file: 'File of a source', citation: 'Citation', media: 'Picture', media_person: 'Who is in a picture', story: 'Chapter', event: 'Life entry', occupation: 'Work', journey: 'Journey', organization: 'Organisation', service_record: 'Service record', place_to_visit: 'Place to visit',
  field: 'Part of a person’s page', 'source-file': 'File of a source (hidden or removed)', upload: 'Attached file', attachment: 'Attached file (removed)', suggestion: 'Suggestion', contribution: 'Contribution', account: 'Account', invite: 'Invite', share: 'Share link', 'web-file': 'File from the web', record: 'Record',
};
const ACTION_WORD: Record<string, string> = {
  create: 'Added', update: 'Changed', delete: 'Deleted', import: 'Imported', merge: 'Merged', undo: 'Undo', move: 'New address', hidden: 'Hidden', unhidden: 'Shown again', removed: 'Removed for good',
  'suggestion-removed': 'Removed for good', 'attachment-removed': 'Removed for good', 'two-factor-reset': 'Helped to sign in again (second step reset)', 'account-removed': 'Removed for good', 'account-disabled': 'Disabled', 'account-enabled': 'Enabled', 'signed-out-everywhere': 'Signed out everywhere',
  'role-changed': 'Role changed', 'assistant-admin-changed': 'Changed what an assistant may do', 'assistant-changes-changed': 'Changed what an assistant may do', 'assistant-connected': 'Connected an assistant', 'invite-created': 'Created', 'invite-link-made': 'Link made', 'invite-sent-again': 'Sent again', 'invite-revoked': 'Revoked', 'identity-confirmed': 'Answered “Yes, this is me”', 'identity-declined': 'Answered “No, that is not me”', 'identity-self-confirmed': 'Found themselves in the tree',
  'identity-claimed': 'Picked themselves (waits for approval)', 'identity-request-approved': 'Request approved', 'identity-request-declined': 'Request declined (or “not them”)', 'link-confirmed': 'Link confirmed', 'link-removed': 'Unlinked', 'contribution-approved': 'Approved', 'contribution-declined': 'Declined',
  'share-created': 'Shared a link', 'share-stopped': 'Stopped a link’s preview',
  'web-file-fetched': 'Asked for', 'web-copy-wanted': 'Cited, to be copied',
};
const fetchSaid = (f: Fetched): string => '<p class="note">' + esc(fetchWords(f)) + '</p>';
/* what a connected app calls itself, and the host it sends people to (the server's list says which it knows) */
const appSaid = (r: { name: string | null; to?: string; host?: string }): string => (r.name ? 'An app that calls itself <b>' + esc(r.name) + '</b>' : 'An app without a name') +
  (r.host ? ' and sends people to <b>' + esc(r.host) + '</b> (' + (r.to === 'known' ? 'an assistant’s own address' : r.to === 'device' ? 'an app on their own device' : 'not an address this site knows') + ')' : '');
const connectedSaid = (r: { token: boolean; name: string | null; to?: string; host?: string }): string => '<p class="note">' + (r.token ? 'A personal access token was made: whatever has it' : appSaid(r)) + ' can read the family record as this account.</p>';
/* an invitation the site emailed: for whom, and where it went */
const invitedSaid = (r: { personId: string; to: string | null }): string => { const x = named(r.personId); return '<p class="note">For ' + (x ? '<a href="#p-' + esc(r.personId) + '">' + esc(x.line.name) + '</a>' : '<code>' + esc(r.personId) + '</code>') + (r.to ? ', emailed to <b>' + esc(r.to) + '</b>' : ', by email') + '.</p>'; };
/* which of the account's assistants (or tokens) was let act as an administrator, or no longer */
const rightSaid = (r: { on: boolean; one: boolean; name: string | null; to?: string; host?: string }, changes: boolean): string => {
  const who = r.host ? appSaid(r) : r.name ? '<b>' + esc(r.name) + '</b>' : r.one ? 'One of their assistants' : 'Their assistants';
  if (changes) return '<p class="note">' + who + (r.on ? ' may make changes without review from here on.' : ' may no longer make changes without review.') + '</p>';
  return '<p class="note">' + who + (r.on ? ' may act as an administrator from here on.' : ' may no longer act as an administrator.') + '</p>';
};
/* changes to the record keep the row before and after; every other action is an audit entry, which never has content */
const WITH_CONTENT = new Set(['create', 'update', 'delete', 'import', 'merge', 'undo']);
/* what the API takes as a filter value */
const FILTER_OK = /^[A-Za-z0-9_|:~/.-]{1,200}$/;
const PAGE = 50;

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
/* a row as "field → value" lines: nested objects by dotted names, lists and the rest as they are written */
function flat(x: unknown, pre: string, out: Map<string, string>): Map<string, string> {
  if (isRecord(x)) Object.keys(x).forEach((k) => { flat(x[k], pre ? pre + '.' + k : k, out); });
  else if (x !== null && x !== undefined && x !== '' && !(Array.isArray(x) && !x.length)) out.set(pre || 'value', typeof x === 'string' ? x : JSON.stringify(x));
  return out;
}
/* the fields an entry changed: [field, before, after] */
function changed(c: Change): [string, string, string][] {
  /* a merge keeps the row that stayed and the row that went in: the change to see is that of the row that stayed */
  const before = flat(c.action === 'merge' && isRecord(c.before) && 'kept' in c.before ? c.before.kept : c.before, '', new Map()), after = flat(c.after, '', new Map());
  const keys = Array.from(new Set(Array.from(before.keys()).concat(Array.from(after.keys())))).sort();
  return keys.filter((k) => before.get(k) !== after.get(k)).map((k): [string, string, string] => [k, before.get(k) || '', after.get(k) || '']);
}
function listed(x: unknown, summary: string): string {
  const rows = Array.from(flat(x, '', new Map()));
  return '<details class="log-all"><summary>' + summary + ' (' + plural(rows.length, 'field') + ')</summary><dl class="facts small">' + rows.map((r) => '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>').join('') + '</dl></details>';
}
/* a readable before → after */
function content(c: Change): string {
  if (c.before === null && c.after === null) return WITH_CONTENT.has(c.action) ? '<p class="note log-gone"><b>Content removed.</b> A removal for good emptied this entry: who, when and why are kept, and nothing of what it held.</p>' : '';
  if (c.before === null) return listed(c.after, c.action === 'undo' ? 'What was put back' : 'What was added');
  if (c.after === null) return listed(c.before, c.action === 'undo' ? 'What the undo took away' : 'What was deleted');
  const rows = changed(c), none = '<span class="note">nothing</span>';
  return (rows.length ? '<table class="tbl log-diff"><caption class="sr">What changed</caption><thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th></tr></thead><tbody>' +
    rows.map((r) => '<tr><td data-th="Field"><code>' + esc(r[0]) + '</code></td><td data-th="Before">' + (r[1] ? '<del>' + esc(r[1]) + '</del>' : none) + '</td><td data-th="After">' + (r[2] ? '<ins>' + esc(r[2]) + '</ins>' : none) + '</td></tr>').join('') + '</tbody></table>' : '<p class="note">No field differs between before and after.</p>') +
    (c.action === 'merge' && isRecord(c.before) && 'merged' in c.before ? listed(c.before.merged, 'The row that was merged in') : '');
}
/* A source by its number, for the rows that carry only that (a citation, a file): the titles the log's own
   entries gave, and the rest asked for once a page of the log is drawn (`sourceTitles`). */
const srcTitle = new Map<number, string>();
function srcNo(x: unknown): number | null { if (typeof x === 'number' && Number.isInteger(x) && x > 0) return x; const m = typeof x === 'string' ? /^s(\d+)$/.exec(x) : null; return m ? +m[1] : null; }
function sourceSaid(n: number): Said {
  const t = srcTitle.get(n) || '';
  return { html: '<a href="#src-' + n + '">source no. ' + n + '</a><span data-src-title="' + n + '">' + (t ? ': ' + esc(t) : '') + '</span>', text: 'source no. ' + n + (t ? ' (' + t + ')' : '') };
}
/* fills in the titles of the sources the cards under `box` name by number alone */
function sourceTitles(box: HTMLElement): void {
  const spans = Array.from(box.querySelectorAll<HTMLElement>('[data-src-title]')).filter((s) => !s.textContent);
  const fill = (): void => { spans.forEach((s) => { const t = srcTitle.get(+(s.dataset.srcTitle || 0)); if (t && s.isConnected) s.textContent = ': ' + t; }); };
  const wanted = Array.from(new Set(spans.map((s) => +(s.dataset.srcTitle || 0)))).filter((n) => n > 0 && !srcTitle.has(n));
  if (!wanted.length) { fill(); return; }
  /* (an administrator linked to nobody has no member route to a source: the administrators' own) */
  const found = linked() ? storiesApi.sources(wanted) : Promise.all(wanted.map((n) => recordApi.source(n))).then((l) => Object.fromEntries(l.flatMap((d) => (d ? [[d.source.n, d.source]] : []))));
  found.then((got) => { wanted.forEach((n) => { if (got[n]) srcTitle.set(n, got[n].title); }); fill(); }, () => { /* the numbers stand alone */ });
}
interface Said { html: string; text: string }
/* the names an entry needs (rowName), asked for before the entries are drawn */
function namesFor(list: Change[]): Promise<Change[]> { const r = logRefs(list); return needNames(r.people, r.pictures).then(() => list); }
/* the row an entry is about, as HTML and as text: in words wherever the row, or the record, says
   who or what it is; the id alone only when nothing else is known */
function rowName(c: Change, accounts: Accounts): Said {
  const row = isRecord(c.after) ? c.after : isRecord(c.before) ? c.before : {}, str = (...keys: string[]): string => { for (const k of keys) { const x = row[k]; if (typeof x === 'string' && x) return x; } return ''; };
  /* a hidden person has no page to lead to: their admin page does */
  const person = (id: string): string => { const x = named(id); return !x ? '<code>' + esc(id) + '</code>' : x.hidden ? '<a href="#admin-person-' + esc(id) + '">' + esc(x.line.name) + '</a> <span class="note">(hidden)</span>' : '<a href="#p-' + esc(id) + '">' + esc(x.line.name) + '</a>'; };
  const plain = (id: string, known?: string): string => named(id)?.line.name || known || id;
  if (c.table === 'person' || c.table === 'person-names') return { html: named(c.rowId) ? person(c.rowId) : esc(str('name') || '') + ' <code>' + esc(c.rowId) + '</code>', text: plain(c.rowId, str('name')) };
  if (c.table === 'field') { const i = c.rowId.lastIndexOf('/'), id = c.rowId.slice(0, i), f = c.rowId.slice(i + 1), word = FIELD_WORD[f] || f; return { html: esc(word) + ' of ' + person(id), text: word + ' of ' + plain(id) }; }
  if (c.table === 'parent_link') { const ids = c.rowId.split('|'); if (ids.length === 2) return { html: person(ids[0]) + ', child of ' + person(ids[1]), text: plain(ids[0]) + ', child of ' + plain(ids[1]) }; }
  const both = (a: string, b: string, how: string): Said => ({ html: person(a) + how + person(b), text: plain(a) + how + plain(b) });
  /* a partnership's id is its two people ("a~b"): the row says them, else the id does */
  const couple = (id: string): Said | null => { const ids = id.split('~'); return ids.length === 2 && ids[0] && ids[1] ? both(ids[0], ids[1], ' and ') : null; };
  if (c.table === 'partnership') { const two = str('person_a_id') && str('person_b_id') ? both(str('person_a_id'), str('person_b_id'), ' and ') : couple(c.rowId); if (two) return two; }
  if (c.table === 'source' && /^s\d+$/.test(c.rowId)) { const n = c.rowId.slice(1), title = str('title'); if (title) srcTitle.set(+n, title); return { html: '<a href="#src-' + n + '">no. ' + n + '</a>' + (title ? ': ' + esc(title) : ''), text: 'source ' + n + (title ? ' (' + title + ')' : '') }; }
  /* a citation: which source, cited for whom or for which link */
  if (c.table === 'citation') {
    const n = srcNo(row.source_id) ?? srcNo(row.source), src = n !== null ? sourceSaid(n) : null;
    const pid = str('person_id', 'personId'), child = str('child_id', 'childId'), parent = str('parent_id', 'parentId'), pair = couple(str('partnership_id', 'partnershipId'));
    const about: Said | null = pid ? { html: person(pid), text: plain(pid) } : child && parent ? both(child, parent, ', child of ') : pair ? { html: 'the partnership of ' + pair.html, text: 'the partnership of ' + pair.text }
      : str('event_id', 'eventId') ? { html: 'a life entry', text: 'a life entry' } : str('journey_id', 'journeyId') ? { html: 'a journey', text: 'a journey' } : str('occupation_id', 'occupationId') ? { html: 'an occupation', text: 'an occupation' } : null;
    if (src || about) return { html: (src ? src.html : 'a source') + (about ? ', cited for ' + about.html : ''), text: (src ? src.text : 'a source') + (about ? ', cited for ' + about.text : '') };
  }
  /* a file of a source */
  if (c.table === 'source_file' || c.table === 'source-file') {
    const n = srcNo(row.source_id) ?? srcNo(row.source), page = typeof row.page === 'number' ? row.page : typeof row.page_number === 'number' ? row.page_number : null, file = str('original_name', 'name');
    if (n !== null) { const src = sourceSaid(n), lead = (file ? file + ', ' : '') + (page !== null ? 'page ' + page + ' of ' : 'a file of '); return { html: esc(lead) + src.html, text: lead + src.text }; }
  }
  /* who is in a picture: the tag's id is the picture and the person ("picture~person") */
  if (c.table === 'media_person') {
    const ids = c.rowId.split('~'), mid = str('media_id') || ids[0] || '', pid = str('person_id') || ids[1] || '', caption = pictureCaption(mid), pic = caption ? '“' + caption + '”' : '';
    if (pid) return { html: person(pid) + ' in the picture ' + (pic ? esc(pic) : '<code>' + esc(mid) + '</code>'), text: plain(pid) + ' in the picture ' + (pic || mid) };
  }
  if (c.table === 'media') { const cap = str('caption') || pictureCaption(c.rowId); if (cap) return { html: esc(cap), text: cap }; }
  if (c.table === 'account') { const a = accounts ? accounts.get(c.rowId) : undefined, name = a ? a.name || a.email : whoIs(accounts, c.rowId), mine = !!st.user && c.rowId === st.user.sub; return { html: esc(name) + (mine && a ? ' <span class="note">(you)</span>' : ''), text: name }; }
  if (c.table === 'story' && str('title')) return { html: esc(str('title')), text: str('title') };
  /* any other row: what it calls itself, and whose it is when it says */
  const what = str('title', 'text', 'name', 'label', 'caption'), whose = str('person_id', 'personId', 'person');
  if (what || (whose && named(whose))) {
    const of = whose && named(whose) ? { html: person(whose), text: plain(whose) } : null;
    /* a row named after its person (a service record's man) is that person, said once */
    if (of && (!what || what === of.text)) return of;
    return { html: esc(what) + (of ? ' of ' + of.html : ''), text: what + (of ? ' of ' + of.text : '') };
  }
  return { html: '<code>' + esc(c.rowId) + '</code>', text: c.rowId };
}
function logHref(table: string, row: string): string { return '#admin-changes?table=' + encodeURIComponent(table) + '&row=' + encodeURIComponent(row); }

v.adminChanges = (seq, query) => {
  const params = new URLSearchParams(query || ''), table = params.get('table') || '', row = params.get('row') || '', members = params.get('who') === 'members';
  const kinds: [string, string][] = [['', 'Everything']];
  Object.keys(TABLE_WORD).sort((a, b) => TABLE_WORD[a].localeCompare(TABLE_WORD[b])).forEach((k) => { kinds.push([k, TABLE_WORD[k]]); });
  /* a kind the list does not know (from a link) is still shown as what is being filtered on */
  if (table && !TABLE_WORD[table]) kinds.push([table, table]);
  u.show('<div class="wrap">' + A.adminTabs('admin-changes') +
    '<div class="filters"><div class="seg" role="group" aria-label="Whose changes"><button type="button" data-who="" aria-pressed="' + !members + '">Everything</button><button type="button" data-who="members" aria-pressed="' + members + '">What members changed</button></div></div>' +
    (members ? '<p class="note adm-lede">What members changed by hand, or through an assistant they let make changes, newest first. It is on the site already. Undo what is not right: say why, and the reason is kept.</p>' :
    '<p class="note adm-lede">Every change to the record, newest first: who, when, what, and the reason given. What an administrator, a member or an approved suggestion changed of a person, a name, a life, a picture, a source, a parent link, a partnership, a journey or a structured record can be undone here, with a reason. What the import of the research files wrote cannot: it is changed in the files, or hidden. Removals for good, and what was hidden, disabled or invited, are listed without their content, and so is every file the site asked another site for because a member’s assistant named it.</p>' +
    '<form class="form log-filter" id="log-f" novalidate>' + u.formTop() + '<div class="log-filter-row">' +
    u.field({ id: 'log-table', label: 'Kind of record', options: kinds, value: table }) +
    u.field({ id: 'log-row', label: 'Row', optional: true, value: row, hint: 'An id, as the log shows it: a person’s id, <code>s12</code> for source 12.', attrs: ' spellcheck="false" autocomplete="off" maxlength="200"' }) +
    '<div class="actions"><button type="submit" class="btn">Show</button>' + (table || row ? '<a class="btn quiet" href="#admin-changes">Show everything</a>' : '') + '</div></div></form>') +
    '<div id="log-flash"></div><div id="log-list"></div><p id="log-more"></p></div>');
  document.querySelectorAll<HTMLButtonElement>('[data-who]').forEach((b) => { b.addEventListener('click', () => { nav.go('admin-changes' + (b.dataset.who ? '?who=members' : '')); }); });
  const form = u.$('log-f', HTMLFormElement);
  if (form) form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = u.el('log-table', HTMLSelectElement).value, r = u.val('log-row');
    if (u.showErrors(form, r && !FILTER_OK.test(r) ? [{ id: 'log-row', msg: 'A row id has only letters, digits and the signs - _ . : / | ~ in it.' }] : [])) return;
    const next = '#admin-changes' + (t || r ? '?' + (t ? 'table=' + encodeURIComponent(t) : '') + (t && r ? '&' : '') + (r ? 'row=' + encodeURIComponent(r) : '') : '');
    if (nav.route() === next.slice(1)) v.adminChanges(seq, query); else nav.go(next.slice(1));
  });
  if ((table && !FILTER_OK.test(table)) || (row && !FILTER_OK.test(row))) { u.el('log-list').innerHTML = '<p class="field-err">That filter cannot be used: a kind or a row id has only letters, digits and the signs - _ . : / | ~ in it.</p>'; }
  else drawLog(seq, { table: table, row: row, members });
  u.title('Admin · change log');
};

function drawLog(seq: number, filter: { table: string; row: string; members: boolean }, said?: string): void {
  let entries: Change[] = [], accounts: Accounts = null;
  const box = u.el('log-list'), more = u.el('log-more');
  const filtered = !!(filter.table || filter.row);
  /* the newest entry this administrator had seen before: what is newer is marked, and from here on they have seen it */
  let seen: string | null = null, news = 0;
  function page(before?: string): Promise<Change[]> { return adminApi.changes({ table: filter.table, row: filter.row, before: before, limit: PAGE, members: filter.members }); }
  function add(list: Change[]): void {
    entries = entries.concat(list);
    list.forEach((c) => { box.appendChild(entryCard(c, accounts, filtered, undo, news > 0 && !!c.member && (seen === null || c.id > seen))); });
    sourceTitles(box);
    more.innerHTML = list.length === PAGE ? '<button type="button" class="btn quiet" id="log-older">Load older</button>' : entries.length ? '<span class="note">That is the whole log' + (filtered ? ' for this filter' : '') + ': ' + plural(entries.length, 'entry', 'entries') + '.</span>' : '';
    const older = u.$('log-older', HTMLButtonElement);
    if (older) older.addEventListener('click', () => {
      busy(older, true, 'Loading…');
      const first = entries.length;
      page(entries[entries.length - 1].id).then(namesFor).then((next) => {
        if (!A.current(seq)) return;
        add(next);
        /* the focus goes to the first of the older entries, not back to the top */
        const card = box.children[first];
        if (card instanceof HTMLElement) { card.tabIndex = -1; card.focus({ preventScroll: true }); }
      }, (e: StoreError) => { busy(older, false); more.insertAdjacentHTML('beforeend', '<p class="field-err" role="alert">' + esc(say(e)) + '</p>'); });
    });
  }
  /* Undo: asks why, asks once more, tries, and when the row has changed again since, says what would be
     overwritten before forcing it. The reason is kept on the undo's own entry. */
  function undo(c: Change, b: HTMLButtonElement, formBox: HTMLElement): void {
    const name = rowName(c, accounts).text, kind = (TABLE_WORD[c.table] || c.table).toLowerCase();
    const fields = changed(c).map((r) => r[0]);
    /* `not_undoable` is said in the API's own words: it tells an entry of the import from the rest */
    const refused: Record<string, string> = {
      already_undone: 'That change has already been undone.', not_found: 'That entry is no longer in the log.',
      has_account: 'This person has an account by now. Remove the account, or link it to someone else, before taking the person out of the record.',
    };
    if (!formBox.hidden) { formBox.hidden = true; formBox.innerHTML = ''; return; }
    const what = c.before === null ? 'This entry <b>added</b> the ' + esc(kind) + ' ' + esc(name) + '. Undoing it <b>deletes</b> ' + esc(name) + ' from the record' + (c.table === 'person' ? ', with their links to parents, children and partners, their life entries and their citations' : c.table === 'source' ? ', with its files' : ', with its citations') + '.' :
      c.after === null ? 'This entry deleted the ' + esc(kind) + ' ' + esc(name) + '. Undoing it puts it back as it was' + (c.table === 'parent_link' || c.table === 'partnership' ? ', with the sources that were cited for it where those sources are still in the record' : '') + '.' :
      'The ' + esc(kind) + ' ' + esc(name) + ' goes back to how it was before this change' + (fields.length ? ': ' + fields.map((f) => '<code>' + esc(f) + '</code>').join(', ') : '') + '.';
    /* changed again since: the later changes that still stand are what forcing it would overwrite */
    const force = (): Promise<boolean> => adminApi.changes({ table: c.table, row: c.rowId, limit: 100 }).then((l) => l, (): Change[] => []).then((list) => {
      const later = list.filter((x) => x.id > c.id && !x.undoneAt && x.action !== 'undo');
      return u.ask({
        title: 'Changed again since. Undo anyway?',
        body: '<p>' + esc(name) + ' has been changed again since this entry. Undoing anyway puts the whole ' + esc(kind) + ' back as it was before the change of ' + esc(stamp(c.at)) + (c.before === null ? ', which means deleting it' + (c.table === 'source' ? ' and every citation of it' : '') : '') + '. <b>What was changed on it since is overwritten:</b></p>' +
          (later.length ? '<ul>' + later.map((x) => { const f = changed(x).map((r) => r[0]); return '<li>' + esc(stamp(x.at)) + ', by ' + esc(byWhom(x, accounts)) + ': ' + esc(ACTION_WORD[x.action] || x.action) + (f.length ? ' (' + f.map((k) => '<code>' + esc(k) + '</code>').join(', ') + ')' : '') + '</li>'; }).join('') + '</ul>' : '<p class="note">The later changes could not be listed. Look at the log of this row first.</p>') +
          '<p><b>This cannot be undone here.</b></p>',
        ok: 'Undo anyway', cancel: 'Leave it', danger: true,
      });
    });
    reasonForm(formBox, {
      id: 'log-undo-' + c.id.replace(/[^A-Za-z0-9_-]/g, ''), legend: 'Undo the change of ' + stamp(c.at), submit: 'Undo this change…', danger: true, opener: b, words: refused,
      intro: what + ' Say why it is taken back: the reason is kept in the log, on the undo’s own entry.',
      confirm: { title: 'Undo the change of ' + stamp(c.at) + '?', body: '<p>' + what + '</p><p>The undo is written to the log as a change of its own. <b>An undo cannot itself be undone here</b>: to reverse it, the change has to be made again by hand.</p>', ok: 'Undo this change' },
      run: (reason) => adminApi.undo(c.id, reason).then(null, (e: StoreError) => {
        if (e.code !== 'changed_since') throw e;
        return force().then((yes) => {
          if (!yes) throw Object.assign(new Error('Not undone: ' + name + ' has been changed again since, and was left as it is.'), { status: 409, code: 'left' });
          return adminApi.undo(c.id, reason, true);
        });
      }),
      done: () => { store.invalidate(); A.reloadIndex(); drawLog(seq, filter, 'Undone: the change of ' + stamp(c.at) + ' to ' + name + '. The undo is in the log as an entry of its own, with your reason.'); },
    });
  }
  u.whileLoading(u.el('log-list'), 'Fetching the change log…', Promise.all([page().then(namesFor), accountsBySub().then((m) => m, () => null), adminApi.newChanges().then((x) => x, () => ({ count: 0, seen: null }))]), { shape: 'cards', count: 4 }).then((r) => {
    if (!A.current(seq)) return;
    accounts = r[1];
    seen = r[2].seen; news = r[2].count;
    if (news && !filtered && !said) flashAt('log-flash', (news === 1 ? '1 change' : (news >= 99 ? '99 changes or more' : news + ' changes')) + ' by members since you last looked' + (filter.members ? ', marked “New”.' : '. Choose “What members changed” to see them by themselves.'));
    /* looked through: only where members’ changes are shown by themselves, from the newest */
    if (news && filter.members && !filtered && r[0][0]) adminApi.sawChanges(r[0][0].id).then(() => { refreshTabs(); }, () => undefined);
    box.innerHTML = r[0].length ? '' : '<p class="note">' + (filter.members ? 'No member has changed anything here yet.' : filtered ? 'The log has nothing for this filter.' : 'The log is empty.') + '</p>';
    add(r[0]);
    if (said) flashAt('log-flash', said);
  }, (e: StoreError) => { if (A.current(seq)) box.innerHTML = '<p class="field-err">The change log could not be loaded: ' + esc(e.message) + '</p>'; });
}
function byWhom(c: Change, accounts: Accounts): string { return c.by ? whoIs(accounts, c.by) + (c.assistant ? ', through ' + c.assistant : '') : c.actor === 'import' ? 'the import of the record' : c.actor; }

function entryCard(c: Change, accounts: Accounts, filtered: boolean, undo: (c: Change, b: HTMLButtonElement, formBox: HTMLElement) => void, fresh: boolean): HTMLElement {
  const el = document.createElement('article'), name = rowName(c, accounts);
  el.className = 'card log-entry' + (c.undoneAt ? ' st-rejected' : '');
  el.innerHTML = '<header class="card-h"><p class="note"><time datetime="' + esc(c.at) + '">' + esc(stamp(c.at)) + '</time> · by ' + esc(byWhom(c, accounts)) + '</p>' +
    '<h2>' + esc(ACTION_WORD[c.action] || c.action) + ' <span class="log-kind">· ' + esc((TABLE_WORD[c.table] || c.table).toLowerCase()) + '</span> ' + name.html + '</h2>' +
    (c.undoneAt || c.suggestionId && !c.member || c.undoes || fresh ? '<p class="log-tags">' + (fresh ? '<span class="status pending">New</span>' : '') + (c.undoneAt ? '<span class="status rejected">Undone ' + esc(u.date(c.undoneAt)) + '</span>' : '') + (c.suggestionId && !c.member ? '<span class="status approved">From a suggestion</span>' : '') + (c.undoes ? '<span class="status">Takes back an earlier change</span>' : '') + '</p>' : '') + '</header>' +
    (c.reason ? '<p class="admin-note"><b>Reason:</b> ' + esc(c.reason) + '</p>' : '') + (c.fetch ? fetchSaid(c.fetch) : '') + (c.right ? rightSaid(c.right, c.action === 'assistant-changes-changed') : '') + (c.connected ? connectedSaid(c.connected) : '') + (c.invited ? invitedSaid(c.invited) : '') + content(c) +
    /* the button is there for the entries the API says can be taken back (never what the import wrote) */
    '<div class="actions">' + (c.canUndo ? '<button type="button" class="btn quiet small" data-undo>Undo this change<span class="sr"> of ' + esc(stamp(c.at)) + ' to ' + esc(name.text) + '</span></button>' : '') +
    (filtered ? '' : '<a class="log-row" href="' + esc(logHref(c.table, c.rowId)) + '">Only this row<span class="sr">: ' + esc(name.text) + '</span></a>') + '</div><div class="log-undo" hidden></div>';
  const b = el.querySelector('[data-undo]');
  if (b instanceof HTMLButtonElement) b.addEventListener('click', () => { undo(c, b, part(el, '.log-undo', HTMLElement)); });
  return el;
}

if (st.api) {
  addRoute({ match: 'admin-hidden', view: (n) => { v.adminHidden(n); }, nav: 'admin', admin: true, open: true });
  /* `#admin-changes?table=person&row=<id>` opens the log of one row: other admin pages link to it */
  addRoute({ match: /^admin-changes(?:\?(.*))?$/, view: (n, m) => { v.adminChanges(n, m ? m[1] : null); }, nav: 'admin', admin: true, open: true });
}
