/* A member's own story (api mode only): where they have lived, their moves from one town to another, the
   dated events of their life, their profile picture with its square, and their other pictures. The page `#my-story`, and the later steps of
   the first-sign-in setup (`v.setupSteps`: details, picture, life), which are the same blocks.

   Everything is about the member's own person. What the family sees, and when, is the API's rule
   (`mode`): with `approve-first` an entry is seen by its author and the administrators until an
   administrator approves the contribution; with `publish-then-review` it is seen by everyone at once.
   Places are towns: a street address is refused, here and by the API. A picture is checked before a byte
   is sent (JPEG or PNG only, the size cap), and is only ever shown through the API's signed links.

   Somebody who waits for an administrator to say who they are (setup.ts) fills in the same steps: the record is closed to
   them (`A.gated()`), so there is no moving with others and nobody to name in a picture, and what they add is theirs alone.

   Of the people in the tree it needs only the member's own person and those named in their pictures and moves, and
   asks for them by id before it draws them. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { AT_ONCE, approveFirst } from './hand.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { setupApi } from './setup-api.ts';
import { cropControl } from './crop.ts';
import { dateControl, dateField, dateSureLock, dateValueCheck, dateValueSet, dateValueText, dateWire } from './datefield.ts';
import { placeField, placeSend, placeWire, placesReady } from './placefield.ts';
import { panelAttrs, tabOf, tabsHtml, tabsLast, tabsLive, tabsWire } from './tabs.ts';
import type { Tabs, TabsDef } from './tabs.ts';
import { photoHints } from './photo-hints.ts';
import { megabytes, PICTURE_ACCEPT, PICTURE_MAX_BYTES, PICTURE_REFUSAL, pictureProblem, pictureSrc, sendPicture, storyApi, yearIn } from './story-api.ts';
import type { CropControl } from './crop.ts';
import type { SetupLaterStep, SetupStatus } from './setup-api.ts';
import type { Story, StoryEvent, StoryEventInput, StoryEventKind, StoryPicture, StoryPicturePatch, StoryReview, StoryStatus } from './story-api.ts';
import { MEANS_OPTIONS, endsOf, howOf, isWithdrawn, journeyDraftOf, journeyRecord, journeyRefusal, journeyTitle, peopleList, placeHintOf, plainIn, proposeApi } from './propose.ts';
import type { PlaceControl } from './placefield.ts';
import type { FormError } from './ui.ts';
import type { PersonLine, StoreError, Suggestion } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** `#my-story`: the member's own homes, moves, events and pictures, each with its review state, one tab each
        (`#my-story-<tab>`; none: the first, or the last one shown in this visit). True when the page was showing
        already and only the tab changed: the router then leaves focus and scroll alone. */
    myStory(n: number, tab?: string): boolean | void;
    /** The setup's steps after identity (details, picture, life), drawn inside the shell's `#setup-step`; `refresh` is called once a step is done or skipped. */
    setupSteps(n: number, status: SetupStatus, refresh: () => void): void;
  }
}

const esc = u.esc, field = u.field, val = u.val;

/** Said at every place field before anything is typed, and again when the API answers `street_address`. */
const STREET = 'Town or city only. Please do not enter street addresses.';
const THIS_YEAR = new Date().getFullYear();
const FIRST_YEAR = 1850;
const YEAR_ATTRS = ' inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off"';
/** The dates of a member's own life: from FIRST_YEAR to this year, at most 80 characters as the story routes keep them. */
const LIFE_DATE = { min: FIRST_YEAR, maxLen: 80 };
/* residence is not here: places lived in have their own section */
const KINDS: readonly (readonly [StoryEventKind, string])[] = [['birth', 'Birth'], ['baptism', 'Baptism or christening'], ['work', 'Work'], ['military', 'Military service'], ['migration', 'A move'], ['marriage', 'Marriage'], ['other', 'Something else']];
const KIND_WORD: Record<string, string> = { residence: 'Lived here', birth: 'Birth', baptism: 'Baptism', work: 'Work', military: 'Military service', migration: 'Move', marriage: 'Marriage', other: 'Other' };
/** The kinds that can last: they take a last year as well. */
const LASTS: Record<string, boolean> = { work: true, military: true, other: true };

/** What the blocks of one page share: the story as last read, and the redraws to run after a change. */
interface Ctx {
  story: Story;
  /** Goes up when a portrait is cut again or a picture changes, so the addresses of the pictures change with it. */
  fresh: number;
  draws: (() => void)[];
  /** How many moves the member has sent, once they are read (the page's tab says it). */
  moves?: (n: number) => void;
}
/** One block of the page: a list and the form that adds to it. */
interface Block {
  /** What the block is called in a message ("Where you have lived"). */
  name: string;
  /** Something has been typed or chosen that is not saved yet. */
  dirty(): boolean;
  focus(): void;
}
interface SetupHooks {
  /** Marks the step done (or skipped) and lets the shell move on. `form` is where a failure is said. */
  finish(action: 'done' | 'skip', btn: HTMLElement, form: HTMLElement): void;
}

/* the people met through the pickers on this visit, by id: the light index may not be loaded during the setup */
const met: Record<string, PersonLine> = {};
function personOf(id: string): PersonLine { return met[id] || st.P[id] || { id, name: 'Someone in the tree' }; }

/* ---------- small things every block uses ---------- */

function toSetup(e: StoreError): boolean {
  if (e.code !== 'identity_required' && e.code !== 'unlinked') return false;
  nav.go('setup');
  return true;
}
/* an answer of the API, said where it belongs: at the field it is about, else at the top of the form */
function failed(form: HTMLElement, e: StoreError, at: { place?: string; file?: string; people?: string }): void {
  if (toSetup(e)) return;
  let id = '', msg = e.message || 'Something went wrong. Try again.';
  if (e.code === 'street_address' && at.place) { id = at.place; msg = STREET; }
  else if (e.code === 'not_an_image' && at.file) { id = at.file; msg = PICTURE_REFUSAL; }
  else if ((e.code === 'invalid_upload' || e.code === 'too_large' || e.code === 'upload_failed' || e.code === 'too_many_uploads' || e.code === 'network' || e.code === 'cancelled') && at.file) id = at.file;
  else if (e.code === 'invalid_person' && at.people) id = at.people;
  u.showErrors(form, [{ id, msg }]);
}
/* the people a story of one's own names (the member, and those in their pictures) and what its place fields guess from */
function ready(s: Story): Promise<void> {
  if (A.gated()) return Promise.resolve();
  return Promise.all([A.need([s.personId, ...s.pictures.flatMap((x) => x.people)]), placesReady()]).then(() => undefined);
}
function reload(cx: Ctx): Promise<void> {
  return storyApi.get().then((s) => {
    cx.story = s;
    const draw = (): void => { cx.draws.forEach((d) => { d(); }); };
    return ready(s).then(draw, draw);
  });
}
/* after a change: read the story again and redraw; a failure to re-read is not a failure of the change */
function changed(cx: Ctx, then: () => void, picture?: boolean): void {
  if (picture) cx.fresh++;
  reload(cx).then(then, (e: StoreError) => { if (!toSetup(e)) then(); });
}
function plain(id: string, what: string, max: number, errs: FormError[]): string {
  const s = val(id);
  if (s.length > max) errs.push({ id, msg: what + ' can be at most ' + max + ' characters (it has ' + s.length + ').' });
  else if (/[<>]/.test(s)) errs.push({ id, msg: what + ' must be plain text: leave out < and >.' });
  return s;
}
/* a year field: null when empty, undefined (with a message) when it is not a year the API takes */
function yearInField(id: string, what: string, errs: FormError[]): number | null | undefined {
  const s = val(id);
  if (!s) return null;
  const n = Number(s);
  if (!/^\d{4}$/.test(s) || n < FIRST_YEAR || n > THIS_YEAR) { errs.push({ id, msg: what + ' must be a year from ' + FIRST_YEAR + ' to ' + THIS_YEAR + '.' }); return undefined; }
  return n;
}
/* a date as the member wrote it; a plain calendar date is shown as every other date on the site */
function written(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? u.date(new Date(+m[1], +m[2] - 1, +m[3])) : s;
}
function whenOf(e: StoryEvent): string {
  const from = e.date ? written(e.date) : e.year ? String(e.year) : '';
  return e.endYear && String(e.endYear) !== from ? (from || 'until') + (from ? ' – ' : ' ') + e.endYear : from;
}
/* The review state of one entry: what became of the contribution it was sent with (`status`). A declined entry
   stays with its author and the administrators. An approved one stays as it is while a change of it waits. */
function reviewChip(e: { status: StoryStatus; waiting?: true }, story: Story): string {
  if (A.gated()) return '<span class="status approved">Saved</span>';
  if (e.status === 'approved') return '<span class="status approved">' + (story.mode === 'publish-then-review' ? 'Visible to the family' : 'Approved') + '</span>' + (e.waiting ? ' <span class="status pending">Change waiting<span class="sr"> for an administrator</span></span>' : '');
  return e.status === 'declined' ? '<span class="status rejected">Declined</span>' : '<span class="status pending">Waiting for an administrator</span>';
}
/* What the administrator wrote, said at the declined entry itself. The note is the contribution's (an entry
   carries none of its own), so it is known while the member's newest contribution is the declined one. */
