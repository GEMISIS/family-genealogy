/* A picture for a story: one of the gallery, or a new one, which becomes a picture of the gallery in its own right.

   From the gallery: the pictures of the people in the story come first; words typed look through every picture by
   its caption, the people in it, its place and its year. A new one: a file (or the phone's camera), sent as every
   picture is (story-api.ts `sendPicture`), with the details a picture of the gallery has, all optional and folded
   away. What it is until the story is saved is an upload of the writer's own (`upload:<id>`); saving makes it a
   picture (services/api/src/core/story-pictures.ts). */
import './ui.ts';
import { st, u } from './core.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import { personPicker } from './personfield.ts';
import { photoHints } from './photo-hints.ts';
import { placeField, placeWire } from './placefield.ts';
import type { PlaceControl } from './placefield.ts';
import { PICTURE_ACCEPT, pictureProblem, sendPicture } from './story-api.ts';
import type { PictureSending } from './story-api.ts';
import { openSheet } from './story-sheet.ts';
import type { NewPicture } from './stories-api.ts';
import type { Wording } from './story-wording.ts';
import type { FormError } from './ui.ts';
import type { LightPerson, Media, StoreError } from './types.ts';

const esc = u.esc;
type Shown = Media & { place?: string };
const SHOWN = 24, CAPTION = 400;

/** What was chosen: its reference in the text, the caption to begin with, and for a new one what is known of it. */
export interface ChosenPicture { ref: string; caption: string; added?: NewPicture & { url: string } }

const words = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const says = (m: Shown): string => words([m.caption || '', ...(m.people || []).map((id) => st.P[id]?.name || ''), m.place || '', String(m.year || '')].join(' '));

/** The pictures that match, those of `people` first. */
export function findPictures(all: readonly Shown[], people: readonly string[], typed: string): Shown[] {
  const want = words(typed).split(/\s+/).filter(Boolean), ours = new Set(people);
  const list = all.filter((m) => !m.hidden && want.every((w) => says(m).includes(w)));
  const near = (m: Shown): number => (m.people || []).filter((id) => ours.has(id)).length;
  return list.map((m, i) => ({ m, i, n: near(m) })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.m);
}

/** `people`: those whose pictures come first; `tagged`: who is in a new one to begin with. */
export function pictureSheet(o: { title: string; ok: string; people: readonly string[]; words: Wording; tagged?: readonly string[]; chosen(p: ChosenPicture): void; closed(): void }): void {
  const all: Shown[] = st.media, ours = new Set(o.people), who: LightPerson[] = (o.tagged || []).flatMap((id) => st.P[id] || []);
  let tab: 'gallery' | 'new' = all.some((m) => !m.hidden) ? 'gallery' : 'new', pick: Shown | null = null, url = '', kept = false;
  let place: PlaceControl | null = null, sending: PictureSending | null = null, sent: { file: File; id: string } | null = null;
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

  openSheet({
    title: o.title, ok: o.ok, wide: true, body: tabs + gallery + fresh,
    closed: () => { if (sending) sending.cancel(); if (url && !kept) URL.revokeObjectURL(url); o.closed(); },
    wire: (s) => {
      const find = u.el('se-find', HTMLInputElement), box = u.el('se-pics'), file = u.el('se-file', HTMLInputElement), shown = u.el('se-shown', HTMLImageElement), err = u.el('se-file-err');
      const show = (k: typeof tab): void => {
        tab = k;
        for (const x of ['gallery', 'new'] as const) { const on = x === k, t = u.el('se-t-' + x); t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; u.el('se-p-' + x).hidden = !on; }
        u.clearErrors(s.form);
      };
      const draw = (): void => {
        const typed = find.value.trim(), hits = findPictures(all, o.people, typed), near = hits.filter((m) => (m.people || []).some((id) => ours.has(id))).length;
        u.el('se-pics-l').textContent = !hits.length ? (typed ? 'No picture matches that.' : 'There are no pictures yet. Add a new one.') : (typed ? hits.length + (hits.length === 1 ? ' picture' : ' pictures') : near ? 'Pictures of the people in this ' + o.words.it + ' first' : 'All the family’s pictures') + (hits.length > SHOWN ? '. The first ' + SHOWN + ' are shown: type to find others.' : '.');
        box.innerHTML = hits.slice(0, SHOWN).map((m) => '<button type="button" class="se-pic" data-pic="' + esc(m.id) + '" aria-pressed="' + (pick === m) + '"><span class="se-pic-i"><img src="' + esc(u.img(m)) + '" alt="" loading="lazy"></span><span class="se-pic-c">' + esc(m.caption || (m.people || []).map((id) => st.P[id]?.name).filter(Boolean).join(', ') || 'No caption') + '</span></button>').join('');
      };
      s.dlg.querySelectorAll<HTMLElement>('[role="tab"]').forEach((t) => {
        t.addEventListener('click', () => { show(t.id === 'se-t-new' ? 'new' : 'gallery'); });
        t.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(tab === 'new' ? 'gallery' : 'new'); u.el('se-t-' + tab).focus(); } });
      });
      find.addEventListener('input', u.debounce(draw, 120));
      find.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
      box.addEventListener('click', (e) => {
        const b = u.hit<HTMLElement>(e, '[data-pic]');
        if (!b) return;
        pick = all.find((m) => m.id === b.dataset.pic) || null;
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
      const people = (): void => { list.innerHTML = who.map((p, i) => '<li>' + u.avatar(p) + '<span>' + esc(p.name) + '</span><button type="button" class="btn quiet small" data-rm="' + i + '">Remove<span class="sr"> ' + esc(p.name) + '</span></button></li>').join(''); };
      const pk = personPicker(u.el('se-who-p'), { id: 'se-who-i', label: 'Who is in it', optional: true, onChange: (p) => { const q = p ? st.P[p.id] : undefined; if (q && who.indexOf(q) < 0 && who.length < 30) { who.push(q); people(); } pk.set(null); pk.input.focus(); } });
      list.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '[data-rm]'); if (b) { who.splice(Number(b.dataset.rm), 1); people(); pk.input.focus(); } });
      people();
      show(tab);
      draw();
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
        const added: NewPicture & { url: string } = { uploadId, url, ...(caption ? { caption } : {}), ...(date ? { date } : {}), ...(at.text ? { place: at.cc ? { name: at.text, cc: at.cc, ...(at.rg ? { rg: at.rg } : {}) } : at.text } : {}), ...(who.length || o.tagged ? { people: who.map((p) => p.id) } : {}) };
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
  });
}
