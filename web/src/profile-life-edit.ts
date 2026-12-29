/* Every entry of "A life over time" changed from the person's page (loaded with profile-edit.ts, which hands over
   its dialog): journeys, pictures, military service and its battles, the entries that come from a fact (birth,
   death, burial, a marriage, a child's birth), the likely repeats, and a picture added from the page. Homes, events
   and work are profile-edit.ts's own.

   The server says what each entry is and who may change it (`facts`, profile-life-core.ts); the life view says which
   entry each line is (`data-entry`, life.ts). Everything happens in the editor's one dialog; nothing is put into the
   page but the pencils, the "Looks like a repeat" mark and one button on the bar, none of which takes room. */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { AT_ONCE } from './hand.ts';
import { nav } from './nav.ts';
import { dateField, dateValueCheck, dateValueText, dateWire } from './datefield.ts';
import { placeField, placeSend, placeWire } from './placefield.ts';
import type { PlaceControl } from './placefield.ts';
import { sourceWire } from './sourcefield.ts';
import type { SourceControl } from './sourcefield.ts';
import { MEANS_OPTIONS, peopleList } from './propose.ts';
import { timesApi } from './times-api.ts';
import type { Conflict } from './times-api.ts';
import { PICTURE_ACCEPT, pictureProblem, sendPicture } from './story-api.ts';
import { profileApi } from './profile-api.ts';
import { attributionWords, lineWords, sectionOfType, waitingFor } from './profile-core.ts';
import type { ChangeAnswer, ProfileChange, ProfileEdit, ProfileOp, SectionKey, SourceRef } from './profile-core.ts';
import { BATTLE_KINDS, DUPLICATE_REASON, ENDED_AS, ENTRY_KEY, JOURNEY_GRADES, JOURNEY_KINDS, OUTCOMES, PRESENCE, andList, changedFields, chosen, dateKept, dateShown, duplicateId, duplicateWords, duplicatesOf, lifeFact, lifeWhat, moved, openDuplicates, pictureRule } from './profile-life-core.ts';
import type { Duplicate, LifeFact, LifeRemoval } from './profile-life-core.ts';
import type { FormError } from './ui.ts';
import type { LightPerson, StoreError } from './types.ts';

/** What the editor hands over: the page's answer, its one dialog, and what it does after a save. */
export interface LifeHost {
  id: string;
  /** the profile (`article.person`) */
  root: HTMLElement;
  data(): ProfileEdit | null;
  setData(p: ProfileEdit): void;
  alive(): boolean;
  admin(): boolean;
  own(): boolean;
  first(): string;
  /** opens the shared dialog (the page's pencils lock); `back`: where the focus goes, `at`: the entry */
  open(title: string, html: string, back: string, at: string): void;
  /** the form as it stands is what was there */
  settled(): void;
  dirty(): boolean;
  /** Cancel: closes, asking first when something typed would be lost */
  cancel(): void;
  close(said?: string): void;
  /** closes without a word */
  hide(): void;
  /** the page read again, drawn where it stands, then the dialog closed and the bar told */
  redraw(back: string, at: string, words: string, alert?: string, reindex?: boolean): void;
  /** one of the editor's own dialogs */
  begin(to: { key: SectionKey; item: string | null; remove: boolean; back: string; at: string }): void;
  /** "How do you know?" and "Why?", as the editor asks them of this reader */
  src(): string;
  why(): string;
  /** something the site's index shows may have changed */
  stale(): void;
  marks(): void;
  onEnd(f: () => void): void;
  /** the editor's own placing of a button beside a fact (the styles say where it stands) */
  attach(el: HTMLElement, html: string): void;
  /** locks the dialog while something is being sent (hold.ts), with these words on the button pressed */
  lockDlg(btn: HTMLElement, words: string): void;
  unlockDlg(): void;
}

type Rec = Record<string, unknown>;
interface Stop { place: string; date: string; note: string }
interface Traveller { id: string; role?: string; age?: string; note?: string }
interface Brief { id: string; name: string }

const esc = u.esc, field = u.field, val = u.val;
const PEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
const INFO = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/></svg>';
const BORN_NEXT = 'ple-born';
const CHANGED = 'This was changed somewhere else while you had it open, so your change was not saved. The page now shows what is saved. Make your change again if it is still needed.';
/* "Keep both": put aside until the site is loaded again */
const kept = new Set<string>();