function declinedNote(e: { status: StoryStatus }, story: Story): string {
  const c = story.contribution, note = e.status === 'declined' && c && c.status === 'declined' ? c.note : '';
  return note ? '<span class="story-declined"><b>The administrator’s note:</b> ' + esc(note) + '</span>' : '';
}
/* in a table the note is a line of its own under the entry, the width of the table */
function noteRow(note: string, cols: number, on: boolean): string { return note ? '<tr class="story-note-row' + (on ? ' on' : '') + '"><td colspan="' + cols + '">' + note + '</td></tr>' : ''; }
function rowClass(on: boolean, note: string): string { const c = [on ? 'on' : '', note ? 'has-note' : ''].filter(Boolean).join(' '); return c ? ' class="' + c + '"' : ''; }
/* a declined entry is sent again by changing it: its buttons and its form say so */
const AGAIN = 'Change and send again';
/* what the family sees is changed by the rules of the page: some of it an administrator agrees to first */
const ASKED = 'Sent. It is waiting for an administrator, and stays as it was until then.';
/* what deleting an entry does, for the question before it */
function deleting(e: { review: StoryReview }): string {
  return '<p>' + (e.review === 'approved' ? (approveFirst() ? 'The entry goes from your story and from the family’s record. If it rests on a document, an administrator agrees to that first, and it stays until then.' : 'The entry goes from your story and from the family’s record.') : 'The entry is deleted from your story. This cannot be undone, but you can add it again.') + '</p>';
}
/* `shown`: where members' changes show at once, so does what is sent again (not of somebody who waits to be put in the tree) */
function sentAgain(form: HTMLElement, shown: boolean): void { u.okMsg(form, shown ? 'Sent again. ' + AT_ONCE : 'Sent again. It is waiting for an administrator.'); }
function set(id: string, value: string): void { const e = u.$(id); if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement) e.value = value; }
function heading(id: string, text: string): string { return '<h2 class="h3" id="' + id + '" tabindex="-1">' + esc(text) + '</h2>'; }
/* a failure with no form to say it in: one line at the end of the element it concerns */
function sayAt(el: HTMLElement, msg: string): void {
  let p = el.querySelector<HTMLElement>(':scope > .story-fail');
  if (!p) { p = document.createElement('p'); p.className = 'field-err story-fail'; p.setAttribute('role', 'alert'); el.appendChild(p); }
  p.textContent = msg;
}
function focusOn(id: string): void { const e = u.$(id); if (e) e.focus(); }

/* ---------- the top of the page: what the family sees and when, and where the contribution stands ---------- */

function visibility(mode: string): string {
  /* (somebody who waits to be put in the tree is on no page yet) */
  return mode === 'publish-then-review' && !A.gated()
    ? 'What you add shows to the family straight away, your pictures too. It is kept in the change log.'
    : 'What you add is visible to you and the administrators at once, and to the rest of the family after an administrator approves it.';
}
function contributionHtml(story: Story): string {
  const c = story.contribution;
  if (!c) return '';
  const note = c.note ? '<p class="story-note"><b>The administrator’s note:</b> ' + esc(c.note) + '</p>' : '';
  if (c.status === 'approved') return '<div class="story-state"><p><span class="status approved">Approved</span> An administrator has approved what you added. It is part of the family record.</p>' + note + '</div>';
  /* (where what is added shows at once, something newer than what was declined may be on the page already) */
  if (c.status === 'declined') return '<div class="story-state"><p><span class="status rejected">Declined</span> ' + (story.mode === 'publish-then-review' ? 'An administrator declined something you added. It is still here, marked “Declined” and visible to you and the administrators only. To send it again, correct it with “' + AGAIN + '” beside it.' : 'An administrator declined your latest additions. They are still here, marked “Declined” and visible to you and the administrators only. To send one in again, use “' + AGAIN + '” beside it.') + '</p>' + note + '</div>';
  return '<div class="story-state"><p><span class="status pending">Waiting for an administrator</span> ' + (story.mode === 'publish-then-review' ? 'Some of what you added before is still with the administrators, who approve it in one go. Anything you add now shows straight away.' : 'What you have added is with the administrators, who approve it in one go.') + '</p>' + note + '</div>';
}
function topBlock(box: HTMLElement, cx: Ctx): void {
  function draw(): void { if (box.isConnected) box.innerHTML = '<p class="flash" id="st-vis">' + esc(visibility(cx.story.mode)) + '</p>' + contributionHtml(cx.story); }
  cx.draws.push(draw); draw();
}

/* ---------- where you have lived: place, from, to ---------- */

function homesBlock(box: HTMLElement, cx: Ctx): Block {
  let editing: string | null = null, again = false;
  box.innerHTML = heading('sh-h', 'Where you have lived') + '<div id="sh-list"></div>' +
    '<form class="form story-form" id="sh-form" novalidate><h3 class="story-form-h" id="sh-title">Add a place you have lived</h3>' + u.formTop() +
    placeField('sh-place', 'Where it was', { required: true }) +
    '<div class="story-row">' + field({ id: 'sh-from', label: 'From (year)', optional: true, attrs: YEAR_ATTRS }) + field({ id: 'sh-to', label: 'To (year)', optional: true, attrs: YEAR_ATTRS }) + '</div>' +
    '<p class="hint">Leave “To” empty for where you live now.</p>' +
    '<div class="actions"><button class="btn" type="submit" id="sh-go">Add this place</button><button class="btn quiet" type="button" id="sh-cancel" hidden>Cancel</button></div></form>';
  const list = u.el('sh-list'), form = u.el('sh-form', HTMLFormElement), go = u.el('sh-go'), cancel = u.el('sh-cancel'), where = placeWire('sh-place');
  const homes = (): StoryEvent[] => cx.story.events.filter((e) => e.kind === 'residence');

  function draw(): void {
    if (!box.isConnected) return;
    const rows = homes();
    list.innerHTML = !rows.length ? '<p class="note">No places yet.</p>' :
      '<table class="tbl story-tbl"><caption class="sr">The places you have lived</caption><thead><tr><th scope="col">Place</th><th scope="col">From</th><th scope="col">To</th><th scope="col">Review</th><th scope="col"><span class="sr">Change or delete</span></th></tr></thead><tbody>' +
      rows.map((e) => '<tr' + rowClass(e.id === editing, declinedNote(e, cx.story)) + '><td data-th="Place"><b>' + esc(e.place) + '</b></td><td data-th="From">' + esc(e.year || '—') + '</td><td data-th="To">' + esc(e.endYear || '—') + '</td><td data-th="Review"><div>' + reviewChip(e, cx.story) + '</div></td>' +
        '<td class="acts"><button type="button" class="btn quiet small" data-edit="' + esc(e.id) + '">' + (e.status === 'declined' ? AGAIN : 'Change') + '<span class="sr"> ' + esc(e.place) + '</span></button><button type="button" class="btn quiet small" data-del="' + esc(e.id) + '">Delete<span class="sr"> ' + esc(e.place) + '</span></button></td></tr>' + noteRow(declinedNote(e, cx.story), 5, e.id === editing)).join('') + '</tbody></table>';
  }
  function mode(e: StoryEvent | null): void {
    editing = e ? e.id : null; again = !!e && e.status === 'declined';
    u.clearErrors(form);
    where.set(e ? e.place : ''); set('sh-from', e && e.year ? String(e.year) : ''); set('sh-to', e && e.endYear ? String(e.endYear) : '');
    u.el('sh-title').textContent = again ? 'Change this place and send it again' : e ? 'Change this place' : 'Add a place you have lived';
    go.textContent = again ? 'Save and send again' : e ? 'Save the change' : 'Add this place'; cancel.hidden = !e;
    draw();
  }
  list.addEventListener('click', (ev) => {
    const ed = u.hit(ev, '[data-edit]'), del = u.hit(ev, '[data-del]');
    const e = homes().find((x) => x.id === ((ed && ed.dataset.edit) || (del && del.dataset.del)));
    if (!e) return;
    if (ed) { mode(e); focusOn(where.focusId()); return; }
    u.ask({ title: 'Delete ' + e.place + ' from where you have lived?', body: deleting(e), ok: 'Delete the entry', cancel: 'Keep it', danger: true }).then((yes) => {
      if (!yes) return;
      storyApi.removeEvent(e.id).then((r) => { if (editing === e.id) mode(null); changed(cx, () => { if (r.waiting) u.okMsg(form, ASKED); focusOn('sh-h'); }); }, (err: StoreError) => { failed(form, err, {}); });
    });
  });
  cancel.addEventListener('click', () => { mode(null); focusOn('sh-h'); });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const errs: FormError[] = [], place = where.check(errs, { required: true, maxLen: 120 }).text, from = yearInField('sh-from', 'The first year', errs), to = yearInField('sh-to', 'The last year', errs);
    if (typeof from === 'number' && typeof to === 'number' && to < from) errs.push({ id: 'sh-to', msg: 'The last year cannot be before the first.' });
    if (u.showErrors(form, errs) || from === undefined || to === undefined) return;
    const was = editing, resent = again, body: StoryEventInput = was ? { kind: 'residence', place, fromYear: from, toYear: to } : { kind: 'residence', place };
    if (!was && from !== null) body.fromYear = from;
    if (!was && to !== null) body.toYear = to;
    u.busy(go, true, 'Saving…');
    (was ? storyApi.updateEvent(was, body).then((r) => ({ waits: r.waiting, shown: r.event.review === 'approved' })) : storyApi.addEvent(body).then(() => ({ waits: false, shown: false }))).then(({ waits, shown }) => {
      u.busy(go, false); mode(null);
      changed(cx, () => { if (resent) sentAgain(form, shown && !A.gated()); else u.okMsg(form, waits ? ASKED : was ? 'Changed.' : 'Added. Add another, or go on.'); focusOn(where.focusId()); });
    }, (e: StoreError) => { u.busy(go, false); failed(form, e, { place: where.focusId() }); });
  });
  cx.draws.push(draw); draw();
  return { name: 'Where you have lived', dirty: () => !!(editing || where.dirty() || val('sh-from') || val('sh-to')), focus: () => { focusOn(where.focusId()); } };
}

