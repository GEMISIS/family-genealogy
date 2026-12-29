/* What goes to an administrator in words or forms of its own, each in the one small dialog (api mode):

   - "Something else…" of a person's page, and "Suggest a change" for a member who cannot edit yet: free words about
     a person, where they come from, and scans of the source;
   - "A journey they made": a journey of the record, which no other form proposes for someone else (a member's own
     move is on My story, story.ts);
   - "A record that says something different": a rival value kept beside the record's own.

   - "I looked somewhere and found nothing" (`searchDialog`): a search that nobody has to make again. It states nothing
     about the family, so it waits for nobody (`POST /api/people/{id}/searches`, searches.ts).

   The other three are suggestions (`POST /api/suggestions`); words wait in the review queue. My suggestions opens the same
   dialogs filled in, to change one that waits and send it again (account.ts).

   The dialog is the editor's and the person dialog's frame (pd-dlg pe-dlg): Back and Escape close it, asking first
   when something typed would be lost, and while it is sending nothing in it can be changed or left.

   A journey and a rival record name people and places: the dialog opens at once and asks for them itself, so a page
   need not hold them. `againOf` writes a name where it can: a page asks for the suggestion's `personId` first. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { hold } from './hold.ts';
import { api, enc, store } from './store.ts';
import { AT_ONCE, approveFirst } from './hand.ts';
import { draftOf } from './stories-api.ts';
import { ALT_FIELDS, MEANS_OPTIONS, draftPeople, endsOf, factDraftOf, journeyDraftOf, journeyRecord, journeyRefusal, journeyTitle, peopleList, placeHintOf, plainIn, proposeApi, whenOf } from './propose.ts';
import type { FactDraft, ProposalBase } from './propose.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import type { DateControl } from './datefield.ts';
import { placeField, placeSend, placeWire, placesReady } from './placefield.ts';
import { peopleReady } from './personfield.ts';
import type { PlaceControl } from './placefield.ts';
import type { FormError } from './ui.ts';
import type { LightPerson, SearchInput, StoreError, Suggestion, SuggestionInput, SuggestionKind, SuggestionSource } from './types.ts';

const esc = u.esc, field = u.field, val = u.val;
const BRANCH_CLOSED = 'No one in this branch of the family has approved research yet, so suggestions about it cannot be sent. A relative in this branch who has an account here can switch on research consent on their account page.';
/** Dates of history: from the year 1000 to now, as a journey (160 characters) or a fact (80) keeps them. */
const JOURNEY_DATE = { min: 1000, maxLen: 160 };
const SENT = 'Sent. An administrator will look at it. It is listed in My suggestions.';
/* a journey or a record joins the page at once (services/api/src/core/hand.ts); words are for an administrator to act on */
const directly = (): boolean => !(st.user && st.user.isAdmin) && !approveFirst();
const ADDED = 'Added. It shows straight away, and is kept in the change log.';

/** What every one of these dialogs takes. */
export interface SendOptions {
  /** the person it is about; null only for one sent again that was about nobody */
  personId: string | null;
  /** the suggestion being changed and sent again */
  again?: Suggestion;
  /** where the focus goes back to */
  opener?: HTMLElement | null;
  /** it has been sent, and the dialog is closed */
  done(words: string): void;
}

/* ================= the dialog ================= */
interface Fields {
  /** sends what the fields say; null when one of them is wrong (and has been said so) */
  send(): Promise<unknown> | null;
  /** the server's refusal, at the field it is about */
  refused?(e: StoreError): FormError;
  /** something was added that no field holds (a file, a traveller) */
  added?(): boolean;
}
interface Shell {
  title: string;
  /** it joins the page, and waits for nobody */
  atOnce?: boolean;
  /** the words of its button, of the wait, and what is said once it is kept (default: those of something sent) */
  save?: { ok: string; busy: string; said(answer: unknown): string };
  /** what has to be here before the fields can be drawn (null: nothing) */
  wait?: Promise<unknown> | null;
  html(): string;
  wire(form: HTMLFormElement): Fields;
  o: SendOptions;
}
/* the people a dialog names and the countries of its place fields, together; null when all of them are here */
function both(ids: (string | null)[]): Promise<unknown> | null {
  const p = peopleReady(ids), q = placesReady();
  /* without the countries the fields still work; and while everyone is held the countries people were born in stand in */
  const places = q && !A.hasEveryone() ? q.catch(() => undefined) : null;
  return p && places ? Promise.all([p, places]) : p || places;
}