const str = (x: unknown): string => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '');
const cssq = (s: string): string => s.replace(/["\\]/g, '\\$&');
const domId = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '-');

export function lifeEditor(h: LifeHost) {
  const root = h.root;
  let watching = false, picturesStale = false;
  /* what the open dialog was opened from */
  let back = '', at = '';

  const P = (): ProfileEdit | null => h.data();
  const fact = (key: string): LifeFact | undefined => lifeFact(P(), key);
  const value = (key: string): Rec => ((fact(key) || { value: {} }).value || {}) as Rec;

  /* ---------- on the page: a pencil on each entry, as on the lines ---------- */

  /** The line of the life that shows an entry. */
  function entryOf(key: string): HTMLElement | null {
    return root.querySelector<HTMLElement>('#p-life li[data-entry="' + cssq(key) + '"]') || (key.indexOf('life:') === 0 ? root.querySelector<HTMLElement>('#p-life li[data-pe-line="' + cssq(key.slice(5)) + '"]') : null);
  }
  const personName = (key: string): string => { const x = value(key).person as Brief | undefined; return x ? x.name : ''; };
  const ends = (j: Rec): string => [str(j.from), str(j.to)].filter(Boolean).join(' → ') || str(j.title) || 'a journey';

  function pencil(key: string, f: LifeFact): string {
    const x = value(key), kind = key.split(':')[0];
    let id = 'ple-pen-' + domId(key), label = '', data = 'data-ple="open" data-key="' + esc(key) + '"', icon = PEN;
    if (kind === 'life') { id = 'pe-pen-life-' + key.slice(5); label = 'Edit ' + (str(x.title) || str(x.text) || str(x.place) || 'this line'); data = 'data-line="' + esc(key.slice(5)) + '"'; }
    else if (key === 'derived:birth' || key === 'derived:death' || key === 'derived:burial') {
      const fk = key === 'derived:birth' ? 'born' : key === 'derived:death' ? 'died' : 'buried';
      label = 'Edit ' + (fk === 'born' ? 'date and place of birth' : fk === 'died' ? 'date and place of death' : 'burial') + ', from the life over time';
      data = 'data-fact-edit="' + fk + '"';
    } else if (/^derived:marriage(-end)?:/.test(key)) {
      /* a marriage and its end are both the partner link */
      label = (key.indexOf('derived:marriage-end:') === 0 ? 'Edit how the marriage to ' + personName(key) + ' ended' : 'Edit the marriage to ' + personName(key)) + ', from the life over time';
      data = 'data-conn="' + esc(f.derivedFrom || '') + '"';
    }
    else if (key.indexOf('derived:child:') === 0) { label = 'Change the birth of ' + personName(key); data = 'data-ple="child" data-key="' + esc(key) + '"'; }
    else if (kind === 'journey') label = 'Edit the journey ' + ends(x);
    else if (kind === 'picture') label = 'Edit the picture' + (str(x.caption) ? ' “' + str(x.caption) + '”' : '');
    else if (kind === 'service') label = 'Edit military service: ' + str(x.label);
    else if (kind === 'battle') label = 'Edit the battle ' + str(x.name);
    if (!f.editable) { label = 'Why this cannot be changed here'; data = 'data-ple="why" data-key="' + esc(key) + '"'; icon = INFO; }
    return '<button type="button" class="pe-pen" id="' + esc(id) + '" ' + data + ' aria-label="' + esc(label) + '" title="' + esc(label) + '">' + icon + '</button>';
  }

  /** Puts this module's button beside an entry, as the editor places every pencil. */
  function beside(li: HTMLElement, html: string, cls: string): void {
    h.attach(li, html);
    if (li.lastElementChild) li.lastElementChild.classList.add(cls);
  }

  function entry(li: HTMLElement): void {
    const key = li.dataset.entry || '', f = fact(key);
    li.dataset.pleSeen = '1';
    /* a birth, a death and a burial have their pencil from the lines (`data-vital`), which opens the same dialog; an
       entry the server does not describe is left to the lines too */
    if (!f || /^derived:(birth|death|burial)$/.test(key)) return;
    /* a marriage that carries the research's line is one entry: its pencil opens the link, not the line */
    li.querySelectorAll(':scope > .pe-abs:not(.ple-at):not(.ple-dup)').forEach((x) => { x.remove(); });
    li.dataset.peDone = '1';
    const line = f.also && f.also[0];
    if (line) li.dataset.peLine = line.slice(5); else delete li.dataset.peLine;
    if (li.querySelector(':scope > .ple-at') || (!f.editable && !f.why)) return;
    beside(li, pencil(key, f), 'ple-at');
  }

  /* ---------- likely repeats: a mark on the entry, a count on the bar ---------- */
  const groups = (): Duplicate[] => openDuplicates(duplicatesOf(P()), kept, h.id);
  function repeats(): void {
    const list = groups();
    const marked = list.map((d) => entryOf(d.keys[0]));
    root.querySelectorAll('#p-life .ple-dup').forEach((x) => { if (marked.indexOf(x.parentElement) < 0) x.remove(); });
    marked.forEach((li) => {
      if (!li || li.querySelector(':scope > .ple-dup')) return;
      li.classList.add('pe-anchor');
      /* on the entry's first line of words, where it covers none of them */
      li.insertAdjacentHTML('beforeend', '<span class="pe-abs ple-dup">Looks like a repeat</span>');
    });
    let b = u.$('ple-dups');
    if (!b) {
      const before = u.$('pe-hist');
      if (!before) return;
      before.insertAdjacentHTML('beforebegin', '<button type="button" class="btn quiet ple-dups" id="ple-dups" hidden></button>');
      const made = u.el('ple-dups');
      made.addEventListener('click', () => { repeatsDialog(); });
      h.onEnd(() => { made.remove(); });
      b = made;
    }
    b.hidden = !list.length;
    b.textContent = list.length ? duplicateWords(list.length) : '';
  }

  /** Called by the editor when it gives the lines of the life their pencils, and by itself when new lines arrive. */
  function decorate(): void {
    if (!P()) return;
    watch();
    root.querySelectorAll<HTMLElement>('#p-life li[data-entry]').forEach(entry);
    /* an entry the lines' own pencils never look at is done with here: the editor looks again while one is not */
    root.querySelectorAll<HTMLElement>('#p-life li.lf:not([data-lk]):not([data-lid]):not([data-vital])').forEach((li) => { li.dataset.peDone = '1'; });
    repeats();
    /* the pictures lower on the page follow a picture changed from here */
    if (picturesStale) {
      picturesStale = false;
      const box = u.$('person-pictures'), draw: unknown = Reflect.get(v, 'personPictures');
      if (box && typeof draw === 'function') draw.call(v, h.id, box);
    }
    /* arrived here from a child's birth on a parent's page: the date and place of birth open */
    let born = '';
    try { born = sessionStorage.getItem(BORN_NEXT) || ''; if (born === h.id) sessionStorage.removeItem(BORN_NEXT); } catch { /* none */ }
    if (born === h.id) setTimeout(() => { const f = fact('field:born'); if (h.alive() && f && f.editable && !u.$('pe-form')) h.begin({ key: 'born', item: null, remove: false, back: 'pe-pen-born', at: 'born' }); }, 0);
  }
  function watch(): void {
    if (watching) return;
    watching = true;
    const m = new MutationObserver(() => { if (h.alive() && root.querySelector('#p-life li[data-entry]:not([data-ple-seen])')) { decorate(); h.marks(); } });
    m.observe(root, { childList: true, subtree: true });
    h.onEnd(() => { m.disconnect(); });
  }
  /* ---------- the dialog ---------- */

  const whatP = (words: string): string => '<p class="pe-what">' + esc(words) + '</p>';
  const attrP = (f: LifeFact): string => { const w = attributionWords(f.attribution, (iso) => u.date(iso)); return w ? '<p class="pe-attr">' + esc(w) + '</p>' : ''; };
  const what = (f: { onChange: LifeFact['onChange']; alsoAdmin?: true }, o: { removal?: boolean; shared?: boolean } = {}): string => lifeWhat({ admin: h.admin(), onChange: f.onChange, alsoAdmin: f.alsoAdmin, first: h.first(), ...o });
  const formHtml = (inner: string): string => '<form class="form pe-form ple-form" id="pe-form" novalidate>' + u.formTop() + inner + '</form>';
  const actions = (save: string, danger?: boolean): string => '<div class="pe-actions"><button type="submit" class="btn' + (danger ? ' danger' : '') + '" id="pe-save">' + esc(save) + '</button><button type="button" class="btn quiet" id="pe-cancel">Cancel</button></div>';
  const closing = (): string => '<div class="pe-actions"><button type="button" class="btn quiet" id="pe-cancel">Close</button></div>';
  const removeBtn = (op: string, words: string): string => '<button type="button" class="btn quiet pe-rm ple-rm" data-pe-remove data-ple="remove" data-op="' + op + '">' + esc(words) + '</button>';
  const heading = (words: string): string => '<p class="pe-sub">' + esc(words) + '</p>';
  /* a list's choices, with the value there is kept among them even when it is none of the usual ones */
  const options = (table: readonly (readonly [string, string])[], cur: string): readonly (readonly [string, string])[] => (!cur || table.some((x) => x[0] === cur) ? table : [...table, [cur, cur] as const]);
  const textField = (id: string, label: string, v0: unknown, max: number, hint?: string): string => field({ id, label, optional: true, value: str(v0), ...(hint ? { hint } : {}), attrs: ' maxlength="' + max + '" autocomplete="off"' });
  const PLACE_HINT = 'The country, the state or region, then the town or city. No street addresses.';

  function show(title: string, html: string, from: string, where: string): void {
    back = from; at = where;
    h.open(title, html, from, where);
    const cancel = u.$('pe-cancel'); if (cancel) cancel.addEventListener('click', () => { h.cancel(); });
  }
  function onSubmit(go: (f: HTMLFormElement) => void): void {
    const f = u.el('pe-form', HTMLFormElement);
    f.addEventListener('submit', (e) => { e.preventDefault(); go(f); });
    h.settled();
  }

  /* what the reader typed, checked */
  const typed = (id: string, label: string, max: number, errs: FormError[], multiline?: boolean): string => {
    const t = multiline ? (u.$(id, HTMLTextAreaElement) || { value: '' }).value.replace(/\r\n/g, '\n').trim() : val(id);
    if (t.length > max) errs.push({ id, msg: label + ' can be at most ' + max.toLocaleString('en-US') + ' characters (it has ' + t.length.toLocaleString('en-US') + ').' });
    else if (/[<>]/.test(t)) errs.push({ id, msg: label + ' must be plain text: leave out < and >.' });
    return t;
  };
  const dated = (id: string, label: string, original: unknown, errs: FormError[]): string => dateKept(dateValueCheck(id, errs, { what: label, maxLen: 80, original: dateShown(str(original)) }), str(original));
  /* a place left as it was is sent as it was written */
  const placed = (ctl: PlaceControl, label: string, original: unknown, errs: FormError[], required?: boolean): unknown => {
    if (!ctl.dirty()) { if (required && !str(original)) errs.push({ id: ctl.focusId(), msg: 'Say ' + label + ', or remove it.' }); return original ?? ''; }
    return placeSend(ctl.check(errs, { what: label, maxLen: 200, original: str(original), required }));
  };
  const reason = (errs: FormError[]): string => {
    const w = val('pe-why');
    if (!w && h.admin()) return '';
    if (w.length < 3 || w.length > 300) errs.push({ id: 'pe-why', msg: 'Say in a few words why (3 to 300 characters).' });
    else if (/[<>]/.test(w)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
    return w;
  };

  /* ---------- sending ---------- */

  /** The dialog locked, one change sent, the page drawn again; a refusal unlocks the form as it was typed. */
  function send(f: HTMLFormElement, op: unknown, sources: SourceRef[], o: { said: string; reindex?: boolean; src?: SourceControl | null; first?: () => Promise<unknown>; btnWords?: string }): void {
    const btn = u.el('pe-save', HTMLButtonElement), id = h.id, from = back, where = at;
    h.lockDlg(btn, o.btnWords || 'Saving…');
    const change = { op: op as ProfileOp, sources } as ProfileChange;
    const pictures = str((op as Rec).op).indexOf('picture-') === 0;
    let applied = false;
    (o.first ? o.first() : Promise.resolve()).then((extra) => profileApi.send(id, extra ? { ...change, op: { ...(op as Rec), ...(extra as Rec) } as unknown as ProfileOp } : change)).then((r: ChangeAnswer) => {
      h.stale();
      applied = r.applied;
      if (r.applied && r.profile) { h.setData(r.profile); return r; }
      return profileApi.get(id).then((p) => { h.setData(p); return r; }, () => r);
    }).then((r) => {
      if (!h.alive()) return;
      if (pictures) picturesStale = true;
      h.redraw(from, where, r.applied ? o.said : pictures && (op as Rec).op === 'picture-add' ? 'Sent. ' + (r.change.needs === 'subject' ? h.first() + ' has an account here, so it shows once ' + h.first() + ' or an administrator agrees.' : 'It shows once an administrator agrees.') : 'Sent. ' + waitingFor(r.change) + '.', undefined, applied && !!o.reindex);
    }).catch((e: StoreError) => {
      if (!h.alive()) return;
      refused(e, f, o.src || null, str((op as Rec).op) === 'picture-add');
    });
  }
  function refused(e: StoreError, f: HTMLFormElement, src: SourceControl | null, adding: boolean): void {
    if (e.code === 'identity_required' || e.code === 'unlinked') { h.unlockDlg(); nav.go('setup'); return; }
    if (e.code === 'changed_since' || (e.code === 'not_found' && !adding)) {
      const from = back, where = at;
      profileApi.get(h.id).then((p) => {
        if (!h.alive()) return;
        h.setData(p);
        h.stale();
        picturesStale = true;
        h.redraw(from, where, '', CHANGED, true);
      }, () => { h.unlockDlg(); u.showErrors(f, [{ id: '', msg: e.message }]); });
      return;
    }
    h.unlockDlg();
    let id = '';
    if (e.code === 'source_required' || e.code === 'invalid_source') { if (src) { src.open(); id = src.focusId(); } }
    else if (e.code === 'reason_required') id = u.$('pe-why') ? 'pe-why' : '';
    u.showErrors(f, [{ id, msg: e.code === 'street_address' ? 'Give the town or village, not a street address. Street addresses are not kept.' : e.message || 'That could not be saved. Try again.' }]);
  }

  /* ---------- taking something away ---------- */

  function removal(key: string, op: string, prefill?: string): void {
    const f = fact(key);
    if (!f) return;
    const r: LifeRemoval | undefined = (f.removes || []).find((x) => x.op === op);
    if (!r) return;
    const x = value(key), first = h.first(), others = companions(x).map((c) => c.name), shared = !!r.others;
    let title = '', words = '', go = '', said = 'Removed.';
    if (op === 'journey-leave') { title = 'Take ' + first + ' off this journey?'; words = first + ' will no longer be on the journey ' + ends(x) + '. It stays for ' + (andList(others) || 'the others') + '.'; go = 'Take ' + first + ' off'; said = first + ' is off the journey.'; }
    else if (op === 'journey-remove') {
      const all = others.length > 0;
      title = all ? 'Remove this journey for everyone?' : 'Remove this journey?';
      words = 'The journey ' + ends(x) + ' comes off ' + (all ? 'the pages of ' + andList([first].concat(others)) : first + '’s page') + '. An administrator can bring it back.';
      go = all ? 'Remove it for everyone' : 'Remove the journey';
    } else if (op === 'picture-untag') { title = 'Take ' + first + ' out of this picture?'; words = first + ' is no longer named in it. The picture stays on the site.' + (x.isPortrait ? ' It is also ' + first + '’s profile picture, which goes too.' : ''); go = first + ' is not in it'; said = first + ' is out of the picture.'; }
    else if (op === 'picture-remove') { const n = Number(x.others) || 0; title = 'Take this picture off the site?'; words = 'It comes off the site for everyone' + (n ? ', including the ' + (n === 1 ? 'other person' : n + ' other people') + ' in it' : '') + '.'; go = 'Take it off the site'; }
    else if (op === 'service-remove') { title = 'Remove this service record?'; words = '“' + str(x.label) + '” and its battles come off ' + first + '’s page.'; go = 'Remove the record'; }
    else { title = 'Take this battle off the record?'; words = '“' + str(x.name) + '” comes off ' + first + '’s service record. The battle stays in the record of the war.'; go = 'Take it off'; }
    const asked = !h.admin() && shared && r.onChange !== 'at-once' && r.onChange !== 'admin' ? andList(others) + ' (those with an account) are asked to agree, and then an administrator checks it.' : what(r, { removal: true });
    const from = back || 'pe-add';
    show(title, whatP(asked) + formHtml('<p class="pe-q">' + esc(words) + '</p>' + h.why() + actions(go, true)), from, key);
    /* an input for an administrator, a text box for a member */
    const why = u.$<HTMLInputElement | HTMLTextAreaElement>('pe-why');
    if (why && prefill) why.value = prefill;
    onSubmit((form) => {
      const errs: FormError[] = [], w = reason(errs);
      if (u.showErrors(form, errs)) return;
      const rest = key.slice(key.indexOf(':') + 1);
      const change: Rec = op.indexOf('picture-') === 0 ? { op, mediaId: rest, reason: w }
        : op === 'battle-remove' ? { op, id: rest.split('/')[0], battleId: rest.slice(rest.indexOf('/') + 1), reason: w }
          : { op, id: rest, reason: w };
      back = 'pe-add';
      send(form, change, [], { said, reindex: op.indexOf('picture-') === 0, btnWords: 'Removing…' });
    });
  }

  /* ---------- a journey ---------- */

  function companions(x: Rec): Brief[] {
    const all = (x.travellers || []) as Brief[];
    return all.filter((t) => t.id !== h.id);
  }
  const lightOf = (b: Brief): LightPerson => st.P[b.id] || (b as unknown as LightPerson);

  function journey(key: string, from: string): void {
    const f = fact(key);
    if (!f) return;
    const x = value(key), first = h.first(), jid = key.slice(8);
    const stops = ((x.stops || []) as Stop[]), people = ((x.people || []) as Traveller[]), others = companions(x);
    const listed = others.filter((o) => people.some((p) => p.id === o.id));
    const removes = f.removes || [], leave = removes.some((r) => r.op === 'journey-leave'), gone = removes.some((r) => r.op === 'journey-remove');
    const kind = str(x.kind) || 'other', means = str(x.means) && x.means !== 'unknown' ? str(x.means) : 'unknown';
    const meansOptions = MEANS_OPTIONS.map((m) => [m[0] || 'unknown', m[1]] as const);
    show('A journey', whatP(what(f, { shared: others.length > 0 })) + attrP(f) + formHtml(
      textField('ple-jn', 'Name of the journey', x.title, 200) +
      placeField('ple-jf', 'From', { value: str(x.from), hint: PLACE_HINT }) +
      '<fieldset class="group ple-stops" aria-describedby="ple-stops-hint"><legend>Stops on the way</legend><p class="hint" id="ple-stops-hint">In the order they came. Press a stop to change it.</p><ol class="ple-stop-list" id="ple-stop-list"></ol><p class="field-err" id="ple-stop-add-err" hidden></p><button type="button" class="btn quiet" id="ple-stop-add" data-ple="stop-add">Add a stop</button></fieldset>' +
      placeField('ple-jt', 'To', { value: str(x.to), hint: PLACE_HINT }) +
      dateField('ple-jd', 'When it left', false, dateShown(str(x.depart)), { sure: true }) +
      dateField('ple-ja', 'When it arrived', false, dateShown(str(x.arrive)), { sure: true }) +
      field({ id: 'ple-jk', label: 'What kind of journey', options: options(JOURNEY_KINDS, kind), value: kind }) +
      field({ id: 'ple-jm', label: 'How they travelled', options: options(meansOptions, means), value: means }) +
      textField('ple-jv', 'Name of the ship or train', x.vessel, 200) +
      field({ id: 'ple-js', label: 'What happened, in a few words', optional: true, textarea: true, rows: 3, value: str(x.summary), attrs: ' maxlength="4000"' }) +
      '<fieldset class="group ple-who"><legend>Who was on it</legend><p class="ple-me">' + esc(first) + ' is on it.</p><div id="ple-who"></div><input type="hidden" id="ple-who-ids"></fieldset>' +
      (h.admin() ? field({ id: 'ple-jg', label: 'How sure the record is', options: options(JOURNEY_GRADES, str(x.grade) || 'unknown'), value: str(x.grade) || 'unknown' }) : '') +
      h.src() +
      '<div class="ple-removals">' + heading('Taking it away') + (leave ? removeBtn('journey-leave', first + ' was not on this journey') : '') +
      (gone ? removeBtn('journey-remove', others.length ? 'Remove this journey for everyone' : 'Remove this journey') : '') +
      (others.length ? '<p class="note">Also on it: ' + esc(andList(others.map((o) => o.name))) + '.</p>' : '') + '</div>' +
      actions('Save')), from, key);
    const src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    const fromCtl = placeWire('ple-jf'), toCtl = placeWire('ple-jt');
    dateWire('ple-jd'); dateWire('ple-ja');
    /* the stops: each a row that opens on its place and date */
    const list = u.el('ple-stop-list');
    const ctls = new Map<string, { place: PlaceControl; was: Stop | null }>();
    let n = 0;
    function headings(): void {
      const rows = Array.from(list.children) as HTMLElement[];
      rows.forEach((li, i) => {
        const id = li.dataset.n || '', c = ctls.get(id);
        const name = (c && c.place.read().text) || 'A new stop', when = dateValueText('ple-sd-' + id);
        const t = li.querySelector<HTMLElement>('.ple-stop-t');
        if (t) t.innerHTML = '<span class="ple-stop-i">' + (i + 1) + '.</span> <span>' + esc(name) + (when ? ' <small>' + esc(when) + '</small>' : '') + '</span>';
        li.querySelectorAll<HTMLButtonElement>('.ple-stop-b').forEach((b) => {
          const act = b.dataset.ple || '';
          b.setAttribute('aria-label', (act === 'stop-up' ? 'Move earlier' : act === 'stop-down' ? 'Move later' : 'Remove') + ': stop ' + (i + 1) + ', ' + name);
          b.disabled = (act === 'stop-up' && i === 0) || (act === 'stop-down' && i === rows.length - 1);
        });
      });
    }
    function addStop(s: Stop | null): HTMLElement {
      const i = String(++n);
      list.insertAdjacentHTML('beforeend', '<li class="ple-stop" data-n="' + i + '"><div class="ple-stop-h"><button type="button" class="ple-stop-t" data-ple="stop-open" aria-expanded="false" aria-controls="ple-stop-' + i + '"></button>' +
        '<button type="button" class="ple-stop-b" data-ple="stop-up"><span aria-hidden="true">↑</span></button><button type="button" class="ple-stop-b" data-ple="stop-down"><span aria-hidden="true">↓</span></button><button type="button" class="ple-stop-b" data-ple="stop-del"><span aria-hidden="true">✕</span></button></div>' +
        '<div class="ple-stop-f" id="ple-stop-' + i + '" hidden>' + placeField('ple-st-' + i, 'Where', { required: true, value: s ? s.place : '', hint: PLACE_HINT }) + dateField('ple-sd-' + i, 'When they were there', false, s ? dateShown(str(s.date)) : '', { sure: true }) + '</div></li>');
      ctls.set(i, { place: placeWire('ple-st-' + i), was: s });
      dateWire('ple-sd-' + i);
      return list.lastElementChild as HTMLElement;
    }
    stops.forEach((s) => { addStop(s); });
    headings();
    list.addEventListener('change', headings);
    list.addEventListener('input', headings);
    list.addEventListener('click', (e) => {
      const b = u.hit<HTMLButtonElement>(e, 'button[data-ple^="stop-"]');
      const li = b ? b.closest<HTMLElement>('.ple-stop') : null;
      if (!b || !li || b.disabled) return;
      const act = b.dataset.ple;
      if (act === 'stop-open') { openStop(li, b.getAttribute('aria-expanded') !== 'true'); return; }
      const rows = Array.from(list.children) as HTMLElement[], i = rows.indexOf(li);
      if (act === 'stop-del') {
        ctls.delete(li.dataset.n || '');
        li.remove();
        const next = list.children[Math.min(i, list.children.length - 1)];
        ((next && next.querySelector<HTMLElement>('.ple-stop-t')) || u.el('ple-stop-add')).focus();
      } else {
        const order = moved(rows, i, act === 'stop-up' ? -1 : 1);
        order.forEach((r) => { list.appendChild(r); });
        (b.disabled ? li.querySelector<HTMLElement>('.ple-stop-t') : b)?.focus();
      }
      headings();
      if (b.isConnected && !b.disabled) b.focus(); else if (act !== 'stop-del') li.querySelector<HTMLElement>('.ple-stop-t')?.focus();
    });
    function openStop(li: Element, on: boolean): void {
      const t = li.querySelector('.ple-stop-t'), body = li.querySelector<HTMLElement>('.ple-stop-f');
      if (t) t.setAttribute('aria-expanded', String(on));
      if (body) body.hidden = !on;
    }
    u.el('ple-stop-add').addEventListener('click', () => { const li = addStop(null); openStop(li, true); headings(); const t = li.querySelector<HTMLElement>('select'); if (t) t.focus(); li.scrollIntoView({ block: 'nearest' }); });
    /* who else: the people already on it, and anyone in the tree */
    const ids = u.el('ple-who-ids', HTMLInputElement);
    const who = peopleList(u.el('ple-who'), { id: 'ple-who-p', label: 'Add someone who was on it', skip: h.id, value: listed.map(lightOf), onChange: () => { ids.value = who.get().map((p) => p.id).join(' '); } });
    ids.value = who.get().map((p) => p.id).join(' ');
    onSubmit((form) => {
      const errs: FormError[] = [];
      const rows = (Array.from(list.children) as HTMLElement[]).map((li, at0) => {
        const i = li.dataset.n || '', c = ctls.get(i)!, was = c.was, before = errs.length;
        const place = placed(c.place, 'where the stop was', was ? was.place : '', errs, true), date = dated('ple-sd-' + i, 'the date of the stop', was ? was.date : '', errs);
        if (errs.length > before) openStop(li, true);
        for (let k = before; k < errs.length; k++) errs[k] = { id: errs[k].id, msg: 'Stop ' + (at0 + 1) + ': ' + errs[k].msg };
        const note = was ? was.note || '' : '';
        return typeof place === 'string' ? { place, date, note } : { ...(place as Rec), date, note };
      });
      const chosenIds = who.get().map((p) => p.id);
      /* each keeps what is written of them; those the page does not list here stay as the server has them */
      const onIt: unknown[] = people.filter((p) => p.id === h.id || chosenIds.indexOf(p.id) >= 0);
      chosenIds.forEach((p) => { if (!people.some((o) => o.id === p)) onIt.push({ id: p }); });
      const now: Rec = {
        title: typed('ple-jn', 'The name', 200, errs), kind: val('ple-jk'),
        from: placed(fromCtl, 'where it started', x.from, errs), to: placed(toCtl, 'where it ended', x.to, errs),
        depart: dated('ple-jd', 'when it left', x.depart, errs), arrive: dated('ple-ja', 'when it arrived', x.arrive, errs),
        means: chosen(val('ple-jm'), x.means, 'unknown'), vessel: typed('ple-jv', 'The name', 200, errs), summary: typed('ple-js', 'The summary', 4000, errs, true),
        stops: rows, people: onIt,
        ...(h.admin() ? { grade: chosen(val('ple-jg'), x.grade, 'unknown') } : {}),
      };
      const c = changedFields(x, now);
      const sources = c && src ? src.check(errs) : [];
      if (u.showErrors(form, errs)) return;
      if (!c) { h.close('Nothing had changed.'); return; }
      send(form, { op: 'journey-edit', id: jid, journey: c.changes, was: c.was }, sources, { said: 'Saved.', src });
    });
  }

  /* ---------- a picture ---------- */

  function picture(key: string, from: string): void {
    const f = fact(key);
    if (!f) return;
    const x = value(key), first = h.first(), mediaId = key.slice(8), removes = f.removes || [];
    show('A picture', whatP(what(f)) + attrP(f) + formHtml(
      '<img class="ple-preview" src="' + esc(str(x.url)) + '" alt="' + esc(str(x.caption) || 'The picture') + '">' +
      textField('ple-pc', 'Caption', x.caption, 400, 'Who or what it shows.') +
      dateField('ple-pd', 'When it was taken', false, dateShown(str(x.date)), { sure: true }) +
      placeField('ple-pp', 'Where', { value: str(x.place), hint: PLACE_HINT }) +
      '<div class="ple-removals">' + heading('Taking it away') +
      (removes.some((r) => r.op === 'picture-untag') ? removeBtn('picture-untag', first + ' is not in this picture') : '') +
      (removes.some((r) => r.op === 'picture-remove') ? removeBtn('picture-remove', 'Take this picture off the site') : '') + '</div>' +
      actions('Save')), from, key);
    const place = placeWire('ple-pp');
    dateWire('ple-pd');
    onSubmit((form) => {
      const errs: FormError[] = [];
      const where = placed(place, 'the place', x.place, errs);
      const now: Rec = { caption: typed('ple-pc', 'The caption', 400, errs), date: dated('ple-pd', 'the date', x.date, errs), place: typeof where === 'string' ? where : { name: (where as Rec).place, cc: (where as Rec).cc, ...((where as Rec).rg ? { rg: (where as Rec).rg } : {}) } };
      const c = changedFields(x, now);
      if (u.showErrors(form, errs)) return;
      if (!c) { h.close('Nothing had changed.'); return; }
      send(form, { op: 'picture-edit', mediaId, picture: c.changes, was: c.was }, [], { said: 'Saved.', reindex: true });
    });
  }

  /** A picture from the reader's own files. */
  function addPicture(from: string): void {
    const rule = pictureRule(P());
    if (!rule || !rule.canAdd) return;
    const first = h.first(), admin = h.admin();
    const words = admin || rule.onChange === 'at-once' ? AT_ONCE : rule.onChange === 'subject' ? first + ' has an account here, so the picture shows once ' + first + ' or an administrator agrees.' : 'An administrator checks the picture before the family can see it.';
    show('Add a picture', whatP(words) + formHtml(
      '<div class="field"><label for="ple-file">The picture</label><p class="hint" id="ple-file-hint">A JPEG or PNG, up to 15 MB. ' + esc(first) + ' is named in it.</p><input type="file" id="ple-file" accept="' + PICTURE_ACCEPT + '" aria-describedby="ple-file-hint ple-file-err"><p class="field-err" id="ple-file-err" role="alert" hidden></p></div>' +
      '<img class="ple-preview" id="ple-shown" alt="The picture you chose" hidden>' +
      (rule.asPortrait ? '<label class="pe-radio"><input type="checkbox" id="ple-portrait" checked> Use it as the profile picture</label>' : '') +
      textField('ple-pc', 'Caption', '', 400, 'Who or what it shows.') +
      dateField('ple-pd', 'When it was taken', false, '', { sure: true }) +
      placeField('ple-pp', 'Where', { hint: PLACE_HINT }) +
      '<div class="ple-progress" id="ple-progress" hidden><progress id="ple-bar" max="100" value="0" aria-label="Sending the picture"></progress><span id="ple-said" role="status"></span></div>' +
      actions('Add the picture')), from, 'picture:new');
    const place = placeWire('ple-pp');
    dateWire('ple-pd');
    const input = u.el('ple-file', HTMLInputElement), shown = u.el('ple-shown', HTMLImageElement), err = u.el('ple-file-err');
    /* a picture already stored is not sent again when the change itself was refused */
    let url = '', sent: { file: File; id: string } | null = null;
    const forget = (): void => { if (url) { URL.revokeObjectURL(url); url = ''; } };
    h.onEnd(forget);
    input.addEventListener('change', () => {
      const file = input.files && input.files[0], problem = file ? pictureProblem(file) : '';
      forget();
      err.textContent = problem; err.hidden = !problem;
      if (problem) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
      shown.hidden = !file || !!problem;
      if (file && !problem) { url = URL.createObjectURL(file); shown.src = url; }
    });
    onSubmit((form) => {
      const errs: FormError[] = [], file = input.files && input.files[0];
      const problem = file ? pictureProblem(file) : 'Choose a picture.';
      if (problem) errs.push({ id: 'ple-file', msg: problem });
      const caption = typed('ple-pc', 'The caption', 400, errs), date = dated('ple-pd', 'the date', '', errs);
      const where = placed(place, 'the place', '', errs);
      if (u.showErrors(form, errs) || !file) return;
      const asPortrait = !!(u.$('ple-portrait', HTMLInputElement) || { checked: false }).checked;
      const w = where as Rec;
      const op: Rec = { op: 'picture-add', ...(caption ? { caption } : {}), ...(date ? { date } : {}), ...(typeof where === 'string' ? (where ? { place: where } : {}) : { place: { name: w.place, cc: w.cc, ...(w.rg ? { rg: w.rg } : {}) } }), ...(asPortrait ? { asPortrait: true } : {}) };
      const box = u.el('ple-progress'), bar = u.el('ple-bar', HTMLProgressElement), said = u.el('ple-said');
      box.hidden = false;
      const upload = (): Promise<{ uploadId: string }> => {
        if (sent && sent.file === file) return Promise.resolve({ uploadId: sent.id });
        said.textContent = 'Sending the picture…';
        return sendPicture(file, (part) => { bar.value = Math.round(part * 100); }).done.then((uploadId) => { sent = { file, id: uploadId }; said.textContent = 'Checking the picture…'; return { uploadId }; });
      };
      send(form, op, [], { said: asPortrait ? 'Added: it is the profile picture now.' : 'Added.', reindex: true, first: upload, btnWords: 'Adding…' });
    });
  }

  /** "Add a picture" in the "Name, sex and picture" dialog (profile-edit.ts has just put its form there). */
  function headerPicture(f: HTMLFormElement): void {
    const rule = pictureRule(P());
    if (!rule || !rule.canAdd) return;
    const slot = f.querySelector<HTMLElement>('#pe-addpic');
    if (!slot) return;
    /* the line that sent the reader elsewhere for a picture says only that there is none */
    f.querySelectorAll<HTMLElement>('.pe-picture > p.note').forEach((p) => { if (p.querySelector('a[href*="photos"], a[href*="my-story"]')) p.textContent = 'There is no picture of ' + (h.own() ? 'you' : h.first()) + ' to choose yet.'; });
    slot.innerHTML = '<div class="ple-addpic"><button type="button" class="btn quiet" id="ple-addpic" aria-describedby="ple-addpic-err">Add a picture</button><p class="field-err" id="ple-addpic-err" role="alert" hidden></p></div>';
    u.el('ple-addpic').addEventListener('click', () => {
      const err = u.el('ple-addpic-err');
      if (h.dirty()) { err.textContent = 'Save your other changes first, then add a picture.'; err.hidden = false; return; }
      addPicture('pe-pen-header');
    });
  }

  /* ---------- military service and its battles ---------- */

  function service(key: string, from: string): void {
    const f = fact(key);
    if (!f) return;
    const x = value(key), sid = key.slice(8), war = str(x.conflict), side = str(x.side);
    const warOptions = (list: Conflict[]): readonly (readonly [string, string])[] => {
      const all = list.map((c) => [c.id, c.name] as const);
      return war && !all.some((o) => o[0] === war) ? [[war, str(x.conflictName) || war] as const, ...all] : all;
    };
    const sideOptions = (list: Conflict[], c: string): readonly (readonly [string, string])[] => {
      const found = list.find((y) => y.id === c), all: (readonly [string, string])[] = [['', 'Not recorded'], ...(found ? found.sides.map((s) => [s.id, s.name] as const) : [])];
      return c === war && side && !all.some((o) => o[0] === side) ? [...all, [side, str(x.sideName) || side] as const] : all;
    };
    const opts = (list: readonly (readonly [string, string])[], cur: string): string => list.map((o) => '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('');
    show('Military service', whatP(what(f)) + attrP(f) + formHtml(
      field({ id: 'ple-sw', label: 'War or period of service', options: warOptions([]), value: war }) +
      field({ id: 'ple-ss', label: 'Side', options: sideOptions([], war), value: side }) +
      textField('ple-su', 'Unit', x.unit, 300) +
      textField('ple-so', 'Organisation', x.organization, 200, 'The army, navy or militia it was part of.') +
      textField('ple-sr', 'Rank', x.rank, 120) +
      dateField('ple-sf', 'When it began', false, dateShown(str(x.from)), { sure: true }) +
      dateField('ple-st', 'When it ended', false, dateShown(str(x.to)), { sure: true }) +
      field({ id: 'ple-se', label: 'How it ended', options: options(ENDED_AS, str(x.endedAs)), value: str(x.endedAs) || 'unknown' }) +
      textField('ple-sd', 'How it ended, as the record words it', x.ended, 300) +
      field({ id: 'ple-sa', label: 'What became of them', optional: true, textarea: true, rows: 3, value: str(x.fate), attrs: ' maxlength="1000"' }) +
      (h.admin() ? field({ id: 'ple-sg', label: 'How sure the record is', options: options(JOURNEY_GRADES, str(x.grade) || 'unknown'), value: str(x.grade) || 'unknown' }) : '') +
      h.src() +
      '<div class="ple-removals">' + heading('Taking it away') + removeBtn('service-remove', 'Remove this service record') + '</div>' +
      actions('Save')), from, key);
    const src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    dateWire('ple-sf'); dateWire('ple-st');
    const wars = u.el('ple-sw', HTMLSelectElement), sides = u.el('ple-ss', HTMLSelectElement);
    let conflicts: Conflict[] = [];
    wars.addEventListener('change', () => { sides.innerHTML = opts(sideOptions(conflicts, wars.value), wars.value === war ? side : ''); });
    timesApi.conflicts().then((list) => {
      if (!wars.isConnected) return;
      const w = wars.value, s = sides.value;
      conflicts = list;
      wars.innerHTML = opts(warOptions(list), w); wars.value = w;
      sides.innerHTML = opts(sideOptions(list, w), s); sides.value = s;
    }, () => { /* the war there is stays */ });
    onSubmit((form) => {
      const errs: FormError[] = [];
      const now: Rec = {
        conflict: chosen(wars.value, x.conflict, ''), side: chosen(sides.value, x.side, ''),
        unit: typed('ple-su', 'The unit', 300, errs), organization: typed('ple-so', 'The organisation', 200, errs), rank: typed('ple-sr', 'The rank', 120, errs),
        from: dated('ple-sf', 'when it began', x.from, errs), to: dated('ple-st', 'when it ended', x.to, errs),
        endedAs: chosen(val('ple-se'), x.endedAs, 'unknown'), ended: typed('ple-sd', 'This', 300, errs), fate: typed('ple-sa', 'This', 1000, errs, true),
        ...(h.admin() ? { grade: chosen(val('ple-sg'), x.grade, 'unknown') } : {}),
      };
      const c = changedFields(x, now);
      const sources = c && src ? src.check(errs) : [];
      if (u.showErrors(form, errs)) return;
      if (!c) { h.close('Nothing had changed.'); return; }
      /* a new war: its side is said with it (the old war's side means nothing there) */
      if ('conflict' in c.changes) { c.changes.side = now.side; c.was.side = x.side ?? null; }
      send(form, { op: 'service-edit', id: sid, service: c.changes, was: c.was }, sources, { said: 'Saved.', src });
    });
  }

  function battle(key: string, from: string): void {
    const f = fact(key);
    if (!f) return;
    const x = value(key), rest = key.slice(7), sid = rest.slice(0, rest.indexOf('/')), bid = rest.slice(rest.indexOf('/') + 1), first = h.first();
    show('A battle', whatP(what(f)) + (h.admin() || f.onChange === 'at-once' ? '' : '<p class="note">A change to the battle itself is always checked by an administrator.</p>') + attrP(f) + formHtml(
      heading(first + ' in it') +
      field({ id: 'ple-bp', label: 'Were they there', options: options(PRESENCE, str(x.presence)), value: str(x.presence) || 'unknown' }) +
      field({ id: 'ple-bo', label: 'What happened to them', options: options(OUTCOMES, str(x.outcome)), value: str(x.outcome) || 'none-recorded' }) +
      field({ id: 'ple-bn', label: 'A note', optional: true, textarea: true, rows: 3, value: str(x.note), attrs: ' maxlength="2000"' }) +
      (h.admin() ? field({ id: 'ple-bg', label: 'How sure the record is', options: options(JOURNEY_GRADES, str(x.grade) || 'unknown'), value: str(x.grade) || 'unknown' }) : '') +
      heading('The battle itself') + '<p class="note ple-own">These change for everyone who was in it.</p>' +
      field({ id: 'ple-bm', label: 'Name of the battle', required: true, value: str(x.name), attrs: ' maxlength="200" autocomplete="off"' }) +
      field({ id: 'ple-bk', label: 'What kind', options: options(BATTLE_KINDS, str(x.kind)), value: str(x.kind) || 'battle' }) +
      dateField('ple-bd', 'When', false, dateShown(str(x.date)), { sure: true }) +
      placeField('ple-bw', 'Where', { value: str(x.place), hint: PLACE_HINT }) +
      h.src() +
      '<div class="ple-removals">' + heading('Taking it away') + removeBtn('battle-remove', 'Take this battle off ' + first + '’s record') + '</div>' +
      actions('Save')), from, key);
    const src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    const place = placeWire('ple-bw');
    dateWire('ple-bd');
    onSubmit((form) => {
      const errs: FormError[] = [];
      const name = typed('ple-bm', 'The name', 200, errs);
      if (!name) errs.push({ id: 'ple-bm', msg: 'A battle keeps a name.' });
      const where = placed(place, 'the place', x.place, errs);
      const now: Rec = {
        presence: chosen(val('ple-bp'), x.presence, 'unknown'), outcome: chosen(val('ple-bo'), x.outcome, 'none-recorded'), note: typed('ple-bn', 'The note', 2000, errs, true),
        name, kind: chosen(val('ple-bk'), x.kind, 'battle'), date: dated('ple-bd', 'the date', x.date, errs), place: typeof where === 'string' ? where : (where as Rec).place,
        ...(h.admin() ? { grade: chosen(val('ple-bg'), x.grade, 'unknown') } : {}),
      };
      const c = changedFields(x, now);
      const sources = c && src ? src.check(errs) : [];
      if (u.showErrors(form, errs)) return;
      if (!c) { h.close('Nothing had changed.'); return; }
      send(form, { op: 'battle-edit', id: sid, battleId: bid, battle: c.changes, was: c.was }, sources, { said: 'Saved.', src });
    });
  }

  /* ---------- a child's birth, and an entry that cannot be changed ---------- */

  function child(key: string, from: string): void {
    const f = fact(key), x = value(key), person = x.person as Brief | undefined;
    if (!f || !f.opens || !person) return;
    const name = A.firstName({ name: person.name }), link = f.derivedFrom || '', conn = (P()?.connections || []).find((c) => c.key === link);
    show('A child’s birth', whatP(what(f)) + '<p class="pe-q">This comes from <b>' + esc(person.name) + '</b>’s own page: their date and place of birth are changed there.</p>' +
      '<div class="ple-go"><button type="button" class="btn" data-ple="child-go" data-id="' + esc(f.opens.personId) + '">Go to ' + esc(name) + '’s page</button>' +
      (conn && (conn.editable || conn.removable) ? '<button type="button" class="btn quiet" data-ple="child-link" data-key="' + esc(link) + '">Change the link between ' + esc(h.first()) + ' and ' + esc(name) + '</button>' : '') + '</div>' + closing(), from, key);
  }
  function goToChild(id: string): void {
    try { sessionStorage.setItem(BORN_NEXT, id); } catch { /* the page opens without the dialog */ }
    let gone = false;
    const go = (): void => { if (gone) return; gone = true; window.removeEventListener('popstate', later); nav.go('edit-' + id); };
    const later = (): void => { setTimeout(go, 0); };
    /* the dialog's own step is taken back first */
    window.addEventListener('popstate', later);
    h.hide();
    setTimeout(go, 600);
  }

  function why(key: string, from: string): void {
    const f = fact(key);
    if (f && f.why) show('About this entry', '<p class="pe-q">' + esc(f.why) + '</p>' + closing(), from, key);
  }

  /* ---------- the repeats ---------- */

  /** An entry in the words its line of the page uses. */
  function said(key: string): string {
    const li = entryOf(key);
    if (li) {
      const parts = Array.from(li.querySelectorAll<HTMLElement>(':scope > .what > .lf-k, :scope > .what > .lf-t, :scope > .what > .lf-where')).map((el) => {
        const c = el.cloneNode(true) as HTMLElement;
        c.querySelectorAll('.sr, .cite').forEach((z) => { z.remove(); });
        return Array.from(c.childNodes).map((z) => (z.textContent || '').trim()).filter((z) => z && z !== '·').join(' ');
      });
      const when = li.querySelector(':scope > .when');
      if (parts.length) return [when ? (when.textContent || '').trim() : '', ...parts].filter(Boolean).join(' · ');
    }
    if (key.indexOf('journey:') === 0) return 'Journey · ' + ends(value(key));
    const line = P()?.life.find((l) => 'life:' + l.id === key);
    return line ? lineWords(line) : 'An entry';
  }
  const removableKey = (key: string): boolean => { const f = fact(key); return !!f && f.removable; };
  function repeatsDialog(): void {
    const list = groups();
    if (!list.length) return;
    show('Entries that look like repeats', '<p class="pe-what">' + esc(h.admin() ? 'Removing one shows straight away.' : 'Removing one may need someone to agree; the next step says who.') + '</p>' +
      list.map((d, i) => '<section class="ple-group" aria-labelledby="ple-g' + i + '"><p class="ple-covered" id="ple-g' + i + '">' + esc(said(d.keys[0])) + '</p><p class="ple-why">' + esc(d.why) + '</p>' +
        heading(d.keys.length > 2 ? 'Covered by' : 'The other one') + '<ul class="ple-by">' + d.keys.slice(1).map((k) => '<li>' + esc(said(k)) + '</li>').join('') + '</ul>' +
        '<div class="ple-choose">' + (removableKey(d.keys[0]) ? '<button type="button" class="btn" data-ple="dup-remove" data-g="' + i + '" aria-describedby="ple-g' + i + '">Remove this one</button>' : '') +
        '<button type="button" class="btn quiet" data-ple="dup-keep" data-g="' + i + '" aria-describedby="ple-g' + i + '">Keep both</button></div></section>').join('') +
      '<p class="note">“Keep both” puts it aside for this visit only.</p>' + closing(), 'ple-dups', '');
  }
  function removeRepeat(d: Duplicate): void {
    const key = d.keys[0], f = fact(key);
    if (!f) return;
    back = 'ple-dups';
    if (key.indexOf('life:') === 0) {
      const line = P()?.life.find((l) => 'life:' + l.id === key);
      if (!line) return;
      h.begin({ key: sectionOfType(line.type), item: line.id, remove: true, back: 'ple-dups', at: key });
      const w = u.$<HTMLInputElement | HTMLTextAreaElement>('pe-why');
      if (w) { w.value = DUPLICATE_REASON; h.settled(); }
      return;
    }
    const removes = f.removes || [];
    if (removes.length === 1) { removal(key, removes[0].op, DUPLICATE_REASON); return; }
    /* a shared journey: whether only this person was not on it, or it never happened so, is for the reader to say */
    const others = companions(value(key));
    show('Remove this one', '<p class="pe-q">' + esc(said(key)) + '</p><p class="note">Also on it: ' + esc(andList(others.map((o) => o.name))) + '.</p><div class="ple-go">' +
      removeBtn('journey-leave', h.first() + ' was not on this journey') + removeBtn('journey-remove', 'Remove this journey for everyone') + '</div>' + closing(), 'ple-dups', key);
    const d0 = u.el('pe-dlg-b');
    d0.querySelectorAll<HTMLElement>('[data-ple="remove"]').forEach((b) => { b.dataset.prefill = '1'; });
  }

  /* ---------- the buttons ---------- */

  /** A press on the page or in the dialog that is this module's; true when it was. */
  function click(b: HTMLButtonElement): boolean {
    if (b.dataset.menu === 'ple:picture') { addPicture('pe-add'); return true; }
    const act = b.dataset.ple;
    if (!act) return false;
    const key = b.dataset.key || '', inDialog = !!b.closest('#pe-dlg');
    if (act === 'open' && !inDialog) {
      if (ENTRY_KEY.test(key)) { if (key.indexOf('journey:') === 0) journey(key, b.id); else if (key.indexOf('picture:') === 0) picture(key, b.id); else if (key.indexOf('service:') === 0) service(key, b.id); else if (key.indexOf('battle:') === 0) battle(key, b.id); }
    } else if (act === 'why') why(key, b.id);
    else if (act === 'child') child(key, b.id);
    else if (act === 'child-go') goToChild(b.dataset.id || '');
    else if (act === 'child-link') { const c = (P()?.connections || []).find((y) => y.key === key); if (c && c.person) h.begin({ key: 'conn', item: c.key, remove: false, back, at: 'conn:' + c.relation + ':' + c.person.id }); }
    else if (act === 'remove') removal(at, b.dataset.op || '', b.dataset.prefill ? DUPLICATE_REASON : undefined);
    else if (act === 'dup-remove') { const d = groups()[Number(b.dataset.g)]; if (d) removeRepeat(d); }
    else if (act === 'dup-keep') {
      const d = groups()[Number(b.dataset.g)];
      if (d) kept.add(h.id + ' ' + duplicateId(d));
      repeats();
      if (groups().length) repeatsDialog(); else h.close('Both are kept. It will be asked again another visit.');
    }
    /* the stops of a journey have their own listener */
    return true;
  }
  return {
    decorate, click, headerPicture,
    canAddPicture: (): boolean => { const r = pictureRule(P()); return !!r && r.canAdd; },
  };
}