/* ---------- moves: from one town to another ----------
   The story routes take no journey, so a member's own move is sent the way every journey is proposed: a
   `journey` suggestion about themselves (propose.ts), with their own account as its source. An administrator
   approves it into the record's journeys; until then it is listed here as waiting, and the member can change
   it (the new version is sent, then the old one withdrawn) or delete it (it is withdrawn). One an administrator
   turned down can be changed and sent again. */

function movesBlock(box: HTMLElement, cx: Ctx): Block {
  const me = st.P[cx.story.personId], user = st.user;
  const name = me ? me.name : user ? (user.givenName + ' ' + user.familyName).trim() : 'A member of the family';
  box.innerHTML = heading('sm-h', 'Moves and journeys') + '<p class="note">When you moved from one town to another, or made a journey worth remembering. ' + (approveFirst() ? 'An administrator adds each one to the family’s journeys, where it shows on your page and on the map.' : 'Each one joins the family’s journeys straight away, and shows on your page and on the map.') + '</p><div id="sm-list"></div>' +
    '<form class="form story-form" id="sm-form" novalidate><h3 class="story-form-h" id="sm-title">I moved</h3>' + u.formTop() +
    '<p class="hint">Give where you moved from, where you moved to, or both.</p>' +
    placeField('sm-from', 'Where you moved from') + placeField('sm-to', 'Where you moved to') +
    dateField('sm-when', 'When you moved', false, '', { sure: true }) +
    field({ id: 'sm-how', label: 'How you travelled', optional: true, options: MEANS_OPTIONS, value: '' }) +
    field({ id: 'sm-ship', label: 'Name of the ship', optional: true, attrs: ' maxlength="120" autocomplete="off"', cls: 'sm-ship' }) +
    '<div class="field" id="sm-who"></div>' +
    (approveFirst() ? '<p class="hint">Until an administrator has added a move to the family’s journeys, you can change it or delete it here.</p>' : '<p class="hint">To change one later, open your page and choose Edit.</p>') +
    '<div class="actions"><button class="btn" type="submit" id="sm-go">' + (approveFirst() ? 'Send this move' : 'Add this move') + '</button><button class="btn quiet" type="button" id="sm-cancel" hidden>Cancel</button></div></form>';
  const list = u.el('sm-list'), form = u.el('sm-form', HTMLFormElement), go = u.el('sm-go'), cancel = u.el('sm-cancel'), how = u.el('sm-how', HTMLSelectElement), ship = form.querySelector<HTMLElement>('.sm-ship');
  const fromAt = placeWire('sm-from'), toAt = placeWire('sm-to'), when = dateControl('sm-when');
  dateWire('sm-when');
  /* the date the form opened with (a move being changed): sent back unchanged, it is not judged again */
  let whenWas = '';
  const who = peopleList(u.el('sm-who'), { id: 'sm-person', label: 'Who moved with you', optional: true, hint: 'You are counted already. Find each other person by name; you can add several.', skip: cx.story.personId, onChange: () => { who.get().forEach((x) => { met[x.id] = x; }); } });
  let sent: Suggestion[] | null = null;
  /* the move being changed: one that still waits (it is withdrawn once the new version is sent), or one that was turned down */
  let editing: Suggestion | null = null;
  function byShip(): void { if (ship) ship.hidden = how.value !== 'ship'; }
  how.addEventListener('change', byShip); byShip();

  function chip(sg: Suggestion): string {
    return sg.status === 'approved' ? '<span class="status approved">' + (approveFirst() ? 'Approved' : 'In the family’s journeys') + '</span>' : sg.status === 'rejected' ? '<span class="status rejected">Declined</span>' : '<span class="status pending">Waiting for an administrator</span>';
  }
  function draw(): void {
    if (!box.isConnected || !sent) return;
    if (cx.moves) cx.moves(sent.length);
    list.innerHTML = !sent.length ? '<p class="note">No moves yet.</p>' :
      '<table class="tbl story-tbl"><caption class="sr">The moves and journeys you have added</caption><thead><tr><th scope="col">Move</th><th scope="col">When</th><th scope="col">Review</th><th scope="col"><span class="sr">Change or delete</span></th></tr></thead><tbody>' +
      sent.map((sg) => {
        const j = journeyDraftOf(sg);
        if (!j) return '';
        const mates = j.people.filter((x) => x.id !== cx.story.personId).map((x) => personOf(x.id).name), more = [howOf(j), mates.length ? 'with ' + mates.join(', ') : ''].filter(Boolean).join(' · ');
        const link = sg.status === 'approved' && j.id ? '<br><a href="#journey-' + esc(encodeURIComponent(j.id)) + '">See the journey</a>' : '';
        const what = '<span class="sr"> the move ' + esc(endsOf(j)) + '</span>';
        const acts = sg.status === 'pending' ? '<button type="button" class="btn quiet small" data-edit="' + esc(sg.id) + '">Change' + what + '</button><button type="button" class="btn quiet small" data-del="' + esc(sg.id) + '">Delete' + what + '</button>' :
          sg.status === 'rejected' ? '<button type="button" class="btn quiet small" data-edit="' + esc(sg.id) + '">' + AGAIN + what + '</button>' : '';
        const on = !!editing && editing.id === sg.id, note = sg.note ? '<span class="story-declined"><b>The administrator’s note:</b> ' + esc(sg.note) + '</span>' : '';
        return '<tr' + rowClass(on, note) + '><td data-th="Move"><div><b>' + esc(endsOf(j)) + '</b>' + (more ? '<br>' + esc(more) : '') + link + '</div></td><td data-th="When">' + esc([j.depart, j.arrive].filter(Boolean).join(' – ') || '—') + '</td><td data-th="Review"><div>' + chip(sg) + '</div></td>' +
          (acts ? '<td class="acts">' + acts + '</td>' : '<td class="acts none"></td>') + '</tr>' + noteRow(note, 4, on);
      }).join('') + '</tbody></table>';
  }
  /* the member's own journey suggestions: those they travel in themselves, without the ones they took back */
  function read(then?: () => void): void {
    /* with those who travelled with the member */
    const moves = store.mySuggestions().then((all) => A.need(all.flatMap((sg) => journeyDraftOf(sg)?.people.map((x) => x.id) || [])).then(() => all));
    u.whileLoading(list, 'Looking for the moves you have sent…', moves, { shape: 'rows', count: 3 }).then((all) => {
      sent = all.filter((sg) => { const j = journeyDraftOf(sg); return !!j && !isWithdrawn(sg) && j.people.some((x) => x.id === cx.story.personId); }).sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));
      if (editing && !sent.some((sg) => editing !== null && sg.id === editing.id)) editing = null;
      draw(); if (then) then();
    }, (e: StoreError) => {
      if (toSetup(e) || !box.isConnected) return;
      list.innerHTML = '<p class="field-err" role="alert">The moves you have sent could not be read. ' + esc(e.message || '') + ' <button type="button" class="btn quiet small" id="sm-retry">Try again</button></p>';
      u.el('sm-retry').addEventListener('click', () => { list.innerHTML = ''; read(); });
      if (then) then();
    });
  }
  function mode(sg: Suggestion | null): void {
    const j = sg ? journeyDraftOf(sg) : null;
    editing = j ? sg : null;
    u.clearErrors(form);
    const means = j && MEANS_OPTIONS.some((m) => m[0] === j.means) ? j.means : '';
    fromAt.set(j ? j.from : '', j && sg ? placeHintOf(sg, j.from) : null); toAt.set(j ? j.to : '', j && sg ? placeHintOf(sg, j.to) : null);
    whenWas = j ? j.depart : ''; when.set(whenWas); set('sm-ship', j ? j.vessel : ''); how.value = means; byShip();
    who.set(j ? j.people.filter((x) => x.id !== cx.story.personId).map((x) => personOf(x.id)) : []);
    const again = !!editing && editing.status !== 'pending';
    u.el('sm-title').textContent = again ? 'Change this move and send it again' : editing ? 'Change this move' : 'I moved';
    go.textContent = again ? 'Save and send again' : editing ? 'Save the change' : 'Send this move'; cancel.hidden = !editing;
    draw();
  }
  list.addEventListener('click', (ev) => {
    const ed = u.hit(ev, '[data-edit]'), del = u.hit(ev, '[data-del]');
    const sg = (sent || []).find((x) => x.id === ((ed && ed.dataset.edit) || (del && del.dataset.del))), j = sg ? journeyDraftOf(sg) : null;
    if (!sg || !j) return;
    if (ed) { mode(sg); focusOn(fromAt.focusId()); return; }
    u.ask({ title: 'Delete this move?', body: '<p>“' + esc(endsOf(j)) + '” is withdrawn: the administrators will no longer be asked to add it to the family’s journeys. This cannot be undone, but you can send it again.</p>', ok: 'Delete the move', cancel: 'Keep it', danger: true }).then((yes) => {
      if (!yes) return;
      proposeApi.withdraw(sg.id).then(() => { if (editing && editing.id === sg.id) mode(null); read(() => { focusOn('sm-h'); }); }, (e: StoreError) => {
        if (toSetup(e)) return;
        /* an administrator decided it in the meantime: the list says what became of it */
        read(() => { u.showErrors(form, [{ id: '', msg: e.code === 'already_decided' ? 'An administrator has decided this move in the meantime, so it can no longer be deleted here.' : e.message || 'The move could not be deleted. Try again.' }]); });
      });
    });
  });
  cancel.addEventListener('click', () => { mode(null); focusOn('sm-h'); });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const errs: FormError[] = [], fromV = fromAt.check(errs, { what: 'where you moved from', maxLen: 240 }), toV = toAt.check(errs, { what: 'where you moved to', maxLen: 240 });
    const date = when.check(errs, { what: 'the date', min: FIRST_YEAR, maxLen: 160, original: whenWas }), from = fromV.text, to = toV.text;
    const vessel = how.value === 'ship' ? plainIn('sm-ship', 'The ship’s name', 120, errs) : '', mates = who.get();
    if (!from && !to) errs.unshift({ id: fromAt.focusId(), msg: 'Say where you moved from, or where you moved to: the town or city.' });
    if (u.showErrors(form, errs)) return;
    const journey = journeyRecord({ title: journeyTitle([name].concat(mates.map((x) => x.name)), from, to, ['moves', 'move']), kind: 'relocation', from: placeSend(fromV), to: placeSend(toV), depart: date, arrive: '', means: how.value, vessel, summary: '', stops: [], people: [cx.story.personId].concat(mates.map((x) => x.id)) });
    const summary = ('I moved' + (from ? ' from ' + from : '') + (to ? ' to ' + to : '') + (date ? ', ' + date : '')).slice(0, 300);
    const was = editing;
    u.busy(go, true, approveFirst() ? 'Sending…' : 'Saving…');
    /* a journey needs a source like every suggestion: here it is the traveller's own word, and says so */
    proposeApi.journey({ personId: cx.story.personId, summary, sources: [{ title: 'My own account', citation: 'Told by ' + name + ', who made this journey.' }] }, journey).then(() => {
      /* a change: the new version is with the administrators, so the one it replaces is taken back (one that was
         turned down is already closed). An administrator who decided the old one in the meantime leaves both. */
      const old: Promise<string> = was && was.status === 'pending' ? proposeApi.withdraw(was.id).then(() => '', (e: StoreError) => (e.code === 'already_decided' ? 'An administrator had already decided the earlier version, so it stands as it was; your change was sent as a new move.' : 'Your change was sent, but the earlier version could not be withdrawn (' + (e.message || 'try again') + '). Delete it from the list above.')) : Promise.resolve('');
      return old.then((left) => {
        u.busy(go, false); mode(null);
        read(() => { if (left) u.showErrors(form, [{ id: '', msg: left }]); else u.okMsg(form, !approveFirst() ? 'Added. It shows on your page and on the map.' : was ? (was.status === 'pending' ? 'Changed. An administrator will add it to the family’s journeys.' : 'Sent again. It is waiting for an administrator.') : 'Sent. An administrator will add it to the family’s journeys.'); focusOn(fromAt.focusId()); });
      });
    }, (e: StoreError) => {
      u.busy(go, false);
      if (toSetup(e)) return;
      /* a companion whose branch is not open for research is named at the people field; the member's own journey needs nobody's consent */
      u.showErrors(form, [journeyRefusal(e, { from: fromAt.focusId(), to: toAt.focusId(), depart: when.focusId(), vessel: 'sm-ship', people: 'sm-person' })]);
    });
  });
  read();
  return { name: 'Moves and journeys', dirty: () => !!(editing || fromAt.dirty() || toAt.dirty() || when.text() || val('sm-ship') || who.get().length), focus: () => { focusOn(fromAt.focusId()); } };
}