const stateOf = (f: HTMLFormElement): string => JSON.stringify(Array.from(f.querySelectorAll<HTMLInputElement>('input:not([type="file"]), select, textarea')).map((x) => x.value));

function openDialog(s: Shell): void {
  const old = u.$('sd-dlg'); if (old) old.remove();
  const back = s.o.opener || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  document.body.insertAdjacentHTML('beforeend', '<dialog class="pd-dlg pe-dlg" id="sd-dlg" aria-labelledby="sd-t"><div class="pd-head"><h2 id="sd-t" tabindex="-1">' + esc(s.title) + '</h2><button type="button" class="btn quiet small pd-x" id="sd-x">Close</button></div>' +
    '<div class="pd-body pe-dlg-b"><p class="pe-what">' + (s.atOnce ? AT_ONCE : 'An administrator looks at it before anything changes.') + '</p><form class="form pe-form" id="sd-form" novalidate></form></div></dialog>');
  const d = u.el('sd-dlg') as HTMLDialogElement, form = u.el('sd-form', HTMLFormElement);
  let busy = false, pushed = false, gone = false, asking = false;
  d.showModal();
  document.documentElement.classList.add('pd-lock');
  nav.set(nav.route(), { push: true, state: { sdDlg: 1 } }); pushed = true;
  let fields: Fields | null = null, first = '';
  const draw = (): void => {
    form.innerHTML = u.formTop() + s.html() + '<div class="pe-actions"><button type="submit" class="btn" id="sd-ok">' + esc(s.save ? s.save.ok : 'Send') + '</button><button type="button" class="btn quiet" id="sd-no">Cancel</button></div>';
    fields = s.wire(form); first = stateOf(form);
    u.$('sd-files')?.setAttribute('aria-label', 'Scans and photographs');
    u.el('sd-no').addEventListener('click', leave);
  };
  const dirty = (): boolean => !!fields && (stateOf(form) !== first || !!(fields.added && fields.added()));
  if (!s.wait) draw();
  else u.whileLoading(form, 'Opening the form…', s.wait, { shape: 'panel' }).then(() => { if (!gone) draw(); }, (e: StoreError) => { if (!gone) form.innerHTML = '<div class="form-err" role="alert">' + esc(e.message) + '</div><p class="note">Close this and open it again to try once more.</p>'; });
  u.el('sd-t').focus({ preventScroll: true });
  const stopNav = nav.onChange(() => { hide(true); });
  function onPop(): void {
    if (!pushed || gone) return;
    const at: unknown = history.state;
    if (at && typeof at === 'object' && 'sdDlg' in at) return;
    pushed = false;
    /* Back while something is being sent, or with something typed: the step is put back */
    if (busy || dirty()) { nav.set(nav.route(), { push: true, state: { sdDlg: 1 } }); pushed = true; leave(); } else hide();
  }
  window.addEventListener('popstate', onPop);
  /* `away`: the page is going elsewhere, so there is no step to take back and no focus to return */
  function hide(away?: boolean): void {
    if (gone) return;
    gone = true;
    stopNav();
    window.removeEventListener('popstate', onPop);
    if (d.open) d.close();
    d.remove();
    document.documentElement.classList.remove('pd-lock');
    if (away) return;
    if (pushed) { nav.skipNext(600); history.back(); }
    if (back && back.isConnected) back.focus({ preventScroll: true });
  }
  function leave(): void {
    if (busy || gone || asking) return;
    if (!dirty()) { hide(); return; }
    asking = true;
    const at = document.activeElement;
    u.ask({ title: 'Leave without sending?', body: '<p>What you typed has not been sent.</p>', ok: 'Leave without sending', cancel: 'Keep editing' }).then((yes) => {
      asking = false;
      if (yes) hide(); else if (at instanceof HTMLElement && at.isConnected) at.focus({ preventScroll: true });
    });
  }
  u.el('sd-x').addEventListener('click', leave);
  d.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
  d.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); leave(); } });
  /* a second Escape closes a dialog whatever it is told */
  d.addEventListener('close', () => { if (gone) return; if (busy || dirty()) d.showModal(); else hide(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy || !fields) return;
    const now = fields, sending = fields.send();
    if (!sending) return;
    busy = true;
    const release = hold(d, u.el('sd-ok'), s.save ? s.save.busy : 'Sending…');
    sending.then((answer) => { busy = false; release(); hide(); s.o.done(s.save ? s.save.said(answer) : s.atOnce ? ADDED : SENT); }, (err: StoreError) => {
      busy = false;
      release();
      u.showErrors(form, [err.code === 'branch_closed' ? { id: '', msg: BRANCH_CLOSED } : now.refused ? now.refused(err) : { id: '', msg: err.message || 'It could not be sent. Try again.' }]);
    });
  });
}

