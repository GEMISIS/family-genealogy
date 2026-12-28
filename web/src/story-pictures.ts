/* A picture for a story: one of the gallery, or a new one, which becomes a picture of the gallery in its own right.

   From the gallery: the pictures of the people in the story come first; words typed look through every picture by
   its caption, the people in it, its place and its year (`GET /api/pictures`, a page at a time). A new one: a file (or the phone's camera), sent as every
   picture is (story-api.ts `sendPicture`), with the details a picture of the gallery has, all optional and folded
   away. What it is until the story is saved is an upload of the writer's own (`upload:<id>`); saving makes it a
   picture (services/api/src/core/story-pictures.ts). */
import './ui.ts';
import { A, st, u } from './core.ts';
import { held } from './people-cache.ts';
import { api } from './store.ts';
import { learnPictures } from './story-needs.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import { personPicker } from './personfield.ts';
import { photoHints } from './photo-hints.ts';
import { placeField, placeWire } from './placefield.ts';
import type { PlaceControl } from './placefield.ts';
import { PICTURE_ACCEPT, pictureProblem, sendPicture } from './story-api.ts';
import type { PictureSending } from './story-api.ts';
import { openSheet, sheetOpen } from './story-sheet.ts';
import type { NewPicture } from './stories-api.ts';
import type { Wording } from './story-wording.ts';
import type { FormError } from './ui.ts';
import type { Media, StoreError } from './types.ts';

const esc = u.esc;
type Shown = Media & { place?: string };
const SHOWN = 24, CAPTION = 400;

/** What was chosen: its reference in the text, the caption to begin with, and for a new one what is known of it. */
export interface ChosenPicture { ref: string; caption: string; added?: NewPicture & { url: string } }

/* one page of the gallery, those of `first` first, with the names of the people in it */
interface Found { total: number; pictures: Shown[] }
function findPage(typed: string, first: readonly string[]): Promise<Found> {
  return api<Found>('GET', '/api/pictures?limit=' + SHOWN + (typed ? '&q=' + encodeURIComponent(typed) : '') + (first.length ? '&first=' + first.join(',') : '') + '&rev=' + (held.rev() || ''))
    .then((r) => A.need(r.pictures.flatMap((m) => m.people || [])).then(() => { learnPictures(r.pictures); return r; }));
}
/* how long the dialog waits for its pictures, to open with them already there */
const PATIENCE = 400;
let opening = false;

/** `people`: those whose pictures come first; `tagged`: who is in a new one to begin with. `alive`: false once the
    page it was opened from has gone. */