/* ---------- life events: kind, when, where, a sentence ---------- */

function eventsBlock(box: HTMLElement, cx: Ctx): Block {
  let editing: string | null = null, again = false;
  box.innerHTML = heading('se-h', 'Life events') + '<div id="se-list"></div>' +
    '<form class="form story-form" id="se-form" novalidate><h3 class="story-form-h" id="se-title">Add an event of your life</h3>' + u.formTop() +
    field({ id: 'se-kind', label: 'What kind of event', options: KINDS, value: 'work' }) +
    dateField('se-when', 'When it happened', false, '', { sure: true }) +
    '<div class="story-row">' + field({ id: 'se-to', label: 'Until (year)', optional: true, attrs: YEAR_ATTRS, cls: 'se-to' }) + '</div>' +
    placeField('se-place', 'Where it happened') +
    field({ id: 'se-text', label: 'What happened, in a sentence', textarea: true, rows: 2, hint: 'A sentence or the place is needed; both are better.', attrs: ' maxlength="600"' }) +
    '<div class="actions"><button class="btn" type="submit" id="se-go">Add this event</button><button class="btn quiet" type="button" id="se-cancel" hidden>Cancel</button></div></form>';
  const list = u.el('se-list'), form = u.el('se-form', HTMLFormElement), go = u.el('se-go'), cancel = u.el('se-cancel'), kind = u.el('se-kind', HTMLSelectElement);
  const until = form.querySelector<HTMLElement>('.se-to'), when = dateControl('se-when'), where = placeWire('se-place');
  dateWire('se-when');
  let whenWas = '';
  const events = (): StoryEvent[] => cx.story.events.filter((e) => e.kind !== 'residence');
  /* a member's own birth is their birthday: exact, with no "How sure" */
  function lasts(): void { if (until) until.hidden = !LASTS[kind.value]; dateSureLock('se-when', kind.value === 'birth'); }

  function draw(): void {
    if (!box.isConnected) return;
    const rows = events();
    list.innerHTML = !rows.length ? '<p class="note">No events yet.</p>' :
      '<table class="tbl story-tbl"><caption class="sr">The events of your life you have added</caption><thead><tr><th scope="col">Event</th><th scope="col">When</th><th scope="col">Where</th><th scope="col">Review</th><th scope="col"><span class="sr">Change or delete</span></th></tr></thead><tbody>' +
      rows.map((e) => {
        const word = KIND_WORD[e.kind] || e.kind;
        return '<tr' + rowClass(e.id === editing, declinedNote(e, cx.story)) + '><td data-th="Event"><div><b>' + esc(word) + '</b>' + (e.text ? '<br>' + esc(e.text) : '') + '</div></td><td data-th="When">' + esc(whenOf(e) || '—') + '</td><td data-th="Where">' + esc(e.place || '—') + '</td><td data-th="Review"><div>' + reviewChip(e, cx.story) + '</div></td>' +
          '<td class="acts"><button type="button" class="btn quiet small" data-edit="' + esc(e.id) + '">' + (e.status === 'declined' ? AGAIN : 'Change') + '<span class="sr"> the ' + esc(word.toLowerCase()) + ' entry</span></button><button type="button" class="btn quiet small" data-del="' + esc(e.id) + '">Delete<span class="sr"> the ' + esc(word.toLowerCase()) + ' entry</span></button></td></tr>' + noteRow(declinedNote(e, cx.story), 5, e.id === editing);
      }).join('') + '</tbody></table>';
  }
  function mode(e: StoryEvent | null): void {
    editing = e ? e.id : null; again = !!e && e.status === 'declined';
    u.clearErrors(form);
    if (e) kind.value = KINDS.some((k) => k[0] === e.kind) ? e.kind : 'other';
    whenWas = e ? e.date || (e.year ? String(e.year) : '') : ''; when.set(whenWas); set('se-to', e && e.endYear ? String(e.endYear) : '');
    where.set(e ? e.place : ''); set('se-text', e ? e.text : '');
    u.el('se-title').textContent = again ? 'Change this event and send it again' : e ? 'Change this event' : 'Add an event of your life';
    go.textContent = again ? 'Save and send again' : e ? 'Save the change' : 'Add this event'; cancel.hidden = !e;
    lasts(); draw();
  }
  kind.addEventListener('change', lasts);
  list.addEventListener('click', (ev) => {
    const ed = u.hit(ev, '[data-edit]'), del = u.hit(ev, '[data-del]');
    const e = events().find((x) => x.id === ((ed && ed.dataset.edit) || (del && del.dataset.del)));
    if (!e) return;
    if (ed) { mode(e); kind.focus(); return; }
    u.ask({ title: 'Delete this entry?', body: '<p>“' + esc([KIND_WORD[e.kind] || e.kind, whenOf(e), e.text || e.place].filter(Boolean).join(', ')) + '”</p>' + deleting(e), ok: 'Delete the entry', cancel: 'Keep it', danger: true }).then((yes) => {
      if (!yes) return;
      storyApi.removeEvent(e.id).then((r) => { if (editing === e.id) mode(null); changed(cx, () => { if (r.waiting) u.okMsg(form, ASKED); focusOn('se-h'); }); }, (err: StoreError) => { failed(form, err, {}); });
    });
  });
  cancel.addEventListener('click', () => { mode(null); focusOn('se-h'); });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const errs: FormError[] = [], k = KINDS.find((x) => x[0] === kind.value), date = when.check(errs, { ...LIFE_DATE, what: 'the date', original: whenWas }), place = where.check(errs, { maxLen: 120 }).text, text = plain('se-text', 'The sentence', 600, errs);
    const to = LASTS[kind.value] ? yearInField('se-to', 'The last year', errs) : null, first = yearIn(date);
    if (!text && !place) errs.push({ id: 'se-text', msg: 'Say what happened in a sentence, or give the place.' });
    if (typeof to === 'number' && first !== null && to < first) errs.push({ id: 'se-to', msg: 'The last year cannot be before the first.' });
    if (u.showErrors(form, errs) || to === undefined || !k) return;
    /* a change says every field, so that one emptied here is emptied there; a new entry leaves out what is empty */
    const was = editing, resent = again, body: StoryEventInput = was ? { kind: k[0], date: date || null, toYear: to, place: place || null, text: text || null } : { kind: k[0] };
    if (!was) { if (date) body.date = date; if (to !== null) body.toYear = to; if (place) body.place = place; if (text) body.text = text; }
    u.busy(go, true, 'Saving…');
    (was ? storyApi.updateEvent(was, body).then((r) => ({ waits: r.waiting, shown: r.event.review === 'approved' })) : storyApi.addEvent(body).then(() => ({ waits: false, shown: false }))).then(({ waits, shown }) => {
      u.busy(go, false); mode(null);
      changed(cx, () => { if (resent) sentAgain(form, shown && !A.gated()); else u.okMsg(form, waits ? ASKED : was ? 'Changed.' : 'Added. Add another, or go on.'); kind.focus(); });
    }, (e: StoreError) => { u.busy(go, false); failed(form, e, { place: where.focusId() }); });
  });
  lasts(); cx.draws.push(draw); draw();
  return { name: 'Life events', dirty: () => !!(editing || when.text() || val('se-to') || where.dirty() || val('se-text')), focus: () => { kind.focus(); } };
}