/* ---------- where it comes from, and its scans ---------- */
const againNote = (s: Suggestion | undefined): string => (s && (s.attachments || []).length ? '<p class="note">The files you attached before do not come along: add them again if they are still needed.</p>' : '');

/* ================= free words ================= */
const KINDS: readonly (readonly [string, string])[] = [['correction', 'Something on the page that is wrong'], ['addition', 'Something to add'], ['other', 'Something else']];
/* the kinds an older suggestion may have, when one is sent again */
const OLD_KINDS: Record<string, string> = { 'new-person': 'Someone missing from the tree', photo: 'A photograph or document', story: 'A family story or memory' };
export interface FreeOptions extends SendOptions {
  title: string;
  kind?: SuggestionKind;
  /** words under the fields, as HTML (where a picture or a story goes instead) */
  note?: string;
}
const sourceText = (s: SuggestionSource | undefined): string => (s ? s.citation || s.url || s.title || '' : '');
export function freeDialog(o: FreeOptions): void {
  const s = o.again, admin = !!(st.user && st.user.isAdmin), kind = (s ? s.kind : o.kind) || 'other';
  const kinds = KINDS.some((k) => k[0] === kind) ? KINDS : KINDS.concat([[kind, OLD_KINDS[kind] || 'Something else']]);
  const was = s && s.sources ? s.sources : [], said = sourceText(was[0]);
  const values = s && s.proposed && Object.keys(s.proposed).length ? s.proposed : null;
  openDialog({
    title: o.title, o,
    html: () => field({ id: 'sd-kind', label: 'What it is', options: kinds, value: kind }) +
      field({ id: 'sd-summary', label: 'In a few words', required: true, value: s ? s.summary : '', attrs: ' maxlength="200" autocomplete="off"' }) +
      field({ id: 'sd-details', label: 'Tell us more', textarea: true, rows: 5, required: true, value: s ? s.details : '', attrs: ' maxlength="4000"' }) +
      field({ id: 'sd-source', label: 'Where it comes from', required: !admin, optional: admin, value: said, hint: 'A book, a record, a web address, or who told you (“My mother told me” is fine).', attrs: ' maxlength="300" autocomplete="off"' }) +
      (values ? '<p class="note">The values you proposed with it are sent along as they were.</p>' : '') + againNote(s) +
      '<div id="sd-up"></div>' + (o.note ? '<p class="note">' + o.note + '</p>' : ''),
    wire(form) {
      const up = A.uploader(u.el('sd-up'), { id: 'sd-files' });
      return {
        added: () => up.ids().length > 0,
        send() {
          const errs: FormError[] = [], summary = val('sd-summary'), details = val('sd-details'), from = val('sd-source');
          if (summary.length < 3) errs.push({ id: 'sd-summary', msg: 'Say in a few words what it is about.' });
          if (details.length < 3) errs.push({ id: 'sd-details', msg: 'Tell us a little more.' });
          if (from.length < 3 && !(admin && !from)) errs.push({ id: 'sd-source', msg: 'Say where it comes from: a book, a record, a web address, or who told you.' });
          if (up.busy()) errs.push({ id: 'sd-files', msg: 'A file is still being sent. Wait a moment and send again.' });
          if (u.showErrors(form, errs)) return null;
          /* sources left as they were go as they were (their titles and quotes too) */
          const sources: SuggestionSource[] = was.length && from === said ? was
            : [!from ? { title: 'No source given', citation: 'An administrator sent this without a source.' } : /^https?:\/\//.test(from) ? { title: from, url: from } : { title: from, citation: from }];
          const body: SuggestionInput = { personId: o.personId, kind: val('sd-kind') as SuggestionKind, summary, details, sources };
          if (values) body.proposed = values;
          if (up.ids().length) body.attachments = up.ids();
          return store.suggest(body);
        },
      };
    },
  });
}

/* sources as rows (a title, a web address or a citation, a quote), filled from the suggestion sent again */
function sourceRowsOf(s: Suggestion | undefined): { html: string; wire(): { read(): { sources: SuggestionSource[]; errors: FormError[] } } } {
  return {
    html: '<fieldset class="group"><legend>Sources <span class="req">(at least one)</span></legend><p class="hint">Each source needs a title and either a web address or a citation (for example “a census entry with year, district and page”).</p><div id="sd-srcs"></div><button type="button" class="btn quiet small" id="sd-src-add">Add another source</button></fieldset>',
    wire() {
      const box = u.el('sd-srcs'), rows = A.sourceRows(box, 'sd-s');
      u.el('sd-src-add').addEventListener('click', rows.add);
      (s ? s.sources || [] : []).forEach((x, i) => {
        if (i) rows.add();
        const row = box.lastElementChild, n = row instanceof HTMLElement ? row.dataset.i : '';
        ([['t', x.title], ['u', x.url], ['c', x.citation], ['q', x.quote]] as const).forEach(([k, value]) => { const el = u.$('sd-s' + k + '-' + n); if (el && value) (el as HTMLInputElement).value = value; });
      });
      return rows;
    },
  };
}
const nameOf = (id: string | null): string => (id && st.P[id] ? st.P[id].name : 'someone');

/* ================= a search that found nothing ================= */
const RESULTS: readonly (readonly [string, string])[] = [['nothing', 'Nothing'], ['nothing new', 'Only what the record has already']];
const COVERED: readonly (readonly [string, string])[] = [['', 'I do not remember'], ['every result', 'I read every result'], ['first page', 'I read the first page of results'], ['gap in the collection', 'The collection has a gap for those years']];
const SOUGHT: readonly (readonly [string, string])[] = [['', 'Anything about them'], ['parents', 'Their parents'], ['birth', 'Their birth'], ['marriage', 'A marriage'], ['death', 'Their death'], ['burial', 'Where they are buried'], ['children', 'Their children'], ['home', 'Where they lived'], ['work', 'Their work'], ['service', 'Military service'], ['journey', 'A journey'], ['name', 'Their name']];
/* the day where the reader is, as a date field writes it */
const dayHere = (): string => { const d = new Date(), two = (n: number): string => String(n).padStart(2, '0'); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); };
export function searchDialog(o: SendOptions & { personId: string }): void {
  openDialog({
    title: 'I looked and found nothing', o, atOnce: true, wait: both([o.personId]),
    save: { ok: 'Save', busy: 'Saving…', said: (answer) => { const a = answer as { before?: unknown; search?: { times?: number } } | null; return a && a.before && a.search ? 'That search was on record already. It now counts ' + a.search.times + ' times.' : 'Saved. Nobody has to look there again.'; } },
    html: () => '<p class="pe-q">Where did you look for <b>' + esc(nameOf(o.personId)) + '</b>? If you did find something, add it to the page instead, with where it comes from.</p>' +
      field({ id: 'sd-l-where', label: 'Where you looked', required: true, hint: 'The archive, the site or the index: “Tarrow County marriage index, 1840 to 1870”.', attrs: ' maxlength="200" autocomplete="off"' }) +
      field({ id: 'sd-l-terms', label: 'What you looked for', required: true, textarea: true, rows: 2, hint: 'The names and spellings, years and places you tried.', attrs: ' maxlength="400"' }) +
      field({ id: 'sd-l-result', label: 'What was there', options: RESULTS, value: 'nothing' }) +
      field({ id: 'sd-l-for', label: 'What you hoped to find', options: SOUGHT, value: '' }) +
      field({ id: 'sd-l-far', label: 'How far you looked', options: COVERED, value: '' }) +
      field({ id: 'sd-l-day', label: 'When', type: 'date', value: dayHere(), attrs: ' max="' + dayHere() + '"' }) +
      field({ id: 'sd-l-url', label: 'Its web address', optional: true, type: 'url', attrs: ' maxlength="500" autocomplete="off" inputmode="url"' }) +
      field({ id: 'sd-l-note', label: 'What the search could not cover', optional: true, attrs: ' maxlength="300" autocomplete="off"' }),
    wire: (form) => ({
      send() {
        const errs: FormError[] = [], where = plainIn('sd-l-where', 'Where you looked', 200, errs), terms = plainIn('sd-l-terms', 'What you looked for', 400, errs), note = plainIn('sd-l-note', 'This', 300, errs), url = val('sd-l-url'), date = val('sd-l-day');
        if (where.length < 2) errs.push({ id: 'sd-l-where', msg: 'Say where you looked: the archive, the site or the index.' });
        if (terms.length < 2) errs.push({ id: 'sd-l-terms', msg: 'Say what you looked for: the names, years and places you tried.' });
        if (url && !/^https?:\/\/\S+$/i.test(url)) errs.push({ id: 'sd-l-url', msg: 'Give the whole address, beginning with https://, or leave it empty.' });
        if (date && date > dayHere()) errs.push({ id: 'sd-l-day', msg: 'The day you looked cannot be in the future.' });
        if (u.showErrors(form, errs)) return null;
        const body: SearchInput = { where, terms, result: val('sd-l-result') };
        if (url) body.url = url;
        if (date) body.date = date;
        if (note) body.note = note;
        if (val('sd-l-far')) body.coverage = val('sd-l-far');
        if (val('sd-l-for')) body.questions = [val('sd-l-for')];
        return api<unknown>('POST', '/api/people/' + enc(o.personId) + '/searches', body);
      },
    }),
  });
}

