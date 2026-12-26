/* "How do you know?": the source picker of the profile's forms (profile-edit.ts), in the pattern of datefield.ts.

   One line says what is chosen ("I know this myself") with a "Change" button; the choices open under it:

     I know this myself                       (+ a few words on how, optional)
     A web page                               the address and a title (+ a quote, optional)
     A book, certificate or record office     what it is, where it can be found (+ what kind, a quote)
     A source already in the family record    searched by title (GET /api/sources?q=), then chosen (+ a note)

   On a member's own page "I know this myself" is chosen to begin with, so a change about yourself needs no
   extra step. What it sends is a profile change's `sources` (SourceRef, profile-core.ts); the checks are
   profile-core.ts `sourceOf`, so they are tested without a page.

   To use it: `sourceField(id, o)` gives the HTML; `sourceWire(id)` once it is on the page gives the control
   (read, check, set, open). The "Change" button is `id` itself: a problem with the source as a whole (the API's
   `source_required`) is shown there. Each part is `<id>-<part>` (url, ltitle, title, cite, kind, quote, q, note). */
import './ui.ts';
import { u } from './core.ts';
import { profileApi } from './profile-api.ts';
import { CITATION_KINDS, sourceOf, sourceSaid } from './profile-core.ts';
import type { SourceChoice, SourceDraft, SourceProblem, SourceRef } from './profile-core.ts';
import type { FormError } from './ui.ts';
import type { StoreError } from './types.ts';

const esc = u.esc, field = u.field;

const CHOICES: readonly (readonly [SourceChoice, string, string])[] = [
  ['self', 'I know this myself', 'It is about you, or you were there.'],
  ['link', 'A web page', 'A page that says it: paste its address.'],
  ['citation', 'A book, certificate or record office', 'Something written down: say what it is and where it can be found.'],
  ['existing', 'A source already in the family record', 'Search the record’s sources by their title.'],
];

export interface SourceFieldOptions {
  /** What is chosen to begin with (default: "I know this myself"). */
  choice?: SourceChoice;
  /** Nothing chosen to begin with, and the choices open (someone else's page: every change says how they know). */
  empty?: boolean;
  /** A quiet line under "I know this myself" ("Without a source, this needs to be confirmed by Greta."). */
  selfNote?: string;
  /** With `empty`: no source may be sent (an administrator's change); the choices start closed, with `hint` beside the line. */
  optional?: boolean;
  hint?: string;
  /** The words over it (default "How do you know?"). */
  legend?: string;
}

