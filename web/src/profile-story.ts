/* The life story of a page in edit mode: one section, one pencil ("Edit the life story"), and in the dialog all
   edits share, the editor (richtext.ts, loaded when first opened), who it goes to, "How do you know?", Save,
   Cancel and Remove. Nothing is sent when nothing changed; all of it waits while the request is on its way; and
   when the story changed elsewhere meanwhile, nothing typed is lost.

   It is there only where the server's answer has `texts.narrative` (profile-edit.ts asks `served`); else the
   page has its summary and paragraphs, edited as before.

     POST /api/people/{id}/profile/changes  {op: {op: 'fields', fields: {narrative}, was: {narrative}}, sources} */
import './ui.ts';
import { u } from './core.ts';
import { nav } from './nav.ts';
import { reloadIfUpdated } from './fresh.ts';
import { profileApi } from './profile-api.ts';
import { approvalWords, attributionWords, sentWords } from './profile-core.ts';
import type { Field, ProfileChange, ProfileEdit, SourceRef } from './profile-core.ts';
import { sourceWire } from './sourcefield.ts';
import type { SourceControl } from './sourcefield.ts';
import { NARRATIVE_MAX, canonical, parse, renderDoc } from './md.ts';
import type { RichEditor } from './richtext.ts';
import type { FormError } from './ui.ts';
import type { StoreError } from './types.ts';

const esc = u.esc;

/** What the story's editing needs of the page's editor (profile-edit.ts). */
export interface StoryHost {
  id: string;
  profile(): ProfileEdit | null;
  take(p: ProfileEdit): void;
  admin(): boolean;
  own(): boolean;
  first(): string;
  alive(): boolean;
  /** puts the block's one pencil on it */
  pencil(): void;
  /** the shared dialog, opened for the story */
  show(title: string, html: string): void;
  /** the form as it stands is as saved: leaving it asks nothing */
  arm(form: HTMLFormElement): void;
  /** "How do you know?", as this reader is asked it */
  source(): string;
  /** Cancel: the dialog closes, asking first when something would be lost */
  leave(): void;
  close(said?: string): void;
  /** after a change: the page drawn again where it stands, the dialog closed, `said` on the bar */
  redraw(said: string): void;
  /** it changed elsewhere: the page is drawn again when the dialog closes */
  stale(): void;
  /** while the request is on its way nothing in the dialog changes and it cannot be left (hold.ts) */
  lock(btn: HTMLElement, words: string): void;
  unlock(): void;
}

type Editor = typeof import('./richtext.ts');
let lib: Editor | null = null;

const WHY = ['Entered by mistake', 'Duplicate', 'Not about this person'];
const form = (inner: string): string => '<form class="form pe-form" id="pe-form" novalidate>' + u.formTop() + inner + '</form>';
/* outside the form, so that Save stays in sight however long the story is */
const actions = (save: string, more = '', danger = false): string => '<div class="pe-actions"><button type="submit" form="pe-form" class="btn' + (danger ? ' danger' : '') + '" id="pe-save">' + save + '</button><button type="button" class="btn quiet" id="pe-cancel">Cancel</button>' + more + '</div>';