/* ---------- pictures: the fields beside the file (when, where, who, a caption) ---------- */

interface Meta {
  /** For a new picture what is empty is left out; for a change every field is said. */
  read(isNew: boolean): { body: StoryPicturePatch; errs: FormError[] };
  dirty(): boolean;
  reset(): void;
  /** where it was taken: the control, for what the photo says (photo-hints.ts) and for the API's refusals */
  place: PlaceControl;
}
/* A picture's date: from the first photograph to now ("about 1998" is "About" and 1998). */
const PICTURE_DATE = { what: 'the date it was taken', min: 1826, maxLen: 80 };
/* `more`: who is in it and a caption as well (a profile picture has only when and where) */
function metaHtml(p: string, pic: StoryPicture | null, more: boolean): string {
  /* the date as the setup's date of birth asks it (datefield.ts), with a year that may be a guess; under each, what the photo said (photo-hints.ts) */
  return dateField(p + '-when', 'When it was taken', false, pic ? pic.takenDate : '', { sure: true, hint: 'The year is enough; choose “About” if it is a guess. Add the month and the day if you know them.' }) +
    '<div class="photo-note" id="' + p + '-when-note" aria-live="polite"></div>' +
    placeField(p + '-place', 'Where it was taken', { value: pic ? pic.place : '' }) +
    '<div class="photo-note" id="' + p + '-place-note" aria-live="polite"></div>' +
    (more && !A.gated() ? '<div class="field"><div id="' + p + '-who"></div><ul class="story-people" id="' + p + '-people" aria-label="The other people in this picture"></ul></div>' : '') +
    (more ? field({ id: p + '-cap', label: 'Caption', optional: true, textarea: true, rows: 2, hint: 'What the picture shows, in a sentence or two.', value: pic ? pic.caption : '', attrs: ' maxlength="400"' }) : '');
}
function metaWire(p: string, cx: Ctx, pic: StoryPicture | null, more: boolean): Meta {
  /* the member is always in their own picture: the API adds them, so they are not listed */
  let chosen: PersonLine[] = pic ? pic.people.filter((id) => id !== cx.story.personId).map(personOf) : [], touched = false;
  const people = more && !A.gated() ? u.el(p + '-people') : null, was = pic ? pic.takenDate : '', where = placeWire(p + '-place');
  dateWire(p + '-when');
  function drawPeople(): void {
    if (!people) return;
    people.innerHTML = chosen.map((x) => '<li><span class="chip ' + u.sideClass(x) + '">' + u.avatar(x) + '<span class="chip-t"><span class="chip-n">' + esc(x.name) + '</span><span class="chip-y">' + esc(u.when(x) || u.relOf(x)) + '</span></span></span><button type="button" class="btn quiet small" data-rm="' + esc(x.id) + '">Remove<span class="sr"> ' + esc(x.name) + '</span></button></li>').join('');
    people.hidden = !chosen.length;
  }
  if (more && people) {
    const pk = u.picker(u.el(p + '-who'), {
      id: p + '-person', label: 'Who else is in it', optional: true, hint: 'You are counted already. Find each other person by name; you can add several.', placeholder: 'Type a name',
      onChange: (x) => {
        if (!x) return;
        met[x.id] = x; touched = true;
        if (x.id !== cx.story.personId && !chosen.some((c) => c.id === x.id)) chosen.push(x);
        pk.set(null); drawPeople(); pk.input.focus();
      },
    });
    people.addEventListener('click', (ev) => { const b = u.hit(ev, '[data-rm]'); if (!b) return; chosen = chosen.filter((c) => c.id !== b.dataset.rm); touched = true; drawPeople(); pk.input.focus(); });
    drawPeople();
  }
  return {
    read: (isNew) => {
      const errs: FormError[] = [], when = dateValueCheck(p + '-when', errs, { ...PICTURE_DATE, original: was }), place = where.check(errs, { maxLen: 120 }).text, cap = more ? plain(p + '-cap', 'The caption', 400, errs) : '';
      const body: StoryPicturePatch = {};
      if (isNew) { if (when) body.takenDate = when; if (place) body.place = place; if (cap) body.caption = cap; if (chosen.length) body.people = chosen.map((c) => c.id); }
      else { body.takenDate = when || null; body.place = place || null; if (more) { body.caption = cap || null; if (people) body.people = chosen.map((c) => c.id); } }
      return { body, errs };
    },
    dirty: () => !!(touched || dateValueText(p + '-when') !== was || where.dirty() || (more && val(p + '-cap') !== (pic ? pic.caption : ''))),
    reset: () => { dateValueSet(p + '-when', ''); where.set(''); if (more) set(p + '-cap', ''); chosen = []; touched = false; drawPeople(); },
    place: where,
  };
}

/* ---------- pictures: choosing a file, checking it, sending it ---------- */

interface PictureFormOptions {
  /** The prefix of the form's ids. */
  p: string;
  /** A profile picture: the square is chosen over the picture, and only when and where are asked. */
  profile: boolean;
  /** The form's own heading; '' where the heading above it says it already. */
  title: string;
  /** HTML, under the title. */
  intro?: string;
  submit: string;
  /** Further buttons beside the submit button, as HTML. */
  extra?: string;
  /** Said at the file field when the form is sent without a picture. */
  missing?: string;
  cancel?: () => void;
  /** After the picture is saved and the page has been redrawn. */
  saved(pic: StoryPicture): void;
}

function pictureForm(box: HTMLElement, cx: Ctx, o: PictureFormOptions): Block {
  const p = o.p;
  box.innerHTML = '<form class="form story-form" id="' + p + '-form" novalidate>' + (o.title ? '<h3 class="story-form-h">' + esc(o.title) + '</h3>' : '') + (o.intro ? '<p class="note">' + o.intro + '</p>' : '') + u.formTop() +
    '<div class="field"><label for="' + p + '-file">' + (o.profile ? 'A picture of you' : 'The picture') + '</label><p class="hint" id="' + p + '-file-hint">A JPEG or PNG file, up to ' + megabytes(PICTURE_MAX_BYTES) + '. It is saved afresh before anyone sees it, without what a camera writes into a file (where and when it was taken); this page only reads that, on your device, to help fill in the form.</p>' +
    '<input type="file" id="' + p + '-file" accept="' + PICTURE_ACCEPT + '" aria-describedby="' + p + '-file-hint ' + p + '-file-err"><p class="field-err" id="' + p + '-file-err" hidden></p></div>' +
    '<div id="' + p + '-view" hidden></div>' + metaHtml(p, null, !o.profile) +
    '<div class="story-progress" id="' + p + '-prog" hidden><progress id="' + p + '-bar" max="100" value="0" aria-label="Sending the picture"></progress><span id="' + p + '-pct" role="status"></span></div>' +
    '<div class="actions"><button class="btn" type="submit" id="' + p + '-go">' + esc(o.submit) + '</button>' + (o.extra || '') + (o.cancel ? '<button class="btn quiet" type="button" id="' + p + '-cancel">Cancel</button>' : '') + '</div></form>';
  const form = u.el(p + '-form', HTMLFormElement), input = u.el(p + '-file', HTMLInputElement), view = u.el(p + '-view'), go = u.el(p + '-go');
  const prog = u.el(p + '-prog'), bar = u.el(p + '-bar', HTMLProgressElement), pct = u.el(p + '-pct');
  const meta = metaWire(p, cx, null, !o.profile), hints = photoHints({ when: p + '-when', whenNote: p + '-when-note', place: meta.place, placeBox: p + '-place-box', placeNote: p + '-place-note' });
  let file: File | null = null, url = '', crop: CropControl | null = null, sent: { file: File; id: string } | null = null, sending = false;

  function drop(): void {
    if (url) URL.revokeObjectURL(url);
    file = null; url = ''; crop = null; sent = null; view.hidden = true; view.innerHTML = '';
  }
  function refuse(msg: string): void { drop(); input.value = ''; u.showErrors(form, [{ id: p + '-file', msg }]); }
  input.addEventListener('change', () => {
    const f = input.files && input.files[0] ? input.files[0] : null;
    u.clearErrors(form); drop();
    if (!f) return;
    /* the type and the size are looked at before anything is sent */
    const problem = pictureProblem(f);
    if (problem) { refuse(problem); return; }
    file = f; url = URL.createObjectURL(f); view.hidden = false;
    /* when and where, from what the camera wrote into the file: only into what is still empty, and the place only as an offer */
    hints.chosen(f, () => file === f);
    /* a file the browser cannot draw is one the server could not read either */
    if (o.profile) { const c = crop = cropControl(view, { id: p + '-crop', src: url }); c.ready.then((ok) => { if (!ok && file === f) refuse(PICTURE_REFUSAL); }); }
    else {
      view.innerHTML = '<img class="story-preview" id="' + p + '-prev" alt="The picture you chose">';
      const img = u.el(p + '-prev', HTMLImageElement);
      img.addEventListener('error', () => { if (file === f) refuse(PICTURE_REFUSAL); });
      img.src = url;
    }
  });
  if (o.cancel) { const c = o.cancel; u.el(p + '-cancel').addEventListener('click', () => { drop(); c(); }); }

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (sending) return;
    const m = meta.read(true), errs = m.errs.slice(), f = file;
    if (!f) errs.unshift({ id: p + '-file', msg: o.missing || 'Choose a picture first.' });
    if (u.showErrors(form, errs) || !f) return;
    const body = m.body;
    if (o.profile) { body.profile = true; const sq = crop ? crop.get() : null; if (sq) body.crop = sq; }
    sending = true; u.busy(go, true, 'Sending…');
    let said = -1;
    const id: Promise<string> = sent && sent.file === f ? Promise.resolve(sent.id) : (() => {
      prog.hidden = false; bar.value = 0; pct.textContent = 'Sending the picture…';
      return sendPicture(f, (part) => {
        bar.value = Math.round(part * 100);
        const tenth = Math.floor(part * 10);
        if (tenth !== said) { said = tenth; pct.textContent = 'Sending the picture… ' + tenth * 10 + '%'; }
      }).done.then((uploadId) => { sent = { file: f, id: uploadId }; return uploadId; });
    })();
    id.then((uploadId) => {
      prog.hidden = false; bar.removeAttribute('value'); pct.textContent = 'Preparing the picture…';
      return storyApi.addPicture(Object.assign({ uploadId }, body));
    }).then((pic) => {
      sending = false; u.busy(go, false); prog.hidden = true;
      drop(); input.value = ''; meta.reset(); hints.clear();
      changed(cx, () => { o.saved(pic); }, true);
    }, (e: StoreError) => {
      sending = false; u.busy(go, false); prog.hidden = true;
      /* the API has deleted an upload it could not read: the file has to be chosen again */
      if (e.code === 'not_an_image' || e.code === 'invalid_upload' || e.code === 'too_large') { drop(); input.value = ''; }
      failed(form, e, { place: meta.place.focusId(), file: p + '-file', people: p + '-person' });
    });
  });
  return { name: o.title || 'The picture', dirty: () => !!file || meta.dirty(), focus: () => { input.focus(); } };
}