export function sourceField(id: string, o: SourceFieldOptions = {}): string {
  const c: SourceChoice | '' = o.empty ? '' : o.choice || 'self';
  const part = (k: SourceChoice, html: string): string => '<div class="srcf-part" data-for="' + k + '"' + (k === c ? '' : ' hidden') + '>' + html + '</div>';
  return '<fieldset class="group srcf" id="' + id + '-box" data-choice="' + c + '"' + (o.optional ? ' data-optional="1"' : '') + '>' +
    '<legend>' + esc(o.legend || 'How do you know?') + '</legend>' +
    '<div class="srcf-now"><span class="srcf-said" id="' + id + '-said">' + esc(c === '' ? (o.optional ? 'No source given' : 'Choose one below') : sourceSaid(c === 'self' ? { kind: 'self' } : null)) + '</span>' +
    '<button type="button" class="btn quiet small" id="' + id + '" aria-expanded="' + (c === '' && !o.optional ? 'true' : 'false') + '" aria-controls="' + id + '-pick" aria-describedby="' + id + '-said ' + id + '-err">' + (c === '' && !o.optional ? 'Hide the choices' : c === '' ? 'Add a source' : 'Change') + '</button></div>' +
    (o.hint ? '<p class="hint srcf-hint">' + esc(o.hint) + '</p>' : '') +
    '<p class="field-err" id="' + id + '-err" hidden></p>' +
    '<div class="srcf-pick" id="' + id + '-pick"' + (c === '' && !o.optional ? '' : ' hidden') + '>' +
    '<div class="srcf-opts" role="radiogroup" aria-label="How do you know?">' + CHOICES.map((x) =>
      '<label class="srcf-opt"><input type="radio" name="' + id + '-c" value="' + x[0] + '"' + (x[0] === c ? ' checked' : '') + '><span><b>' + esc(x[1]) + '</b><small>' + esc(x[2]) + '</small></span></label>').join('') + '</div>' +
    part('self', (o.selfNote ? '<p class="srcf-self-note">' + esc(o.selfNote) + '</p>' : '') + field({ id: id + '-note', label: 'How you know', optional: true, hint: 'A few words, if you like: “I was there”, “My mother told me”.', attrs: ' maxlength="600" autocomplete="off"' })) +
    part('link', field({ id: id + '-url', label: 'The address of the page', type: 'url', hint: 'Copy it from the browser’s address bar. It starts with https://.', attrs: ' maxlength="2000" autocomplete="off" spellcheck="false" inputmode="url"' }) +
      field({ id: id + '-ltitle', label: 'What the page is', hint: 'For example “Obituary in the Millbrook Gazette”.', attrs: ' maxlength="300" autocomplete="off"' })) +
    part('citation', field({ id: id + '-title', label: 'What it is', hint: 'For example “Birth certificate of Kit Alder” or “Parish register of St Mary’s”.', attrs: ' maxlength="300" autocomplete="off"' }) +
      field({ id: id + '-cite', label: 'Where it can be found', textarea: true, rows: 3, hint: 'The book and page, the certificate number, or the record office and its reference.', attrs: ' maxlength="2000"' }) +
      field({ id: id + '-kind', label: 'What kind of record', optional: true, options: CITATION_KINDS })) +
    part('existing', '<div class="field"><label for="' + id + '-q">Search the record’s sources</label><p class="hint" id="' + id + '-q-hint">Type a few words of the title.</p>' +
      '<input type="search" id="' + id + '-q" autocomplete="off" spellcheck="false" aria-describedby="' + id + '-q-hint ' + id + '-q-err" aria-controls="' + id + '-hits"><p class="field-err" id="' + id + '-q-err" hidden></p></div>' +
      '<div class="srcf-chosen" id="' + id + '-chosen" hidden></div><ul class="srcf-hits" id="' + id + '-hits" aria-live="polite"></ul>') +
    '<div class="srcf-part srcf-quote" data-for="link citation"' + (c === 'link' || c === 'citation' ? '' : ' hidden') + '>' +
      field({ id: id + '-quote', label: 'What it says', optional: true, textarea: true, rows: 2, hint: 'The words that say it, copied out.', attrs: ' maxlength="3000"' }) + '</div>' +
    '<div class="srcf-part" data-for="existing"' + (c === 'existing' ? '' : ' hidden') + '>' + field({ id: id + '-enote', label: 'A note', optional: true, hint: 'Which page or entry, if the source is long.', attrs: ' maxlength="600" autocomplete="off"' }) + '</div>' +
    '</div></fieldset>';
}

export interface SourceControl {
  /** The source as chosen now, unchecked (null when a part it needs is missing). */
  read(): SourceRef | null;
  /** The sources to send ([] or one), with what is wrong pushed onto `errs` at the part it is about. */
  check(errs: FormError[]): SourceRef[];
  /** Opens the choices (a refusal of the API is then shown at `focusId()`). */
  open(): void;
  /** The id a problem with the source as a whole is shown at. */
  focusId(): string;
  /** Back to "I know this myself", closed. */
  reset(): void;
}