/* ================= a journey ================= */
export function journeyDialog(o: SendOptions): void {
  const s = o.again, j = s ? journeyDraftOf(s) : null;
  const hint = (name: string): { cc?: string; rg?: string } => (s ? placeHintOf(s, name) || {} : {});
  const placeAt = (id: string, legend: string, value: string): string => placeField(id, legend, { value, ...hint(value) });
  const dateAt = (id: string, legend: string, value: string): string => dateField(id, legend, false, value, { sure: true });
  const srcs = sourceRowsOf(s);
  openDialog({
    title: s ? 'Change and send again' : 'A journey', o, atOnce: directly(), wait: both([o.personId, ...draftPeople(s)]),
    html: () => '<div class="field" id="sd-j-who"></div><p class="hint">Fill in what the source tells you; leave the rest empty. Places are towns or cities, never street addresses.</p>' +
      placeAt('sd-j-from', 'Where the journey started', j ? j.from : '') + placeAt('sd-j-to', 'Where it ended', j ? j.to : '') +
      '<div class="pl-stops"><p class="rowset-h" id="sd-j-stops-h">Stops on the way <span class="opt">(optional)</span></p><div id="sd-j-stops" role="group" aria-labelledby="sd-j-stops-h"></div><p class="field-err" id="sd-j-stops-err" hidden></p><button type="button" class="btn quiet small" id="sd-j-stop-add">Add a stop</button></div>' +
      dateAt('sd-j-depart', 'When they left', j ? j.depart : '') + dateAt('sd-j-arrive', 'When they arrived', j ? j.arrive : '') +
      field({ id: 'sd-j-how', label: 'How they travelled', optional: true, options: MEANS_OPTIONS, value: j && j.means !== 'unknown' ? j.means : '' }) +
      field({ id: 'sd-j-vessel', label: 'Name of the ship or train', optional: true, value: j ? j.vessel : '', attrs: ' maxlength="120" autocomplete="off"' }) +
      field({ id: 'sd-j-says', label: 'What the source says', optional: true, textarea: true, rows: 3, value: j ? j.summary : '', hint: 'In a few sentences: who is named, their ages, where they were bound.', attrs: ' maxlength="3000"' }) +
      srcs.html + againNote(s) + '<div id="sd-up"></div>',
    wire(form) {
      const rows = srcs.wire(), up = A.uploader(u.el('sd-up'), { id: 'sd-files' });
      const start = j ? j.people.map((p) => p.id) : o.personId ? [o.personId] : [];
      const who = peopleList(u.el('sd-j-who'), { id: 'sd-j-person', label: 'Who travelled', hint: 'You can add several. Everyone has to be in the family record.', value: start.map((id) => st.P[id]).filter((x): x is LightPerson => !!x) });
      const from = placeWire('sd-j-from'), to = placeWire('sd-j-to');
      dateWire('sd-j-depart'); dateWire('sd-j-arrive');
      const depart = dateControl('sd-j-depart'), arrive = dateControl('sd-j-arrive');
      const stops: { row: HTMLElement; place: PlaceControl; date: DateControl; was: string }[] = [];
      let n = 0;
      function stopRow(place: string, date: string): void {
        const i = ++n, row = document.createElement('div'); row.className = 'rowset stop';
        row.innerHTML = placeField('sd-jsp-' + i, 'A stop on the way', { required: true, value: place, ...hint(place) }) + dateField('sd-jsd-' + i, 'When they were there', false, date, { sure: true }) + '<button type="button" class="btn quiet small rm">Remove this stop</button>';
        u.el('sd-j-stops').appendChild(row);
        dateWire('sd-jsd-' + i);
        const stop = { row, place: placeWire('sd-jsp-' + i), date: dateControl('sd-jsd-' + i), was: date };
        stops.push(stop);
        row.querySelector('.rm')?.addEventListener('click', () => { row.remove(); stops.splice(stops.indexOf(stop), 1); u.el('sd-j-stop-add').focus(); });
      }
      (j ? j.stops : []).forEach((x) => { stopRow(x.place, x.date); });
      const first = stops.length;
      u.el('sd-j-stop-add').addEventListener('click', () => { stopRow('', ''); u.el('sd-jsp-' + n + '-cc').focus(); });
      return {
        added: () => up.ids().length > 0 || who.touched() || stops.length !== first,
        send() {
          const errs: FormError[] = [];
          const fromV = from.check(errs, { what: 'where the journey started', maxLen: 240 }), toV = to.check(errs, { what: 'where it ended', maxLen: 240 });
          const left = depart.check(errs, { ...JOURNEY_DATE, what: 'when they left', original: j ? j.depart : undefined }), came = arrive.check(errs, { ...JOURNEY_DATE, what: 'when they arrived', original: j ? j.arrive : undefined });
          const vessel = plainIn('sd-j-vessel', 'The name', 120, errs), people = who.get();
          const on = stops.map((x) => ({ place: x.place.check(errs, { required: true, what: 'the stop', maxLen: 240 }), date: x.date.check(errs, { ...JOURNEY_DATE, what: 'the date there', original: x.was }) }));
          const says = val('sd-j-says');
          if (/[<>]/.test(says)) errs.push({ id: 'sd-j-says', msg: 'What the source says must be plain text: leave out < and >.' });
          if (!people.length) errs.unshift({ id: 'sd-j-person', msg: 'Say who travelled: find at least one person in the family record.' });
          if (!fromV.text && !toV.text) errs.push({ id: from.focusId(), msg: 'Say where the journey started or where it ended: the town or city.' });
          if (on.length > 30) errs.push({ id: 'sd-j-stops', msg: 'A journey can have at most 30 stops.' });
          const got = rows.read(); errs.push(...got.errors);
          if (up.busy()) errs.push({ id: 'sd-files', msg: 'A file is still being sent. Wait a moment and send again.' });
          if (u.showErrors(form, errs)) return null;
          const journey = journeyRecord({ title: journeyTitle(people.map((x) => x.name), fromV.text, toV.text, ['travels', 'travel']), kind: s && isMove(s) ? 'relocation' : 'other', from: placeSend(fromV), to: placeSend(toV), depart: left, arrive: came, means: val('sd-j-how'), vessel, summary: says, stops: on.map((x) => ({ place: placeSend(x.place), date: x.date })), people: people.map((x) => x.id) });
          const when = whenOf({ depart: left, arrive: came });
          const summary = ('Journey: ' + endsOf({ from: fromV.text, to: toV.text }) + (when ? ' (' + when.charAt(0).toLowerCase() + when.slice(1) + ')' : '')).slice(0, 300);
          const base: ProposalBase = { personId: o.personId, summary, sources: got.sources };
          if (up.ids().length) base.attachments = up.ids();
          return proposeApi.journey(base, journey);
        },
        refused(e) {
          return journeyRefusal(e, { from: from.focusId(), to: to.focusId(), depart: depart.focusId(), arrive: arrive.focusId(), vessel: 'sd-j-vessel', stops: stops[0] ? stops[0].place.focusId() : 'sd-j-stops', people: 'sd-j-person', says: 'sd-j-says' });
        },
      };
    },
  });
}
function isMove(s: Suggestion): boolean { const j = s.proposed ? s.proposed.journey : null; return !!j && typeof j === 'object' && (j as { kind?: unknown }).kind === 'relocation'; }