export function pictureSheet(o: { title: string; ok: string; people: readonly string[]; words: Wording; tagged?: readonly string[]; alive(): boolean; chosen(p: ChosenPicture): void; closed(): void }): void {
  if (opening) return;
  opening = true;
  const ours = new Set(o.people), first = o.people.filter((id) => /^[A-Za-z0-9_-]{1,80}$/.test(id)).slice(0, 100), who: string[] = [...(o.tagged || [])];
  let tab: 'gallery' | 'new' = 'gallery', chose = false, pick: Shown | null = null, url = '', kept = false, shownNow: Shown[] = [];
  let place: PlaceControl | null = null, sending: PictureSending | null = null, sent: { file: File; id: string } | null = null;
  const atFirst = findPage('', first), tagged = A.need(who).then(null, () => undefined);
  const gallery = '<div class="se-tab" id="se-p-gallery" role="tabpanel" aria-labelledby="se-t-gallery"><div class="field"><label for="se-find">Find a picture</label><input type="search" id="se-find" autocomplete="off" spellcheck="false" placeholder="A name, a place, or words of its caption"></div>' +
    '<p class="note" id="se-pics-l" role="status"></p><div class="se-pics" id="se-pics" role="group" aria-label="Pictures to choose from"></div></div>';
  const fresh = '<div class="se-tab" id="se-p-new" role="tabpanel" aria-labelledby="se-t-new"><p class="note">' + esc(o.words.newPicture) + '</p>' +
    '<div class="field"><label for="se-file">The picture</label><p class="hint" id="se-file-hint">A JPEG or PNG, up to 15 MB. On a phone you can take one now.</p><input type="file" id="se-file" accept="' + PICTURE_ACCEPT + '" aria-describedby="se-file-hint se-file-err"><p class="field-err" id="se-file-err" role="alert" hidden></p></div>' +
    '<img class="ple-preview" id="se-shown" alt="The picture you chose" hidden>' +
    '<details class="se-more"><summary>Add details (optional)</summary><div class="se-more-b">' +
    u.field({ id: 'se-cap', label: 'Caption', optional: true, textarea: true, rows: 2, hint: 'Who or what it shows.', attrs: ' maxlength="' + CAPTION + '"' }) +
    dateField('se-when', 'When it was taken', false, '', { sure: true }) + '<div class="photo-note" id="se-when-note" role="status"></div>' +
    '<div id="se-place-w">' + placeField('se-place', 'Where', { hint: 'The town is enough. Street addresses are not kept.' }) + '</div><div class="photo-note" id="se-place-note" role="status"></div>' +
    '<div class="se-who"><ul class="sto-write-people" id="se-who"></ul><div class="field" id="se-who-p"></div></div></div></details>' +
    '<div class="ple-progress" id="se-prog" hidden><progress id="se-bar" max="100" value="0" aria-label="Sending the picture"></progress><span id="se-said" role="status"></span></div></div>';
  const tabs = '<div class="sto-tabs se-tabs" role="tablist" aria-label="Where the picture comes from">' + ([['gallery', 'From the photos'], ['new', 'Add a new picture']] as const).map(([k, w]) => '<button type="button" role="tab" id="se-t-' + k + '" aria-controls="se-p-' + k + '">' + w + '</button>').join('') + '</div>';

  const sheet = (): void => { openSheet({
    title: o.title, ok: o.ok, wide: true, body: tabs + gallery + fresh,
    closed: () => { if (sending) sending.cancel(); if (url && !kept) URL.revokeObjectURL(url); o.closed(); },
    wire: (s) => {
      const find = u.el('se-find', HTMLInputElement), box = u.el('se-pics'), file = u.el('se-file', HTMLInputElement), shown = u.el('se-shown', HTMLImageElement), err = u.el('se-file-err');
      const show = (k: typeof tab): void => {
        tab = k;
        for (const x of ['gallery', 'new'] as const) { const on = x === k, t = u.el('se-t-' + x); t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; u.el('se-p-' + x).hidden = !on; }
        u.clearErrors(s.form);
      };
      /* only the answer to what is typed now is shown */
      let asked = 0;
      const draw = (from?: Promise<Found>): void => {
        const typed = from ? '' : find.value.trim(), mine = ++asked;
        (from || findPage(typed, first)).then((r) => {
          if (mine !== asked || !box.isConnected) return;
          shownNow = r.pictures;
          /* the first of them says whether any is of the people in it */
          const near = !!r.pictures[0] && (r.pictures[0].people || []).some((id) => ours.has(id));
          u.el('se-pics-l').textContent = !r.total ? (typed ? 'No picture matches that.' : 'There are no pictures yet. Add a new one.') : (typed ? r.total + (r.total === 1 ? ' picture' : ' pictures') : near ? 'Pictures of the people in this ' + o.words.it + ' first' : 'All the family’s pictures') + (r.total > r.pictures.length ? '. The first ' + r.pictures.length + ' are shown: type to find others.' : '.');
          box.innerHTML = r.pictures.map((m) => '<button type="button" class="se-pic" data-pic="' + esc(m.id) + '" aria-pressed="' + (!!pick && pick.id === m.id) + '"><span class="se-pic-i"><img src="' + esc(u.img(m)) + '" alt="" loading="lazy"></span><span class="se-pic-c">' + esc(m.caption || (m.people || []).map((id) => st.P[id]?.name).filter(Boolean).join(', ') || 'No caption') + '</span></button>').join('');
          /* a record with no pictures opens at adding one */
          if (!typed && !r.total && !chose) show('new');
        }, (e: StoreError) => { if (mine === asked && box.isConnected) u.el('se-pics-l').textContent = e.message || 'The pictures could not be read. Try again.'; });
      };
      s.dlg.querySelectorAll<HTMLElement>('[role="tab"]').forEach((t) => {
        t.addEventListener('click', () => { chose = true; show(t.id === 'se-t-new' ? 'new' : 'gallery'); });
        t.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); chose = true; show(tab === 'new' ? 'gallery' : 'new'); u.el('se-t-' + tab).focus(); } });
      });
      find.addEventListener('input', u.debounce(() => { draw(); }, 120));
      find.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
      box.addEventListener('click', (e) => {
        const b = u.hit<HTMLElement>(e, '[data-pic]');
        if (!b) return;
        pick = shownNow.find((m) => m.id === b.dataset.pic) || null;
        box.querySelectorAll('[data-pic]').forEach((x) => { x.setAttribute('aria-pressed', String(x === b)); });
      });
      place = placeWire('se-place');
      dateWire('se-when');
      const hints = photoHints({ when: 'se-when', whenNote: 'se-when-note', place, placeBox: 'se-place-w', placeNote: 'se-place-note' });
      file.addEventListener('change', () => {
        const f = file.files && file.files[0], problem = f ? pictureProblem(f) : '';
        if (url) { URL.revokeObjectURL(url); url = ''; }
        err.textContent = problem; err.hidden = !problem;
        if (problem) file.setAttribute('aria-invalid', 'true'); else file.removeAttribute('aria-invalid');
        shown.hidden = !f || !!problem;
        if (!f || problem) return;
        url = URL.createObjectURL(f); shown.src = url;
        hints.chosen(f, () => !!file.files && file.files[0] === f && file.isConnected);
      });
      const list = u.el('se-who');
      const people = (): void => { list.innerHTML = who.map((id, i) => { const p = st.P[id]; return p ? '<li>' + u.avatar(p) + '<span>' + esc(p.name) + '</span><button type="button" class="btn quiet small" data-rm="' + i + '">Remove<span class="sr"> ' + esc(p.name) + '</span></button></li>' : ''; }).join(''); };
      const pk = personPicker(u.el('se-who-p'), { id: 'se-who-i', label: 'Who is in it', optional: true, onChange: (p) => { if (p && who.indexOf(p.id) < 0 && who.length < 30) { who.push(p.id); A.need([p.id]).then(() => { if (list.isConnected) people(); }, () => undefined); } pk.set(null); pk.input.focus(); } });
      list.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '[data-rm]'); if (b) { who.splice(Number(b.dataset.rm), 1); people(); pk.input.focus(); } });
      tagged.then(() => { if (list.isConnected) people(); });
      show(tab);
      draw(atFirst);
      if (tab === 'gallery' && window.matchMedia('(pointer: fine)').matches) find.focus();
    },
    submit: (s) => {
      if (tab === 'gallery') {
        if (!pick) { u.showErrors(s.form, [{ id: 'se-find', msg: 'Choose a picture first: press the one you want.' }]); return; }
        const m = pick;
        s.close();
        o.chosen({ ref: 'picture:' + m.id, caption: m.caption || '' });
        return;
      }
      const errs: FormError[] = [], input = u.el('se-file', HTMLInputElement), f = input.files && input.files[0], problem = f ? pictureProblem(f) : 'Choose a picture.';
      if (problem) errs.push({ id: 'se-file', msg: problem });
      const caption = u.val('se-cap').replace(/\s+/g, ' ');
      if (/[<>]/.test(caption)) errs.push({ id: 'se-cap', msg: 'Plain text only: leave out < and >.' });
      const date = dateControl('se-when').check(errs, { what: 'the date' }), at = (place as PlaceControl).check(errs, { what: 'the place' });
      if (errs.some((e) => e.id !== 'se-file')) s.dlg.querySelector<HTMLDetailsElement>('.se-more')!.open = true;
      if (u.showErrors(s.form, errs) || !f) return;
      const free = s.lock('Adding…'), bar = u.el('se-bar', HTMLProgressElement), said = u.el('se-said');
      u.el('se-prog').hidden = false;
      said.textContent = 'Sending the picture…';
      /* one that is stored already is not sent again */
      const id = sent && sent.file === f ? Promise.resolve(sent.id) : (sending = sendPicture(f, (part) => { bar.value = Math.round(part * 100); })).done;
      id.then((uploadId) => {
        sending = null; sent = { file: f, id: uploadId }; kept = true;
        const added: NewPicture & { url: string } = { uploadId, url, ...(caption ? { caption } : {}), ...(date ? { date } : {}), ...(at.text ? { place: at.cc ? { name: at.text, cc: at.cc, ...(at.rg ? { rg: at.rg } : {}) } : at.text } : {}), ...(who.length || o.tagged ? { people: [...who] } : {}) };
        free();
        s.close();
        o.chosen({ ref: 'upload:' + uploadId, caption, added });
      }, (e: StoreError) => {
        sending = null;
        free();
        if (!s.dlg.isConnected) return;
        u.el('se-prog').hidden = true;
        u.showErrors(s.form, [{ id: 'se-file', msg: e.message || 'The picture could not be sent. Try again.' }]);
      });
    },
  }); };
  Promise.race([Promise.all([atFirst, tagged]).then(null, () => undefined), new Promise<void>((done) => { setTimeout(done, PATIENCE); })]).then(() => { opening = false; if (o.alive() && !sheetOpen()) sheet(); });
}
