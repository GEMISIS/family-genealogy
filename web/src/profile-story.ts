/* The life story of a page in edit mode: one section, one pencil ("Edit the life story"), and in the dialog all
   edits share, the writing desk of a story (story-desk.ts, whose editor is loaded when first opened) with all its
   tools and the live list of its sources, who it goes to, "How do you know?", Save, Cancel and Remove. Nothing is
   sent when nothing changed; all of it waits while the request is on its way; and when the story changed elsewhere
   meanwhile, nothing typed is lost.

   "How do you know?" and the sources in the text are one question: once the text cites a source it did not cite
   before, that is the answer, and the question gives way to a line that says so. A new picture is an administrator's
   to look at first, whoever else answers for the page: a member's change that brings one says so beside Save before
   it is sent.

   It is there only where the server's answer has `texts.narrative` (profile-edit.ts asks `served`); else the
   page has its summary and paragraphs, edited as before. What is sent is life-md.ts `lifeStoryChange`. */
import './ui.ts';
import { u } from './core.ts';
import { pictureOf } from './photos-api.ts';
import { needDrawing } from './story-needs.ts';
import { nav } from './nav.ts';
import { reloadIfUpdated } from './fresh.ts';
import { profileApi } from './profile-api.ts';
import { approvalWords, attributionWords, namesAnd, sentWords } from './profile-core.ts';
import { pictureRule } from './profile-life-core.ts';
import type { ChangeView, Field, ProfileChange, ProfileEdit, SourceRef } from './profile-core.ts';
import { sourceWire } from './sourcefield.ts';
import type { SourceControl } from './sourcefield.ts';
import { NARRATIVE_MAX, lifeStoryChange, lifeStoryTrouble, newPictures, newlyCited, renderLife, sameStory } from './life-md.ts';
import { refsIn, storyDesk } from './story-desk.ts';
import type { Desk } from './story-desk.ts';
import { lifeWording } from './story-wording.ts';
import { parseStory, storyRefs } from './story-md.ts';
import { sideHooks } from './story-review.ts';
import { leaveSheet } from './story-sheet.ts';
import { citedSources } from './story-sources.ts';
import type { DraftSource } from './story-sources.ts';
import type { NewPicture } from './stories-api.ts';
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
  /** after a change: the page drawn again where it stands, the dialog closed, `said` on the bar; `pictures`: the
      gallery has new ones, and is read again first */
  redraw(said: string, pictures: boolean): void;
  /** it changed elsewhere: the page is drawn again when the dialog closes */
  stale(): void;
  /** while the request is on its way nothing in the dialog changes and it cannot be left (hold.ts) */
  lock(btn: HTMLElement, words: string): void;
  unlock(): void;
  /** said for a screen reader, in the dialog */
  say(words: string): void;
}

const WHY = ['Entered by mistake', 'Duplicate', 'Not about this person'];
const form = (inner: string): string => '<form class="form pe-form" id="pe-form" novalidate>' + u.formTop() + inner + '</form>';
/* outside the form, so that Save stays in sight however long the story is */
const actions = (save: string, more = '', danger = false): string => '<div class="pe-actions"><p class="ls-waits" id="pe-waits-p" role="status" hidden></p><button type="submit" form="pe-form" class="btn' + (danger ? ' danger' : '') + '" id="pe-save">' + save + '</button><button type="button" class="btn quiet" id="pe-cancel">Cancel</button>' + more + '</div>';
const MOVED = '<div class="rt-moved" id="rt-moved" tabindex="-1" role="group" aria-label="It has changed since" hidden></div>';

/* who is asked to agree to a change that waits, by their first names ('' when nobody but an administrator) */
const whoAnswers = (c: ChangeView): string => (c.needs === 'admin' ? '' : namesAnd(c.waitingOn.map((p) => p.name.split(' ')[0])));

/** Words not yet saved, to go on with, and what came with them. */
interface Draft { md: string; fresh: DraftSource[]; pictures: NewPicture[] }