/* ================= a record that says something different ================= */
/* what the other record says is a date, a place or words, as the fact it is about */
const ALT_TYPE: Record<string, 'date' | 'place' | 'text'> = { birth_date: 'date', death_date: 'date', birth_place: 'place', death_place: 'place', name: 'text' };
export function recordDialog(o: SendOptions): void {
  const s = o.again, f = s ? factDraftOf(s) : null, srcs = sourceRowsOf(s);
  const text = (k: string): string => { const x = f ? f[k] : ''; return typeof x === 'string' ? x : ''; };
  const about = o.personId || text('subject') || null;
  openDialog({
    title: s ? 'Change and send again' : 'A record that says something different', o, atOnce: directly(), wait: both([about]),
    html: () => '<p class="pe-q">About <b>' + esc(nameOf(about)) + '</b>. The family record keeps what it says now; what you send is shown beside it.</p>' +
      field({ id: 'sd-f-field', label: 'What the two records disagree about', options: ALT_FIELDS, value: text('field') || 'birth_date' }) + '<div id="sd-f-box"></div>' +
      field({ id: 'sd-f-note', label: 'Anything to add', optional: true, textarea: true, rows: 2, value: text('note'), hint: 'How sure the source is, or why it might be wrong.', attrs: ' maxlength="2000"' }) +
      srcs.html + againNote(s) + '<div id="sd-up"></div>',
    wire(form) {
      const rows = srcs.wire(), up = A.uploader(u.el('sd-up'), { id: 'sd-files' });
      let value: { read(errs: FormError[]): string; focus(): string };
      function draw(): void {
        const k = val('sd-f-field'), type = ALT_TYPE[k] || 'text', was = k === text('field') ? text('value') : '', label = 'What this other record says', box = u.el('sd-f-box');
        if (type === 'date') {
          box.innerHTML = dateField('sd-f-v', label, true, was, { sure: true }); dateWire('sd-f-v');
          const c = dateControl('sd-f-v');
          value = { read: (errs) => c.check(errs, { min: 1000, maxLen: 1000, required: true, what: 'what the other record says', original: was || undefined }), focus: () => c.focusId() };
        } else if (type === 'place') {
          box.innerHTML = placeField('sd-f-v', label, { required: true, value: was });
          const c = placeWire('sd-f-v');
          value = { read: (errs) => c.check(errs, { required: true, maxLen: 1000, what: 'what the other record says' }).text, focus: () => c.focusId() };
        } else {
          box.innerHTML = field({ id: 'sd-f-v', label, value: was, hint: 'The name exactly as this other record writes it.', attrs: ' maxlength="1000" autocomplete="off"' });
          value = { read: (errs) => { const t = plainIn('sd-f-v', 'What the record says', 1000, errs); if (!t) errs.push({ id: 'sd-f-v', msg: 'Write what this other record says.' }); return t; }, focus: () => 'sd-f-v' };
        }
      }
      draw();
      u.el('sd-f-field').addEventListener('change', draw);
      return {
        added: () => up.ids().length > 0,
        send() {
          const errs: FormError[] = [], k = val('sd-f-field'), said = value.read(errs), note = val('sd-f-note');
          if (/[<>]/.test(note)) errs.push({ id: 'sd-f-note', msg: 'The note must be plain text: leave out < and >.' });
          if (!about) errs.push({ id: '', msg: 'That person is no longer in the record.' });
          const got = rows.read(); errs.push(...got.errors);
          if (up.busy()) errs.push({ id: 'sd-files', msg: 'A file is still being sent. Wait a moment and send again.' });
          if (u.showErrors(form, errs) || !about) return null;
          const fact: FactDraft = { type: 'alternate', subject: about, field: k, value: said };
          if (note) fact.note = note;
          const word = ALT_FIELDS.find((x) => x[0] === k);
          const base: ProposalBase = { personId: about, summary: ((word ? word[1] : 'A fact') + ' (' + nameOf(about) + '): another record says ' + said).slice(0, 300), sources: got.sources };
          if (up.ids().length) base.attachments = up.ids();
          return proposeApi.fact(base, fact);
        },
        refused(e) {
          const m = e.message || 'It could not be sent. Try again.', k = (/^([a-z_]+)\b/.exec(m) || ['', ''])[1];
          return { id: k === 'value' ? value.focus() : k === 'field' ? 'sd-f-field' : k === 'note' ? 'sd-f-note' : '', msg: m };
        },
      };
    },
  });
}