/* the square of a stored picture, moved afterwards (and, with `profile`, the picture made the profile picture) */
function squareEditor(box: HTMLElement, cx: Ctx, pic: StoryPicture, o: { p: string; profile: boolean; done: (id: string) => void; cancel: () => void }): void {
  const p = o.p;
  box.innerHTML = '<form class="form story-form" id="' + p + '-form" novalidate><h3 class="story-form-h">' + (o.profile ? 'Use this as your profile picture' : 'Adjust the square') + '</h3>' +
    (o.profile ? '<p class="note">Choose the square that is shown as your portrait. The picture you use now stays among your pictures.</p>' : '') + u.formTop() + '<div id="' + p + '-box"></div>' +
    '<div class="actions"><button class="btn" type="submit" id="' + p + '-go">' + (o.profile ? 'Use this picture' : 'Save the square') + '</button><button class="btn quiet" type="button" id="' + p + '-cancel">Cancel</button></div></form>';
  const form = u.el(p + '-form', HTMLFormElement), go = u.el(p + '-go');
  const crop = cropControl(u.el(p + '-box'), { id: p + '-crop', src: pictureSrc(pic.id, { fresh: cx.fresh }), stored: pic.width && pic.height ? { width: pic.width, height: pic.height } : null, value: pic.crop });
  crop.ready.then((ok) => { if (ok && form.isConnected) crop.frame.focus(); });
  u.el(p + '-cancel').addEventListener('click', o.cancel);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const sq = crop.get();
    if (!sq) { u.showErrors(form, [{ id: '', msg: 'The picture could not be shown, so its square cannot be moved. Try again in a moment.' }]); return; }
    const body: StoryPicturePatch = { crop: sq };
    if (o.profile) body.profile = true;
    u.busy(go, true, 'Saving…');
    storyApi.updatePicture(pic.id, body).then((r) => { changed(cx, () => { o.done(r.picture.id); }, true); }, (e: StoreError) => { u.busy(go, false); failed(form, e, {}); });
  });
}

/* when, where (and who, and the caption) of a stored picture */
function detailsEditor(box: HTMLElement, cx: Ctx, pic: StoryPicture, o: { p: string; more: boolean; done: (id: string) => void; cancel: () => void }): void {
  const p = o.p;
  const again = pic.status === 'declined';
  box.innerHTML = '<form class="form story-form" id="' + p + '-form" novalidate><h3 class="story-form-h">' + (o.more ? 'Change the details of this picture' : 'Change when and where it was taken') + (again ? ', and send it again' : '') + '</h3>' + u.formTop() + metaHtml(p, pic, o.more) +
    '<div class="actions"><button class="btn" type="submit" id="' + p + '-go">' + (again ? 'Save and send again' : 'Save the change') + '</button><button class="btn quiet" type="button" id="' + p + '-cancel">Cancel</button></div></form>';
  const form = u.el(p + '-form', HTMLFormElement), go = u.el(p + '-go'), meta = metaWire(p, cx, pic, o.more);
  u.el(p + '-cancel').addEventListener('click', o.cancel);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const m = meta.read(false);
    if (u.showErrors(form, m.errs)) return;
    u.busy(go, true, 'Saving…');
    storyApi.updatePicture(pic.id, m.body).then((r) => { changed(cx, () => { o.done(r.picture.id); }, true); }, (e: StoreError) => { u.busy(go, false); failed(form, e, { place: meta.place.focusId(), people: p + '-person' }); });
  });
  focusOn(dateControl(p + '-when').focusId());
}

function takenLine(pic: StoryPicture): string {
  return [pic.takenDate ? written(pic.takenDate) : '', pic.place].filter(Boolean).join(' · ');
}
function askDelete(pic: StoryPicture, what: string): Promise<boolean> {
  /* on the site: an administrator takes it off */
  if (pic.review === 'approved') return u.ask({ title: 'Ask to take ' + what + ' off the site?', body: '<p>The family sees this picture, so an administrator agrees to it first. It stays where it is until then.</p>', ok: 'Ask an administrator', cancel: 'Keep it' });
  return u.ask({ title: 'Delete ' + what + ' for good?', body: '<p>The picture and the portrait cut from it are deleted from the site, for you and for everyone else. This cannot be undone.</p>', ok: 'Delete the picture', cancel: 'Keep it', danger: true });
}

/* ---------- the profile picture ---------- */

function profileBlock(box: HTMLElement, cx: Ctx, setup: SetupHooks | null): Block {
  let sig = '', form: Block | null = null;
  const INTRO = 'It is shown beside your name and on your page in the tree. After choosing it you can move the square that is cut out as your portrait.';
  /* in the setup the shell's step heading stands above the block */
  const H = setup ? 'ss-h' : 'sp-h', head = setup ? '' : heading('sp-h', 'Your profile picture');
  const current = (): StoryPicture | undefined => cx.story.pictures.find((x) => x.profile);
  const setupButtons = setup ? '<button class="btn quiet" type="button" id="sp-skip">Skip for now</button>' : '';
  function wireSkip(): void { const s = u.$('sp-skip'); if (s && setup) s.addEventListener('click', () => { setup.finish('skip', s, u.el(u.$('sp-form') ? 'sp-form' : 'sp-next-form')); }); }

  function newForm(into: HTMLElement, replacing: boolean): void {
    form = pictureForm(into, cx, {
      p: 'sp', profile: true, title: replacing ? 'Choose another profile picture' : setup ? '' : 'Choose your profile picture',
      intro: esc(replacing ? 'The picture you use now stays among your pictures.' : INTRO),
      submit: setup && !replacing ? 'Save and continue' : 'Save this picture', extra: replacing ? '' : setupButtons,
      missing: setup && !replacing ? 'Choose a picture, or use “Skip for now”.' : undefined,
      cancel: replacing ? () => { into.innerHTML = ''; form = null; focusOn('sp-replace'); } : undefined,
      /* by now the block shows the saved picture, with the setup's own button under it */
      saved: () => { if (setup && !replacing) setup.finish('done', u.el('sp-next'), u.el('sp-next-form')); else focusOn(H); },
    });
    if (!replacing) wireSkip();
  }
  function draw(): void {
    if (!box.isConnected) return;
    const pic = current(), c = cx.story.contribution;
    /* redrawn only when the picture itself changed: a half-filled form or a square being moved is left alone */
    const now = pic ? [pic.id, pic.status, pic.waiting, pic.takenDate, pic.place, cx.fresh, c ? c.status + c.note : ''].join('|') : 'none';
    if (now === sig) return;
    sig = now; form = null;
    if (!pic) { box.innerHTML = head + '<div id="sp-new"></div>'; newForm(u.el('sp-new'), false); return; }
    const line = takenLine(pic);
    box.innerHTML = head +
      '<div class="story-portrait"><span class="story-face"><img src="' + esc(pictureSrc(pic.id, { avatar: true, fresh: cx.fresh })) + '" alt="Your profile picture" width="112" height="112"></span>' +
      '<div class="story-meta"><p>' + reviewChip(pic, cx.story) + declinedNote(pic, cx.story) + '</p><p class="note">' + (line ? 'Taken ' + esc(line) : 'No date or place given.') + '</p>' +
      '<div class="actions"><button type="button" class="btn quiet small" id="sp-adjust">Adjust the square</button><button type="button" class="btn quiet small" id="sp-details">' + (pic.status === 'declined' ? AGAIN : 'Change when and where') + '</button><button type="button" class="btn quiet small" id="sp-replace">Choose another picture</button><button type="button" class="btn quiet small" id="sp-del">Delete</button></div></div></div>' +
      '<div id="sp-edit"></div>' +
      (setup ? '<form class="form story-form" id="sp-next-form" novalidate>' + u.formTop() + '<div class="actions"><button class="btn" type="submit" id="sp-next">Save and continue</button></div></form>' : '');
    const edit = u.el('sp-edit');
    const close = (back: string) => () => { edit.innerHTML = ''; form = null; focusOn(back); };
    u.el('sp-adjust').addEventListener('click', () => { form = null; squareEditor(edit, cx, pic, { p: 'sq', profile: false, done: () => { focusOn('sp-adjust'); }, cancel: close('sp-adjust') }); });
    u.el('sp-details').addEventListener('click', () => { form = null; detailsEditor(edit, cx, pic, { p: 'sm', more: false, done: () => { focusOn('sp-details'); }, cancel: close('sp-details') }); });
    u.el('sp-replace').addEventListener('click', () => { newForm(edit, true); focusOn('sp-file'); });
    u.el('sp-del').addEventListener('click', () => {
      askDelete(pic, 'your profile picture').then((yes) => {
        if (!yes) return;
        storyApi.removePicture(pic.id).then(() => { changed(cx, () => { focusOn(H); }, true); }, (e: StoreError) => { if (!toSetup(e)) sayAt(edit, e.message || 'The picture could not be deleted. Try again.'); });
      });
    });
    if (setup) { const nf = u.el('sp-next-form', HTMLFormElement); nf.addEventListener('submit', (ev) => { ev.preventDefault(); setup.finish('done', u.el('sp-next'), nf); }); }
  }
  cx.draws.push(draw); draw();
  return { name: 'Your profile picture', dirty: () => !!(form && form.dirty()), focus: () => { if (form) form.focus(); else focusOn(H); } };
}