export function storyEditing(host: StoryHost): { served(): boolean; canAdd(): boolean; decorate(): void; click(b: HTMLElement): void } {
  const field = (): Field<string | null> | null => {
    const t = host.profile()?.texts, f: unknown = t ? Reflect.get(t, 'narrative') : null;
    return f && typeof f === 'object' ? (f as Field<string | null>) : null;
  };
  const editable = (): boolean => { const f = field(); return !!f && f.editable !== false && !f.hidden; };
  const yourPage = (): string => (host.own() ? 'your page' : 'the page');

  /** What will happen to the change, in one line (the server's `onChange`). `picture`: it brings a new one, which an
      administrator looks at, whoever else answers for the page. */
  function whatWillHappen(picture = false): string {
    const P = host.profile(), f = field();
    if (!P || !f) return '';
    if (host.admin()) return 'Shows straight away. It is kept in the change log.';
    const asks = !host.own() && P.can.outcome !== 'at-once' && f.onChange !== 'at-once', others = asks && !!P.can.approval && P.can.approval.needs !== 'admin';
    if (P.can.direct) return picture && (pictureRule(P)?.onChange ?? 'at-once') !== 'at-once' ? 'It brings a new picture, and ' + host.first() + ' has an account here: all of it shows once ' + host.first() + ' or an administrator agrees.' : 'Shows straight away. It is kept in the change log.';
    if (picture && !others) return 'An administrator checks this change before it shows, because it brings a new picture.';
    if (f.onChange === 'at-once') return 'Shows straight away.';
    if (!asks) return 'An administrator checks this change before it shows.';
    return 'This is a suggestion. ' + approvalWords(P.can, host.first()).replace(/ to each change(.*)\./, ' to it.').replace('checks each change', 'checks it') + (picture ? ' An administrator checks the new picture before any of it shows.' : f.alsoAdmin ? ' An administrator checks it too.' : '');
  }
  function head(): string {
    const P = host.profile(), f = field();
    const att = f ? attributionWords(f.attribution, (iso) => u.date(iso)) : '';
    const mine = !!P && P.pending.some((c) => c.by.mine && c.op.op === 'fields' && 'narrative' in c.op.fields);
    return '<p class="pe-what" id="pe-what">' + esc(whatWillHappen()) + '</p>' + (att ? '<p class="pe-attr">' + esc(att) + '</p>' : '') +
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
  interface Open { was: string | null; ed: RichEditor | null; desk: Desk | null; src: SourceControl | null; form: HTMLFormElement }

  function send(o: Open, change: ProfileChange): void {
    const btn = u.el('pe-save', HTMLButtonElement), gone = change.op.op === 'fields' && !change.op.fields.narrative, pictures = !!change.pictures;
    host.lock(btn, gone ? 'Removing…' : pictures && !host.admin() ? 'Sending…' : 'Saving…');
    profileApi.send(host.id, change).then((r) => {
      if (r.applied && r.profile) host.take(r.profile);
      const said = !r.applied ? (pictures ? 'Sent. ' + (whoAnswers(r.change) ? whoAnswers(r.change) + ' will be asked to agree to it, and an administrator checks the new picture.' : 'An administrator will check it, and the new picture.') : sentWords((host.profile() as ProfileEdit).can)) : gone ? 'Removed.' : 'Saved.';
      /* what waits is read afresh: the answer does not carry the page */
      return (r.applied ? Promise.resolve() : profileApi.get(host.id).then((p) => { host.take(p); }, () => undefined)).then(() => {
        /* the dialog stays locked until the page behind it says the same */
        if (host.alive()) host.redraw(said, r.applied && pictures);
      });
    }, (e: StoreError) => {
      if (!host.alive() || !o.form.isConnected) return;
      host.unlock();
      refused(o, e, change);
    });
  }

  function refused(o: Open, e: StoreError, sent: ProfileChange): void {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (e.code === 'changed_since') { movedOn(o, e); return; }
    const t = lifeStoryTrouble(e, sent);
    /* the question may have given way to the sources in the text: it is there again when it is what is wrong */
    if (t.at === 'source' && o.src) { asked(true); o.src.open(); }
    u.showErrors(o.form, [{ id: t.at === 'source' && o.src ? o.src.focusId() : t.at === 'list' && u.$('pe-srcs') ? 'pe-srcs' : '', msg: t.msg }]);
  }

  /* "It has changed since": what the page reads now; their own words to copy, or to carry on from the new ones */
  function movedOn(o: Open, e: StoreError): void {
    const said = (e.body as { now?: { narrative?: unknown } } | undefined)?.now?.narrative;
    /* what it reads now, with the people and pictures it names */
    const reads = (): string | null => (typeof said === 'string' || said === null ? said : field()?.value ?? null);
    profileApi.get(host.id).then((p) => { host.take(p); }, () => undefined)
      .then(() => needDrawing([reads()], { pictures: host.profile()?.lifeStory?.refs.media }).then(null, () => undefined)).then(() => {
      if (!host.alive() || !o.form.isConnected) return;
      host.stale();
      const now = reads();
      const box = u.el('rt-moved'), save = u.el('pe-save', HTMLButtonElement), { ed, desk } = o, doc = parseStory(now || '');
      box.innerHTML = '<p><b>The life story was changed somewhere else while you had it open, so yours is not saved.</b> This is what the page reads now:</p>' +
        '<div class="rt-now p-story" tabindex="0">' + (doc.length ? renderLife(doc, sideHooks(citedSources(doc), (m) => (desk ? desk.book.title(m) : ''), pictureOf)) : '<p><i>Nothing: it was taken away.</i></p>') + '</div>' +
        '<div class="cc-acts">' + (ed ? '<button type="button" class="btn" data-moved="copy">Copy my text</button>' : '') +
        '<button type="button" class="btn quiet" data-moved="on">' + (ed ? 'Carry on from the new one' : 'Remove this one all the same') + '</button></div><p class="rt-moved-said" role="status"></p>';
      box.hidden = false;
      save.disabled = true;
      const tell = (words: string): void => { const s = box.querySelector('.rt-moved-said'); if (s) s.textContent = words; };
      box.onclick = (ev) => {
        const b = u.hit<HTMLElement>(ev, '[data-moved]');
        if (!b) return;
        if (b.dataset.moved === 'copy' && desk) { copy(desk.copy()).then(() => { tell('Copied. Paste it wherever you like.'); }, () => { tell('It could not be copied. Select your text above and copy it.'); }); return; }
        o.was = now;
        save.disabled = false;
        if (ed) {
          ed.base(now || '');
          ed.replace(now || '');
          keep(o);
          host.arm(o.form);
          box.innerHTML = '<p role="status">This is now what the page reads. Undo brings your own text back.</p>';
          ed.focus();
        } else { box.hidden = true; save.focus(); }
      };
      box.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'nearest' });
    });
  }

  /* to paste back as it was in this editor, with its looks where that can be, else the words alone */
  function copy(x: { html: string; text: string }): Promise<void> {
    const c = navigator.clipboard;
    if (!c) return Promise.reject(new Error('no clipboard'));
    if (typeof ClipboardItem === 'function' && c.write) return c.write([new ClipboardItem({ 'text/html': new Blob([x.html], { type: 'text/html' }), 'text/plain': new Blob([x.text], { type: 'text/plain' }) })]).catch(() => c.writeText(x.text));
    return c.writeText(x.text);
  }

  /* ---------- what the text says of itself, as it is written ---------- */
  /* what leaving would lose is in the form (profile-edit.ts compares it): the text, and what was typed of its new sources */
  function keep(o: Open): void { if (o.desk) u.el('pe-story-v', HTMLInputElement).value = JSON.stringify([o.desk.markdown(), o.desk.book.fresh()]); }
  /* "How do you know?" is asked until the text answers it */
  function asked(on: boolean): void { u.el('pe-how').hidden = !on; u.el('pe-how-told').hidden = on; }
  function follow(o: Open): void {
    const desk = o.desk as Desk, md = desk.markdown(), come = newlyCited(o.was, md), brings = !host.admin() && newPictures(md).length > 0;
    keep(o);
    u.el('pe-how-told').innerHTML = come.length ? '<p class="ls-told-l">How do you know?</p><p>' + (come.length === 1 ? 'The source you put in the text says it: ' : 'The sources you put in the text say it: ') + come.map((m) => '<b>' + esc(desk.book.title(m)) + '</b>').join(', ') + '.</p>' : '';
    asked(!come.length);
    const what = u.el('pe-what'), words = whatWillHappen(brings), line = u.el('pe-waits-p'), save = u.el('pe-save', HTMLButtonElement);
    if (what.textContent !== words) what.textContent = words;
    if (line.hidden === brings) {
      line.hidden = !brings;
      line.textContent = brings ? 'New pictures need an administrator’s approval, so the whole change waits for one. The page stays as it is until then.' : '';
      save.textContent = brings ? 'Send' : 'Save';
    }
  }

  /* ---------- the dialog ---------- */
  /** `draft`: what is gone on with (after "Remove…" was thought better of). */
  function begin(draft?: Draft): void {
    const f = field();
    if (!f || !editable()) return;
    const o: Open = { was: f.value, ed: null, desk: null, src: null, form: null as unknown as HTMLFormElement };
    const remove = f.removable && !!f.value ? '<button type="button" class="btn quiet pe-rm" data-story="remove">Remove…</button>' : '';
    host.show('The life story', head() + '<div class="rt" id="rt-box"><p class="rt-wait" role="status">Opening the editor…</p></div>' +
      form('<input type="hidden" id="pe-story-v">' + MOVED +
        '<section class="se-srcs" id="pe-srcs" tabindex="-1" aria-labelledby="pe-srcs-l" hidden><h3 id="pe-srcs-l">Sources in the text</h3><p class="field-err" id="pe-srcs-err" hidden></p><div class="se-srcs-b" id="pe-srcs-b"></div></section>' +
        '<div id="pe-how">' + host.source() + '<p class="hint ls-how">Or press Source in the editor and put one in the text: it counts as your answer.</p></div><div class="ls-told" id="pe-how-told" hidden></div>') + actions('Save', remove));
    const dlg = u.el('pe-dlg'), box = u.el('rt-box'), save = u.el('pe-save', HTMLButtonElement);
    o.form = u.el('pe-form', HTMLFormElement);
    o.src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    const desk: Desk = o.desk = storyDesk({
      words: lifeWording(host.admin(), f.onChange === 'at-once'), max: NARRATIVE_MAX, label: 'The life story', box, list: u.el('pe-srcs-b'),
      was: o.was || '', now: draft ? draft.md : o.was || '', known: host.profile()?.lifeStory?.refs.sources || {}, fresh: draft ? draft.fresh : [], general: [], pictures: draft ? draft.pictures : [], tagged: [host.id], gallery: host.profile()?.lifeStory?.refs.media,
      people: () => [host.id, ...storyRefs(parseStory(desk.markdown())).people.filter((id) => id !== host.id)],
      alive: () => host.alive() && box.isConnected, say: host.say, changed: () => { if (o.ed && o.form.isConnected) follow(o); },
    });
    dlg.classList.add('rt-dlg');
    host.arm(o.form);
    save.disabled = true;
    whenGone(box, () => {
      leaveSheet();
      if (o.ed) o.ed.destroy();
      if (!dlg.querySelector('#rt-box')) dlg.classList.remove('rt-dlg');
    });
    u.el('pe-cancel').addEventListener('click', () => { host.leave(); });
    /* "Remove…" from here keeps what was typed, should they think better of it */
    dlg.querySelector('[data-story="remove"]')?.addEventListener('click', () => {
      const md = desk.markdown(), fresh = desk.book.fresh();
      leftOff = o.ed && (md !== (o.was || '') || fresh.length) ? { md, fresh, pictures: desk.pictures(md) } : undefined;
    });
    o.form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!o.ed || save.disabled || !o.ed.settle()) return;
      const md = desk.markdown(), errs: FormError[] = [];
      /* a picture pasted into the text may not have been looked up yet: then it is, and Save is pressed again */
      const unread = desk.lookUp(md);
      if (unread) { unread.then(() => { if (o.form.isConnected) o.form.requestSubmit(); }, () => { if (o.form.isConnected) u.showErrors(o.form, [{ id: '', msg: 'Its pictures could not be checked. Try again.' }]); }); return; }
      /* a story left as it was reads back exactly as saved: nothing is sent (a new source nothing cites would be lost: that is asked) */
      if (sameStory(md, o.was)) { if (desk.book.fresh().length) host.leave(); else host.close('Nothing had changed.'); return; }
      if (!md) errs.push({ id: '', msg: 'To take the life story away, choose “Remove…”.' });
      else if (md.length > NARRATIVE_MAX) errs.push({ id: '', msg: 'At most ' + NARRATIVE_MAX.toLocaleString('en-US') + ' characters: this has ' + md.length.toLocaleString('en-US') + '.' });
      if (refsIn(md).some((ref) => !desk.picture(ref))) errs.push({ id: '', msg: 'A picture of the life story is not there any more. Remove it, or add it again.' });
      /* the text answers "How do you know?" when it brings a source of its own */
      const told: SourceRef[] = o.src && !u.el('pe-how').hidden ? o.src.check(errs) : [];
      if (u.showErrors(o.form, errs)) return;
      send(o, lifeStoryChange({ was: o.was, now: md, fresh: desk.book.fresh(), pictures: desk.pictures(md), told }));
    });
    desk.open().then((ed) => {
      if (!ed) return;
      u.el('pe-srcs').hidden = false;
      desk.book.draw();
      if (draft) {
        /* what is saved is what leaving is measured against */
        u.el('pe-story-v', HTMLInputElement).value = JSON.stringify([o.was || '', []]);
        host.arm(o.form);
      }
      o.ed = ed;
      follow(o);
      if (!draft) host.arm(o.form);
      save.disabled = false;
      if (window.matchMedia('(pointer: fine)').matches) ed.focus();
    }, () => {
      reloadIfUpdated();
      if (box.isConnected) box.innerHTML = '<p class="field-err" role="alert">The editor could not be opened. Close this and try again.</p>';
    });
  }
  let leftOff: Draft | undefined;

  /* taking it all away: its own question, with how they know (an administrator: why, if they like) */
  function confirmRemove(): void {
    const f = field();
    if (!f) return;
    const draft = leftOff, admin = host.admin();
    leftOff = undefined;
    const why = '<div class="field"><label for="pe-why">Why? <span class="opt">(optional)</span></label><div class="pv-chips pe-why-chips" role="group" aria-label="Reasons to choose from">' + WHY.map((w) => '<button type="button" class="pv-chip" data-why="' + esc(w) + '">' + esc(w) + '</button>').join('') + '</div><input type="text" id="pe-why" maxlength="300" autocomplete="off" aria-describedby="pe-why-err" placeholder="Or say why in a few words"><p class="field-err" id="pe-why-err" hidden></p></div>';
    host.show('Remove the life story?', '<p class="pe-what">' + esc(whatWillHappen()) + '</p>' +
      form('<p class="pe-q">Remove the whole life story from ' + yourPage() + '?</p>' + MOVED + (admin ? why : '<div id="pe-how">' + host.source() + '</div><div id="pe-how-told" hidden></div>')) + actions('Remove', '', true));
    const o: Open = { was: f.value, ed: null, desk: null, src: null, form: u.el('pe-form', HTMLFormElement) };
    o.src = u.$('pe-src-box') ? sourceWire('pe-src') : null;
    host.arm(o.form);
    u.el('pe-cancel').addEventListener('click', () => { if (draft === undefined) host.leave(); else begin(draft); });
    o.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const errs: FormError[] = [], note = admin ? u.val('pe-why') : '';
      if (/[<>]/.test(note)) errs.push({ id: 'pe-why', msg: 'Plain text only: leave out < and >.' });
      else if (note && note.length < 3) errs.push({ id: 'pe-why', msg: 'Say in a few words why (3 to 300 characters), or leave it empty.' });
      const told = o.src ? o.src.check(errs) : [];
      if (u.showErrors(o.form, errs)) return;
      send(o, lifeStoryChange({ was: o.was, now: null, fresh: [], pictures: [], told, note }));
    });
  }

  return {
    served: () => !!field(),
    canAdd: () => editable() && !field()?.value,
    decorate: () => { if (editable() && field()?.value) host.pencil(); },
    click: (b) => { if (b.dataset.story === 'remove') confirmRemove(); else begin(); },
  };
}