/* ================= one that waits, changed and sent again (My suggestions) ================= */
/** How a suggestion of the member's can be changed: in its dialog here (`open`), on the page it was written on
    (`href`), or not at all (`why` is HTML). */
export function againOf(s: Suggestion): { open(opener: HTMLElement | null, done: (words: string) => void): void } | { href: string } | { why: string } {
  const kind: string = s.kind, o = (done: (words: string) => void, opener: HTMLElement | null): SendOptions => ({ personId: s.personId || null, again: s, opener, done });
  const page = (): string => s.personId && st.P[s.personId] ? '<a href="#edit-' + esc(s.personId) + '">' + esc(st.P[s.personId].name) + '’s page</a>' : 'the person’s page';
  if (s.actionId || s.wallId) return { why: 'This is a report: to change it, withdraw it and send a new one from the page it reports on.' };
  if (kind === 'tag') return { why: 'This is a tag on a picture: after withdrawing it, tag the picture again on its own page.' };
  if (kind === 'story' && draftOf(s)) return { href: '#stories-write-' + encodeURIComponent(s.id) };
  if (kind === 'journey') {
    const j = journeyDraftOf(s);
    if (!j) return { why: 'This journey cannot be opened in a form: withdraw it and send it again.' };
    /* a move the member added to their own story is changed there */
    if (isMove(s) && j.people.length === 1 && !!st.user && j.people[0].id === st.user.personId) return { why: 'This is a move from your own story: change or delete it under <a href="#my-story-moves">Your story and pictures</a>.' };
    return { open: (opener, done) => { journeyDialog(o(done, opener)); } };
  }
  if (kind === 'fact') {
    const f = factDraftOf(s);
    if (f && f.type === 'alternate') return { open: (opener, done) => { recordDialog(o(done, opener)); } };
    return { why: 'To change this, withdraw it and add it again on ' + page() + '.' };
  }
  return { open: (opener, done) => { freeDialog({ ...o(done, opener), title: 'Change and send again' }); } };
}