/* ---------- the other pictures ---------- */

function picturesBlock(box: HTMLElement, cx: Ctx): Block {
  box.innerHTML = heading('sx-h', 'More pictures') + '<p class="note">Photographs of you' + (A.gated() ? ': say when and where each was taken.' : ' and your family: say when and where each was taken and who is in it.') + '</p><div id="sx-list"></div><div id="sx-edit"></div><div id="sx-new"></div>';
  const list = u.el('sx-list'), edit = u.el('sx-edit'), fresh = u.el('sx-new');
  const others = (): StoryPicture[] => cx.story.pictures.filter((x) => !x.profile);
  const form = pictureForm(fresh, cx, { p: 'sx', profile: false, title: 'Add a picture', submit: 'Add this picture', saved: () => { u.okMsg(u.el('sx-form'), 'Added. Add another, or go on.'); focusOn('sx-file'); } });
  let editing = false, drawn = '';

  function draw(): void {
    if (!box.isConnected) return;
    const rows = others();
    const html = !rows.length ? '<p class="note">No other pictures yet.</p>' : '<ul class="story-pics">' + rows.map((x) => {
      const who = x.people.filter((id) => id !== cx.story.personId).map((id) => personOf(id).name), line = takenLine(x), name = x.caption || (line ? 'the picture taken ' + line : 'this picture');
      return '<li class="story-pic"><a href="' + esc(pictureSrc(x.id, { fresh: cx.fresh })) + '" target="_blank" rel="noopener" title="Open the whole picture in a new tab"><img src="' + esc(pictureSrc(x.id, { avatar: true, fresh: cx.fresh })) + '" alt="' + esc(x.caption || 'A picture you added') + '" width="96" height="96" loading="lazy"></a>' +
        '<div class="story-meta"><p>' + (x.caption ? '<b>' + esc(x.caption) + '</b>' : '<span class="note">No caption</span>') + '</p>' + (line ? '<p class="note">Taken ' + esc(line) + '</p>' : '') + (who.length ? '<p class="note">With ' + esc(who.join(', ')) + '</p>' : '') + '<p>' + reviewChip(x, cx.story) + declinedNote(x, cx.story) + '</p>' +
        '<div class="actions"><button type="button" class="btn quiet small" data-edit="' + esc(x.id) + '">' + (x.status === 'declined' ? AGAIN : 'Change the details') + '<span class="sr"> of ' + esc(name) + '</span></button><button type="button" class="btn quiet small" data-face="' + esc(x.id) + '">Use as my profile picture<span class="sr">: ' + esc(name) + '</span></button><button type="button" class="btn quiet small" data-del="' + esc(x.id) + '">Delete<span class="sr"> ' + esc(name) + '</span></button></div></div></li>';
    }).join('') + '</ul>';
    /* left alone when nothing in it changed, so the pictures are not fetched again for an entry added elsewhere */
    if (html !== drawn) { drawn = html; list.innerHTML = html; }
  }
  function close(): void { edit.innerHTML = ''; editing = false; fresh.hidden = false; }
  function back(attr: string, id: string): void { const b = list.querySelector<HTMLElement>('[data-' + attr + '="' + id + '"]'); if (b) b.focus(); else focusOn('sx-h'); }
  list.addEventListener('click', (ev) => {
    const ed = u.hit(ev, '[data-edit]'), face = u.hit(ev, '[data-face]'), del = u.hit(ev, '[data-del]');
    const pic = others().find((x) => x.id === ((ed && ed.dataset.edit) || (face && face.dataset.face) || (del && del.dataset.del)));
    if (!pic) return;
    if (ed || face) {
      /* one form at a time: the form for a new picture steps aside while a stored one is changed */
      editing = true; fresh.hidden = true;
      if (ed) detailsEditor(edit, cx, pic, { p: 'sd', more: true, done: (id) => { close(); back('edit', id); }, cancel: () => { close(); back('edit', pic.id); } });
      else squareEditor(edit, cx, pic, { p: 'sf', profile: true, done: () => { close(); focusOn('sp-h'); }, cancel: () => { close(); back('face', pic.id); } });
      edit.scrollIntoView({ block: 'nearest' });
      return;
    }
    askDelete(pic, pic.caption ? '“' + pic.caption + '”' : 'this picture').then((yes) => {
      if (!yes) return;
      storyApi.removePicture(pic.id).then(() => { close(); changed(cx, () => { focusOn('sx-h'); }, true); }, (e: StoreError) => { if (!toSetup(e)) sayAt(list, e.message || 'The picture could not be deleted. Try again.'); });
    });
  });
  cx.draws.push(draw); draw();
  return { name: 'More pictures', dirty: () => editing || form.dirty(), focus: () => { if (editing) edit.scrollIntoView({ block: 'nearest' }); else form.focus(); } };
}

/* ---------- #my-story ----------
   One tab per part, each with its own address (#my-story is the first; #my-story-moves, -events, -pictures the
   others), as the account page (tabs.ts). Changing tab shows one panel and hides the others: nothing is drawn
   again, so a place half typed under Homes is still there after a look at the pictures. What the family sees and
   where the contribution stands is above the tabs, for all of them. */
type StTab = 'homes' | 'moves' | 'events' | 'pictures';
const ST: TabsDef = {
  key: 'st', label: 'Parts of your story',
  tabs: [{ id: 'homes', label: 'Homes', panel: 'st-p-homes', focus: 'sh-h' }, { id: 'moves', label: 'Moves', panel: 'st-p-moves', focus: 'sm-h' }, { id: 'events', label: 'Life events', panel: 'st-p-events', focus: 'se-h' }, { id: 'pictures', label: 'Pictures', panel: 'st-p-pictures', focus: 'sp-h' }],
  hash: (t) => (t === 'homes' ? '#my-story' : '#my-story-' + t),
};
/* the tab the page opens at, until the story has been read */
let stWant: StTab | null = null;

/* the frame of the page (heading, tabs), drawn at once and kept while the story is read */
function drawFrame(): Tabs {
  const flash = st.flash;
  st.flash = null;
  u.show('<div class="wrap narrow story-page pg-wide pg-tabbed"><div class="page-h"><h1>My story</h1><p>Where you have lived, where you have moved, what has happened in your life, and your pictures, in your own words. All of it is about you' +
    '<span id="st-me"></span>; to add something about anyone else, open their page from <a href="#people">People</a>.</p>' +
    /* "Edit my profile" changes the member's own page directly (profile-edit.ts); this page stays as it is for now */
    (st.user && st.user.personId ? '<p class="pe-pointer">You can now change your own page in the tree directly, section by section: <a href="#edit-' + esc(st.user.personId) + '">Edit my profile</a>.</p>' : '') + '</div>' +
    (flash ? '<p class="flash" role="status">' + esc(flash) + '</p>' : '') +
    '<div id="st-top" class="story-top"></div>' + tabsHtml(ST) + '<div class="pg-panels" id="st-panels"></div><p class="note"><a href="#account">Back to your account</a></p></div>');
  return tabsWire(ST, stWant || tabsLast(ST) || 'homes', !stWant);
}