export function sourceWire(id: string): SourceControl {
  const box = u.el(id + '-box'), btn = u.el(id, HTMLButtonElement), pick = u.el(id + '-pick'), said = u.el(id + '-said');
  const q = u.el(id + '-q', HTMLInputElement), hits = u.el(id + '-hits'), chosenBox = u.el(id + '-chosen');
  const titles: Record<number, string> = {};
  let n: number | null = null, seq = 0;
  const choice = (): SourceChoice | '' => {
    const r = box.querySelector<HTMLInputElement>('input[name="' + id + '-c"]:checked');
    if (!r) return '';
    const v = r.value;
    return v === 'link' || v === 'citation' || v === 'existing' ? v : 'self';
  };
  const draft = (): SourceDraft => ({ choice: choice() || 'self', url: u.val(id + '-url'), linkTitle: u.val(id + '-ltitle'), title: u.val(id + '-title'), citation: u.val(id + '-cite'), quote: u.val(id + '-quote'), sourceKind: u.val(id + '-kind'), n, note: choice() === 'existing' ? u.val(id + '-enote') : u.val(id + '-note') });
  function showChoice(): void {
    const c = choice();
    box.dataset.choice = c;
    box.querySelectorAll<HTMLElement>('.srcf-part').forEach((p) => { p.hidden = (p.dataset.for || '').split(' ').indexOf(c) < 0; });
    tell();
  }
  function tell(): void { if (!choice()) { said.textContent = box.dataset.optional ? 'No source given' : 'Choose one below'; return; } const r = sourceOf(draft()).ref; said.textContent = r ? sourceSaid(r, titles) : CHOICES.filter((x) => x[0] === choice()).map((x) => x[1] + ': fill it in below')[0] || ''; }
  function setOpen(on: boolean): void { pick.hidden = !on; btn.setAttribute('aria-expanded', String(on)); btn.textContent = on ? 'Hide the choices' : choice() ? 'Change' : box.dataset.optional ? 'Add a source' : 'Change'; }
  function drawChosen(): void {
    chosenBox.hidden = n === null;
    chosenBox.innerHTML = n === null ? '' : '<span><b>Source ' + esc(n) + '</b> ' + esc(titles[n] || '') + '</span><button type="button" class="btn quiet small" id="' + id + '-other">Choose another</button>';
    q.closest<HTMLElement>('.field')!.hidden = n !== null;
    if (n !== null) { hits.innerHTML = ''; u.el(id + '-other').addEventListener('click', () => { n = null; drawChosen(); tell(); q.focus(); }); }
  }
  const search = u.debounce(() => {
    const words = q.value.trim(), my = ++seq;
    if (words.length < 2) { hits.innerHTML = ''; return; }
    profileApi.findSources(words).then((r) => {
      if (my !== seq || !box.isConnected) return;
      const list = (r.sources || []).slice(0, 8);
      list.forEach((s) => { titles[s.n] = s.title; });
      hits.innerHTML = list.length ? list.map((s) => '<li><button type="button" class="srcf-hit" data-n="' + esc(s.n) + '"><span class="n">' + esc(s.n) + '</span><span>' + esc(s.title) + '</span></button></li>').join('') : '<li class="note">No source of the record has those words in its title.</li>';
    }, (e: StoreError) => { if (my === seq) hits.innerHTML = '<li class="note">' + esc(e.message) + '</li>'; });
  }, 250);
  btn.addEventListener('click', () => { setOpen(pick.hidden !== false); if (!pick.hidden) { const r = box.querySelector<HTMLInputElement>('input[name="' + id + '-c"]:checked'); if (r) r.focus(); } });
  box.addEventListener('change', (e) => { if (e.target instanceof HTMLInputElement && e.target.name === id + '-c') showChoice(); else tell(); });
  box.addEventListener('input', () => { tell(); });
  q.addEventListener('input', search);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  hits.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '[data-n]'); if (!b) return; n = Number(b.dataset.n) || null; drawChosen(); tell(); u.el(id + '-enote').focus(); });
  const partId: Record<SourceProblem['part'], string> = { url: id + '-url', linkTitle: id + '-ltitle', title: id + '-title', citation: id + '-cite', quote: id + '-quote', n: id + '-q', note: id + '-note' };
  return {
    read: () => (choice() ? sourceOf(draft()).ref : null),
    check: (errs) => {
      if (!choice()) { if (box.dataset.optional) return []; errs.push({ id, msg: 'Say how you know: choose one of the four below.' }); setOpen(true); return []; }
      const d = draft(), r = sourceOf(d);
      r.problems.forEach((p) => { errs.push({ id: p.part === 'note' && d.choice === 'existing' ? id + '-enote' : partId[p.part], msg: p.msg }); });
      if (r.problems.length) setOpen(true);
      return r.ref ? [r.ref] : [];
    },
    open: () => { setOpen(true); },
    focusId: () => id,
    reset: () => { const r = box.querySelector<HTMLInputElement>('input[name="' + id + '-c"][value="self"]'); if (r) r.checked = true; n = null; drawChosen(); showChoice(); setOpen(false); },
  };
}