export function storyEditing(host: StoryHost): { served(): boolean; canAdd(): boolean; decorate(): void; click(b: HTMLElement): void } {
  const field = (): Field<string | null> | null => {
    const t = host.profile()?.texts, f: unknown = t ? Reflect.get(t, 'narrative') : null;
    return f && typeof f === 'object' ? (f as Field<string | null>) : null;
  };
  const editable = (): boolean => { const f = field(); return !!f && f.editable !== false && !f.hidden; };
  const yourPage = (): string => (host.own() ? 'your page' : 'the page');

  /** What will happen to the change, in one line (the server's `onChange`). */
  function whatWillHappen(): string {
    const P = host.profile(), f = field();
    if (!P || !f) return '';
    if (host.admin()) return 'Shows straight away. It is kept in the change log.';
    if (f.onChange === 'at-once') return 'Shows straight away.';
    if (host.own() || P.can.outcome === 'at-once') return 'An administrator checks this change before it shows.';
    return 'This is a suggestion. ' + approvalWords(P.can, host.first()).replace(/ to each change(.*)\./, ' to it.').replace('checks each change', 'checks it') + (f.alsoAdmin ? ' An administrator checks it too.' : '');
  }
  function head(): string {
    const P = host.profile(), f = field();
    const att = f ? attributionWords(f.attribution, (iso) => u.date(iso)) : '';
    const mine = !!P && P.pending.some((c) => c.by.mine && c.op.op === 'fields' && 'narrative' in c.op.fields);
    return '<p class="pe-what">' + esc(whatWillHappen()) + '</p>' + (att ? '<p class="pe-attr">' + esc(att) + '</p>' : '') +
      (mine ? '<p class="note">A change you sent is still waiting. This is what the page reads now.</p>' : '');
  }

  /* What the dialog holds goes when its contents are replaced or it closes. */
  function whenGone(el: HTMLElement, then: () => void): void {
    const body = u.el('pe-dlg-b');
    const m = new MutationObserver(() => {
      if (el.isConnected) return;
      m.disconnect();
      then();
    });
    m.observe(body, { childList: true });
  }

  /* ---------- the change ---------- */
  interface Open { was: string | null; ed: RichEditor | null; src: SourceControl | null; form: HTMLFormElement }

  function send(o: Open, value: string | null, sources: SourceRef[], note: string): void {
    const btn = u.el('pe-save', HTMLButtonElement);
    host.lock(btn, value === null ? 'Removing…' : 'Saving…');
    /* `narrative` is a field of the change like any other; FieldsIn names it */
    const change: ProfileChange = { op: { op: 'fields', fields: { narrative: value }, was: { narrative: o.was } }, sources, ...(note ? { note } : {}) };
    profileApi.send(host.id, change).then((r) => {
      if (r.applied && r.profile) host.take(r.profile);
      const said = !r.applied ? sentWords((host.profile() as ProfileEdit).can) : value === null ? 'Removed.' : 'Saved.';
      /* what waits is read afresh: the answer does not carry the page */
      return (r.applied ? Promise.resolve() : profileApi.get(host.id).then((p) => { host.take(p); }, () => undefined)).then(() => {
        /* the dialog stays locked until the page behind it says the same */
        if (host.alive()) host.redraw(said);
      });
    }, (e: StoreError) => {
      if (!host.alive() || !o.form.isConnected) return;
      host.unlock();
      refused(o, e);
    });
  }

  function refused(o: Open, e: StoreError): void {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (e.code === 'changed_since') { movedOn(o, e); return; }
    let at = '';
    if ((e.code === 'source_required' || e.code === 'invalid_source') && o.src) { o.src.open(); at = o.src.focusId(); }
    u.showErrors(o.form, [{ id: at, msg: e.message || 'That could not be saved. Try again.' }]);
  }

  /* "It has changed since": what the page reads now; their own words to copy, or to carry on from the new ones */
  function movedOn(o: Open, e: StoreError): void {
    const said = (e.body as { now?: { narrative?: unknown } } | undefined)?.now?.narrative;
    profileApi.get(host.id).then((p) => { host.take(p); }, () => undefined).then(() => {
      if (!host.alive() || !o.form.isConnected) return;
      host.stale();
      const now = typeof said === 'string' || said === null ? said : field()?.value ?? null;
      const box = u.el('rt-moved'), save = u.el('pe-save', HTMLButtonElement), ed = o.ed;
      const doc = parse(now || '');
      box.innerHTML = '<p><b>The life story was changed somewhere else while you had it open, so yours is not saved.</b> This is what the page reads now:</p>' +
        '<div class="rt-now p-story" tabindex="0">' + (doc.length ? renderDoc(doc) : '<p><i>Nothing: it was taken away.</i></p>') + '</div>' +
        '<div class="cc-acts">' + (ed ? '<button type="button" class="btn" data-moved="copy">Copy my text</button>' : '') +
        '<button type="button" class="btn quiet" data-moved="on">' + (ed ? 'Carry on from the new one' : 'Remove this one all the same') + '</button></div><p class="rt-moved-said" role="status"></p>';
      box.hidden = false;
      save.disabled = true;
      const tell = (words: string): void => { const s = box.querySelector('.rt-moved-said'); if (s) s.textContent = words; };
      box.onclick = (ev) => {
        const b = u.hit<HTMLElement>(ev, '[data-moved]');
        if (!b) return;
        if (b.dataset.moved === 'copy' && ed) { copy(ed.value()).then(() => { tell('Copied. Paste it wherever you like.'); }, () => { tell('It could not be copied. Select your text below and copy it.'); }); return; }
        o.was = now;
        save.disabled = false;
        if (ed) {
          ed.base(now || '');
          ed.replace(now || '');
          u.el('pe-story-v', HTMLInputElement).value = ed.value();
          host.arm(o.form);
          box.innerHTML = '<p role="status">This is now what the page reads. Undo brings your own text back.</p>';
          ed.focus();
        } else { box.hidden = true; save.focus(); }
      };
      box.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'nearest' });
    });
  }

  /* to paste back with its looks where that can be, else the words alone */
  function copy(md: string): Promise<void> {
    const html = renderDoc(parse(md)), holder = document.createElement('div');
    holder.innerHTML = html.replace(/<\/(p|h2|li|blockquote)>/g, '$&\n\n');
    const text = (holder.textContent || '').trim(), c = navigator.clipboard;
    if (!c) return Promise.reject(new Error('no clipboard'));
    if (typeof ClipboardItem === 'function' && c.write) return c.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]).catch(() => c.writeText(text));
    return c.writeText(text);
  }

  /* ---------- the dialog ---------- */
  /** `draft`: words not yet saved, to go on with (after "Remove…" was thought better of). */
  function begin(draft?: string): void {
    const f = field();
    if (!f || !editable()) return;
    const o: Open = { was: f.value, ed: null, src: null, form: null as unknown as HTMLFormElement };
    const remove = f.removable && !!f.value ? '<button type="button" class="btn quiet pe-rm" data-story="remove">Remove…</button>' : '';
    host.show('The life story', head() + '<div class="rt" id="rt-box"><p class="rt-wait" role="status">Opening the editor…</p></div>' +
      form('<input type="hidden" id="pe-story-v"><div class="rt-moved" id="rt-moved" tabindex="-1" role="group" aria-label="It has changed since" hidden></div>' + host.source()) + actions('Save', remove));
    const dlg = u.el('pe-dlg'), box = u.el('rt-box'), kept = u.el('pe-story-v', HTMLInputElement), save = u.el('pe-save', HTMLButtonElement);
    o.form = u.el('pe-form', HTMLFormElement);
    o.src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    dlg.classList.add('rt-dlg');
    host.arm(o.form);
    save.disabled = true;
    whenGone(box, () => {
      if (o.ed) o.ed.destroy();
      if (!dlg.querySelector('#rt-box')) dlg.classList.remove('rt-dlg');
    });
    u.el('pe-cancel').addEventListener('click', () => { host.leave(); });
    /* "Remove…" from here keeps what was typed, should they think better of it */
    dlg.querySelector('[data-story="remove"]')?.addEventListener('click', () => { leftOff = o.ed && o.ed.value() !== (o.was || '') ? o.ed.value() : undefined; });
    o.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const ed = o.ed;
      if (!ed || save.disabled || !ed.settle()) return;
      const md = ed.value(), errs: FormError[] = [];
      /* a story left as it was reads back exactly as saved: nothing is sent */
      if (md === (o.was || '') || canonical(md) === canonical(o.was)) { host.close('Nothing had changed.'); return; }
      if (!md) errs.push({ id: '', msg: 'To take the life story away, choose “Remove…”.' });
      else if (md.length > NARRATIVE_MAX) errs.push({ id: '', msg: 'At most ' + NARRATIVE_MAX.toLocaleString('en-US') + ' characters: this has ' + md.length.toLocaleString('en-US') + '.' });
      const sources = o.src ? o.src.check(errs) : [];
      if (u.showErrors(o.form, errs)) return;
      send(o, md || null, sources, '');
    });
    (lib ? Promise.resolve(lib) : import('./richtext.ts')).then((m) => {
      lib = m;
      if (!box.isConnected) return;
      o.ed = m.mountRichText(box, { value: o.was || '', label: 'The life story', onChange: (md) => { kept.value = md; } });
      kept.value = o.ed.value();
      host.arm(o.form);
      if (draft !== undefined) { o.ed.replace(draft); }
      save.disabled = false;
      if (window.matchMedia('(pointer: fine)').matches) o.ed.focus();
    }, () => {
      reloadIfUpdated();
      if (box.isConnected) box.innerHTML = '<p class="field-err" role="alert">The editor could not be opened. Close this and try again.</p>';
    });
  }
  let leftOff: string | undefined;

  /* taking it all away: its own question, with how they know (an administrator: why, if they like) */
  function confirmRemove(): void {
    const f = field();
    if (!f) return;
    const draft = leftOff, admin = host.admin();
    leftOff = undefined;
    const why = '<div class="field"><label for="pe-why">Why? <span class="opt">(optional)</span></label><div class="pv-chips pe-why-chips" role="group" aria-label="Reasons to choose from">' + WHY.map((w) => '<button type="button" class="pv-chip" data-why="' + esc(w) + '">' + esc(w) + '</button>').join('') + '</div><input type="text" id="pe-why" maxlength="300" autocomplete="off" aria-describedby="pe-why-err" placeholder="Or say why in a few words"><p class="field-err" id="pe-why-err" hidden></p></div>';
    host.show('Remove the life story?', '<p class="pe-what">' + esc(whatWillHappen()) + '</p>' +
      form('<p class="pe-q">Remove the whole life story from ' + yourPage() + '?</p><div class="rt-moved" id="rt-moved" tabindex="-1" role="group" aria-label="It has changed since" hidden></div>' + (admin ? why : host.source())) + actions('Remove', '', true));
    const o: Open = { was: f.value, ed: null, src: null, form: u.el('pe-form', HTMLFormElement) };
    o.src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    host.arm(o.form);
    u.el('pe-cancel').addEventListener('click', () => { if (draft === undefined) host.leave(); else begin(draft); });
    o.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const errs: FormError[] = [], note = admin ? u.val('pe-why') : '';
      if (/[<>]/.test(note)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
      else if (note && note.length < 3) errs.push({ id: 'pe-why', msg: 'Say in a few words why (3 to 300 characters), or leave it empty.' });
      const sources = o.src ? o.src.check(errs) : [];
      if (u.showErrors(o.form, errs)) return;
      send(o, null, sources, note);
    });
  }

  return {
    served: () => !!field(),
    canAdd: () => editable() && !field()?.value,
    decorate: () => { if (editable() && field()?.value) host.pencil(); },
    click: (b) => { if (b.dataset.story === 'remove') confirmRemove(); else begin(); },
  };
}