function drawPage(story: Story, tabs: Tabs): void {
  const cx: Ctx = { story, fresh: 0, draws: [] }, me = st.P[story.personId];
  if (me) u.el('st-me').innerHTML = ' (<a href="#p-' + esc(me.id) + '">' + esc(me.name) + '</a> in the tree)';
  u.el('st-panels').innerHTML =
    '<div class="st-panel"' + panelAttrs(ST, 'st-p-homes') + '><section class="panel" id="st-homes" aria-labelledby="sh-h"></section></div>' +
    '<div class="st-panel"' + panelAttrs(ST, 'st-p-moves') + '><section class="panel" id="st-moves" aria-labelledby="sm-h"></section></div>' +
    '<div class="st-panel"' + panelAttrs(ST, 'st-p-events') + '><section class="panel" id="st-events" aria-labelledby="se-h"></section></div>' +
    '<div class="st-panel"' + panelAttrs(ST, 'st-p-pictures') + '><section class="panel" id="st-profile" aria-labelledby="sp-h"></section><section class="panel" id="st-pics" aria-labelledby="sx-h"></section></div>';
  tabs.show(tabs.current(), 'none');
  /* how many there are of each, beside the tab (none while there are none) */
  const counts = (): void => {
    const ev = cx.story.events, n = (x: number): number | null => (x ? x : null);
    tabs.count('homes', n(ev.filter((e) => e.kind === 'residence').length), 'places');
    tabs.count('events', n(ev.filter((e) => e.kind !== 'residence').length), 'events');
    tabs.count('pictures', n(cx.story.pictures.length), 'pictures');
  };
  cx.moves = (k) => { tabs.count('moves', k ? k : null, 'moves'); };
  cx.draws.push(counts); counts();
  topBlock(u.el('st-top'), cx);
  profileBlock(u.el('st-profile'), cx, null);
  homesBlock(u.el('st-homes'), cx);
  movesBlock(u.el('st-moves'), cx);
  eventsBlock(u.el('st-events'), cx);
  picturesBlock(u.el('st-pics'), cx);
}

v.myStory = (n, tab) => {
  const want = tabOf(ST, tab) as StTab | null, showing = tabsLive(ST);
  if (showing) { showing.show(want || 'homes', 'none'); return true; }
  stWant = want;
  u.title('My story');
  const tabs = drawFrame();
  u.whileLoading(u.el('st-panels'), 'Opening your story…', storyApi.get().then((s) => ready(s).then(() => s)), { shape: 'cards', count: 3 }).then((story) => { if (A.current(n)) drawPage(story, tabs); }, (e: StoreError) => {
    if (!A.current(n) || toSetup(e)) return;
    u.problem('Your story could not be opened', e, () => { A.route(); });
  });
  return false;
};

/* ---------- the later steps of the first-sign-in setup ---------- */

function stepDetails(box: HTMLElement, hooks: SetupHooks): void {
  const me = st.user;
  box.innerHTML = '<section class="panel" aria-labelledby="ss-h"><h2 class="setup-q" id="ss-h" tabindex="-1">Your name</h2><form class="form" id="sn-form" novalidate><p>Your name as you go by it now. Correct it if it is not right. ' + (A.gated() ? 'It goes to your page in the tree once an administrator has added you.' : 'Your page in the tree says the same as soon as you save it, and keeps the surname you were born with.') + '</p>' + u.formTop() +
    '<div class="two">' + field({ id: 'sn-given', label: 'Given name', value: me ? me.givenName : '', required: true, autocomplete: 'given-name', attrs: ' maxlength="80"' }) + field({ id: 'sn-family', label: 'Family name', value: me ? me.familyName : '', required: true, autocomplete: 'family-name', attrs: ' maxlength="80"' }) + '</div>' +
    field({ id: 'sn-birth', label: 'Birth surname', optional: true, hint: 'The surname you were born with, if it is another one.', value: me ? me.birthSurname : '', attrs: ' maxlength="80" autocomplete="off"' }) +
    '<div class="actions"><button class="btn" type="submit" id="sn-go">Save and continue</button><button class="btn quiet" type="button" id="sn-skip">Skip for now</button></div></form></section>';
  const form = u.el('sn-form', HTMLFormElement), go = u.el('sn-go');
  u.el('sn-skip').addEventListener('click', () => { hooks.finish('skip', u.el('sn-skip'), form); });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const errs: FormError[] = [], givenName = plain('sn-given', 'The given name', 80, errs), familyName = plain('sn-family', 'The family name', 80, errs), birthSurname = plain('sn-birth', 'The birth surname', 80, errs);
    if (!givenName) errs.push({ id: 'sn-given', msg: 'Enter your given name.' });
    if (!familyName) errs.push({ id: 'sn-family', msg: 'Enter your family name.' });
    if (u.showErrors(form, errs)) return;
    u.busy(go, true, 'Saving…');
    store.updateMe({ givenName, familyName, birthSurname }).then((user) => {
      if (user) st.user = user;
      /* (their page has it by now: what is in memory is read again) */
      if (!A.gated()) { store.invalidate(); A.reloadIndex(); }
      A.drawHeader(); u.busy(go, false);
      hooks.finish('done', go, form);
    }, (e: StoreError) => { u.busy(go, false); if (!toSetup(e)) u.showErrors(form, [{ id: '', msg: e.message || 'Your name could not be saved. Try again.' }]); });
  });
}

function stepLife(box: HTMLElement, cx: Ctx, hooks: SetupHooks): void {
  /* (a move goes to the family's journeys: it can be sent once the record is open) */
  const moves = !A.gated();
  box.innerHTML = 
    '<section class="panel" id="st-homes" aria-labelledby="sh-h"></section>' + (moves ? '<section class="panel" id="st-moves" aria-labelledby="sm-h"></section>' : '') + '<section class="panel" id="st-events" aria-labelledby="se-h"></section><section class="panel" id="st-pics" aria-labelledby="sx-h"></section>' +
    '<form class="form" id="sl-form" novalidate>' + u.formTop() + '<div class="actions"><button class="btn" type="submit" id="sl-go">Finish</button><button class="btn quiet" type="button" id="sl-skip">Skip for now</button></div></form>';
  const blocks = [homesBlock(u.el('st-homes'), cx), ...(moves ? [movesBlock(u.el('st-moves'), cx)] : []), eventsBlock(u.el('st-events'), cx), picturesBlock(u.el('st-pics'), cx)];
  const form = u.el('sl-form', HTMLFormElement);
  let warned = '';
  u.el('sl-skip').addEventListener('click', () => { hooks.finish('skip', u.el('sl-skip'), form); });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    /* something typed but not added would be lost: said once, with the way to keep it; pressing Finish again goes on */
    const open = blocks.filter((b) => b.dirty()), names = open.map((b) => b.name).join(', ');
    if (open.length && warned !== names) {
      warned = names;
      u.showErrors(form, [{ id: '', msg: 'Under “' + open[0].name + '” there is something you have typed but not added yet. Use the button under it to add it, or press Finish again to go on without it.' }]);
      return;
    }
    hooks.finish('done', u.el('sl-go'), form);
  });
}

v.setupSteps = (n, status, refresh) => {
  const step = status.state;
  if (step !== 'details' && step !== 'picture' && step !== 'life') return;
  let found = u.$('setup-step');
  /* without the setup's shell (this module tested alone) the step gets a page of its own */
  if (!found) { u.show('<div class="wrap narrow"><div class="page-h"><h1>Setting up</h1></div><div id="setup-step"></div></div>'); found = u.el('setup-step'); }
  const box = found, id: SetupLaterStep = step;
  box.dataset.step = step;
  box.classList.add('story-step');
  const hooks: SetupHooks = {
    finish: (action, btn, form) => {
      u.busy(btn, true, 'Saving…');
      setupApi.step(id, action).then(() => { u.busy(btn, false); refresh(); }, (e: StoreError) => {
        u.busy(btn, false);
        /* identity is not settled after all: the shell asks the question again */
        if (e.code === 'identity_required' || e.code === 'unlinked') { refresh(); return; }
        if (form.querySelector('.form-err')) u.showErrors(form, [{ id: '', msg: e.message || 'That could not be saved. Try again.' }]);
        else sayAt(form, e.message || 'That could not be saved. Try again.');
      });
    },
  };
  if (step === 'details') { stepDetails(box, hooks); return; }
  /* the shell says who sees what a member adds; alone, the step says it itself. The heading is there at once
     (the shell gives it the focus); what is under it comes with the story. */
  const vis = u.$('setup-vis') ? '' : '<p class="flash" id="st-vis">' + esc(visibility(status.selfContributions)) + '</p>';
  box.innerHTML = vis + (step === 'picture' ?
    '<section class="panel" aria-labelledby="ss-h"><h2 class="setup-q" id="ss-h" tabindex="-1">Your profile picture</h2><div id="ss-body"></div></section>' :
    '<h2 class="setup-q story-life-h" id="ss-h" tabindex="-1">Your life so far</h2><p class="story-life-p">Where you have lived, what has happened, and photographs. Add as much or as little as you like: each part can be added to several times, and all of it can be changed later' + (A.gated() ? '' : ' from your account page') + '.</p><div id="ss-body"></div>');
  const body = u.el('ss-body');
  function open(): void {
    u.whileLoading(body, 'Opening your story…', storyApi.get().then((s) => ready(s).then(() => s)), { shape: 'panel', height: 240 }).then((story) => {
      if (!A.current(n) || !body.isConnected) return;
      const cx: Ctx = { story, fresh: 0, draws: [] };
      body.innerHTML = '';
      if (step === 'picture') profileBlock(body, cx, hooks); else stepLife(body, cx, hooks);
    }, (e: StoreError) => {
      if (!A.current(n) || !body.isConnected) return;
      if (e.code === 'identity_required' || e.code === 'unlinked') { refresh(); return; }
      body.innerHTML = '<p class="field-err" role="alert">' + esc(e.message || 'Your story could not be opened.') + '</p><p><button class="btn" type="button" id="st-retry">Try again</button></p>';
      u.el('st-retry').addEventListener('click', () => { body.innerHTML = ''; open(); });
    });
  }
  open();
};

/* #my-story and its tabs (#my-story-moves …): a change of tab on the page already showing is not a new page (the router reads the answer) */
if (st.api) addRoute({ match: /^my-story(?:-([a-z]+))?$/, view: (n, m) => v.myStory(n, m ? m[1] || '' : ''), nav: 'my-story' });
