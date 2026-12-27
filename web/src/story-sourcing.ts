/* The sources of a story while it is being written (story-edit.ts): the dialog that cites one, what a number in the
   text offers when it is chosen, and the list under the editor, which is the list the reader will see.

   A source is one of the record (cited by its number there) or a new one, which is kept with the draft under a key
   (`DraftSource`) and becomes a source of the record when the story is published. What the writer sees is neither: it is
   the number the reader will see (story-sources.ts). A source may also stand without a number, for the story as a whole. */
import './ui.ts';
import { st, u } from './core.ts';
import { lifeApi } from './life-api.ts';
import { store } from './store.ts';
import { SOURCE_LIMITS, asSource, citedSources, newKey, onlyGeneral, sameSource, webAddress, whereOf } from './story-sources.ts';
import type { CitedSource, DraftSource } from './story-sources.ts';
import { parseStory } from './story-md.ts';
import type { SourceMark } from './story-md.ts';
import { openSheet } from './story-sheet.ts';
import type { Sheet } from './story-sheet.ts';
import type { EditorView } from 'prosemirror-view';
import type { FormError } from './ui.ts';
import type { Source, StoreError } from './types.ts';

const esc = u.esc;
type Text = typeof import('./story-text.ts');
interface Typed { title: string; url: string; citation: string }

export interface BookHost {
  /** where the list is drawn */
  box: HTMLElement;
  /** the text as it stands */
  markdown(): string;
  /** the people in the story: the sources of their pages are offered first */
  people(): string[];
  /** the editor, once it is open */
  editor(): { view: EditorView; text: Text } | null;
  say(words: string): void;
  /** something that is saved has changed */
  changed(): void;
}
export interface Book {
  /** the source behind a mark, as far as it is known */
  source(mark: SourceMark): Source | null;
  title(mark: SourceMark): string;
  /** records read elsewhere */
  learn(found: Record<number, Source>): void;
  /** the dialog that cites a source where the cursor is */
  cite(view: EditorView): void;
  /** what the number at `at` offers */
  chosen(view: EditorView, at: number): void;
  draw(): void;
  /** the new sources, and the sources of the whole story, as they stand (with new ones that nothing cites now) */
  fresh(): DraftSource[];
  general(): SourceMark[];
}

/** The part of what is kept that a story is saved with: the new sources something cites or that stand for the whole
    story, and the general ones that no number points at. */
export function usedSources(md: string, fresh: readonly DraftSource[], general: readonly SourceMark[]): { fresh: DraftSource[]; general: SourceMark[] } {
  const list = citedSources(parseStory(md)), whole = onlyGeneral(general, list);
  return { fresh: fresh.filter((d) => whole.includes(d.ref) || list.some((c) => c.mark === d.ref)), general: whole };
}

const plural = (n: number, one: string, many: string): string => n + ' ' + (n === 1 ? one : many);
const toMark = (s: string | undefined): SourceMark => (/^\d+$/.test(s || '') ? Number(s) : s || '');
/* where a source is from and what it says, in one line */
const lineOf = (s: Source): string => [whereOf(s), s.says || ''].filter(Boolean).join(' · ');

export function sourceBook(h: BookHost, start: { known: Record<number, Source>; fresh: readonly DraftSource[]; general: readonly SourceMark[] }): Book {
  const known: Record<number, Source> = { ...start.known }, fresh = new Map(start.fresh.map((d) => [d.ref, d])), half = new Map<string, Typed>();
  /* taken off by the writer: kept only so that Undo can bring its number back */
  const off = new Set<string>();
  let general = [...start.general];

  const source = (m: SourceMark): Source | null => { if (typeof m === 'number') return known[m] || null; const d = fresh.get(m); return d ? asSource(d) : null; };
  const title = (m: SourceMark): string => source(m)?.title || (typeof m === 'number' ? 'Source ' + m + ' of the family record' : 'A source that is not here any more');
  const cited = (): CitedSource[] => citedSources(parseStory(h.markdown()));
  const isAdmin = !!st.user && st.user.isAdmin;
  /* the numbers in the text, and their titles, follow what changed here */
  const refresh = (): void => { const e = h.editor(); if (e) e.text.refreshSources(e.view); draw(); h.changed(); };

  /* ---------- the list ---------- */
  let shown = '';
  function draw(): void {
    const list = cited(), whole = onlyGeneral(general, list), idle = [...fresh.values()].filter((d) => !off.has(d.ref) && !whole.includes(d.ref) && !list.some((c) => c.mark === d.ref)).map((d) => d.ref);
    const b = (act: string, m: SourceMark, words: string): string => '<button type="button" class="btn quiet small" data-act="' + act + '" data-m="' + esc(m) + '">' + words + '<span class="sr">: ' + esc(title(m)) + '</span></button>';
    const row = (m: SourceMark, c: CitedSource | null, more = ''): string => {
      const s = source(m), line = s ? lineOf(s) : '';
      return '<li>' + (c ? '<span class="n">' + c.no + '</span>' : '') + '<div class="se-src-t"><b>' + esc(title(m)) + '</b>' + (typeof m === 'string' ? ' <span class="badge">New source</span>' : '') + (line ? '<small>' + esc(line) + '</small>' : '') + (c && c.at.length > 1 ? '<small>Cited in ' + c.at.length + ' places</small>' : '') + '</div>' +
        '<div class="se-src-b">' + more + (typeof m === 'string' ? b('edit', m, 'Edit') : '') + b('remove', m, 'Remove') + '</div></li>';
    };
    const html = (list.length ? '<ol>' + list.map((c) => row(c.mark, c)).join('') + '</ol>' : '<p class="note">No numbers in the text yet. Put the cursor after what a source supports, then press Source.</p>') +
      '<h3>Also drawn on</h3><p class="note">Sources that helped with the story as a whole. They have no number in the text.</p>' + (whole.length ? '<ul>' + whole.map((m) => row(m, null)).join('') + '</ul>' : '') +
      '<p><button type="button" class="btn quiet small" data-act="add">Add one here</button></p>' +
      (idle.length ? '<h3>Not used now</h3><p class="note">Nothing in the text cites these any more, so they are not saved with the story.</p><ul>' + idle.map((m) => row(m, null, b('whole', m, 'Put under “Also drawn on”'))).join('') + '</ul>' : '');
    if (html === shown) return;
    /* the list is drawn while the writer types: what has the focus in it keeps it */
    const at = document.activeElement, from = at instanceof HTMLElement && h.box.contains(at) ? at.dataset : null;
    shown = h.box.innerHTML = html;
    if (from) focusOn(from.act || 'add', from.m);
  }
  function focusOn(act: string, m?: string): void {
    const all = Array.from(h.box.querySelectorAll<HTMLElement>('[data-act]')), to = all.find((x) => x.dataset.act === act && x.dataset.m === m) || all.find((x) => x.dataset.act === 'add');
    if (to) to.focus({ preventScroll: true });
  }
  h.box.addEventListener('click', (e) => {
    const b = u.hit<HTMLElement>(e, '[data-act]'), m = toMark(b?.dataset.m);
    if (!b) return;
    if (b.dataset.act === 'add') sheet({ kind: 'whole' });
    else if (b.dataset.act === 'edit') edit(String(m), () => { focusOn('edit', String(m)); });
    else if (b.dataset.act === 'whole') { general.push(m); refresh(); h.say('It is under “Also drawn on”.'); focusOn('remove', String(m)); }
    else remove(m);
  });
  function remove(m: SourceMark): void {
    const c = cited().find((x) => x.mark === m), gone = (): void => {
      const e = h.editor();
      general = general.filter((x) => x !== m);
      if (typeof m === 'string') off.add(m);
      if (c && e) e.text.removeSources(e.view, m);
      refresh();
      h.say('Source removed.');
      focusOn('add');
    };
    /* a source of the record that only stands in the list is a press away again: nothing to ask */
    if (!c && typeof m === 'number') { gone(); return; }
    u.ask({
      title: 'Remove this source?', danger: true, ok: 'Remove it', cancel: 'Keep it',
      body: '<p><b>' + esc(title(m)) + '</b></p><p>' + (c ? (c.at.length === 1 ? 'Its number is taken out of the text. ' : 'Its number is taken out of the text in ' + c.at.length + ' places. ') + 'The words stay as they are.' : 'What you wrote about it is thrown away.') + '</p>',
    }).then((yes) => { if (yes && h.box.isConnected) gone(); else focusOn('remove', String(m)); });
  }

  /* ---------- the fields of a new source ---------- */
  const typed = (): Typed => ({ title: u.val('se-ns-title').replace(/\s+/g, ' '), url: u.val('se-ns-url'), citation: u.val('se-ns-where') });
  const some = (t: Typed | undefined): t is Typed => !!t && !!(t.title || t.url || t.citation);
  const fields = (t: Typed, back: boolean): string => (back ? '<p class="note">What you had typed is back.</p>' : '') +
    u.field({ id: 'se-ns-title', label: 'What it is', required: true, value: t.title, hint: 'For example “Mill ledger” or “A letter from Greta”.', attrs: ' maxlength="' + SOURCE_LIMITS.title + '" autocomplete="off"' }) +
    u.field({ id: 'se-ns-url', label: 'Link', optional: true, value: t.url, hint: 'The address of the page, when it is on the web.', attrs: ' maxlength="' + SOURCE_LIMITS.url + '" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="url" placeholder="https://…"' }) +
    u.field({ id: 'se-ns-where', label: 'Where it is from', optional: true, textarea: true, rows: 2, value: t.citation, hint: 'A book and page, who has the letter, or who told you and when.', attrs: ' maxlength="' + SOURCE_LIMITS.citation + '"' });
  /** What the fields say, with what is wrong pushed onto `errs`. */
  function check(errs: FormError[]): Omit<DraftSource, 'ref'> {
    const t = typed(), url = webAddress(t.url);
    if (!t.title) errs.push({ id: 'se-ns-title', msg: 'Say what the source is.' });
    for (const [id, val, what] of [['se-ns-title', t.title, 'What it is'], ['se-ns-where', t.citation, 'Where it is from']] as const) if (/[<>]/.test(val)) errs.push({ id, msg: what + ' must be plain text: leave out < and >.' });
    if (t.url && !url) errs.push({ id: 'se-ns-url', msg: 'That does not look like a web address. It should look like https://example.org.' });
    /* the administrators who read a member's story need something to find it by */
    if (!isAdmin && !t.url && !t.citation) errs.push({ id: 'se-ns-where', msg: 'Say where it is from, or give its link.' });
    return { title: t.title, ...(url ? { url } : {}), ...(t.citation ? { citation: t.citation } : {}) };
  }
  const NONE: Typed = { title: '', url: '', citation: '' };
  function edit(ref: string, closed: () => void): void {
    const d = fresh.get(ref), back = half.get(ref);
    if (!d) return;
    openSheet({
      title: 'Edit this source', ok: 'Save', closed, body: fields(back || { title: d.title, url: d.url || '', citation: d.citation || '' }, !!back),
      wire: (s) => { s.form.addEventListener('input', () => { half.set(ref, typed()); }); if (window.matchMedia('(pointer: fine)').matches) u.el('se-ns-title').focus(); },
      submit: (s) => {
        const errs: FormError[] = [], next = check(errs);
        if (u.showErrors(s.form, errs)) return;
        half.delete(ref);
        fresh.set(ref, { ref, ...next });
        refresh();
        s.close();
        h.say('Source saved.');
      },
    });
  }

  /* ---------- citing one ---------- */
  type Aim = { kind: 'cite'; view: EditorView } | { kind: 'change'; view: EditorView; at: number; was: SourceMark } | { kind: 'whole' };
  const back = (aim: Aim) => (): void => { if (aim.kind === 'whole') focusOn('add'); else if (!aim.view.isDestroyed) aim.view.focus(); };
  function put(aim: Aim, m: SourceMark): void {
    const e = h.editor();
    if (typeof m === 'string') off.delete(m);
    if (aim.kind === 'whole') { if (!general.includes(m)) general.push(m); refresh(); h.say('Source added under “Also drawn on”.'); return; }
    if (!e) return;
    const done = aim.kind === 'cite' ? e.text.insertSource(aim.view, m) : (e.text.replaceSource(aim.view, aim.at, m), true);
    refresh();
    const c = cited().find((x) => x.mark === m);
    h.say(!done ? 'That source is cited here already.' : 'Source ' + (c ? c.no : '') + ': ' + title(m) + '.');
  }
  /* first what the story cites already (one press cites it again), then what the record has, then a new one */
  function sheet(aim: Aim): void {
    const list = cited(), whole = onlyGeneral(general, list), idle = [...fresh.keys()].filter((k) => !off.has(k) && !whole.includes(k) && !list.some((c) => c.mark === k));
    const here: { m: SourceMark; no: string }[] = [...list.map((c) => ({ m: c.mark, no: String(c.no) })), ...whole.concat(idle).map((m) => ({ m, no: '' }))].filter((x) => (aim.kind === 'whole' ? idle.includes(String(x.m)) : aim.kind !== 'change' || x.m !== aim.was));
    const typedBefore = half.get('new');
    let tab: 'have' | 'new' = some(typedBefore) ? 'new' : 'have', mine = 0;
    const row = (m: SourceMark, no: string, x: Source | null): string => '<li><button type="button" class="srcf-hit" data-m="' + esc(m) + '">' + (no ? '<span class="n">' + esc(no) + '</span>' : '') + '<span><b>' + esc(x ? x.title : title(m)) + '</b>' + (x && lineOf(x) ? '<small>' + esc(lineOf(x)) + '</small>' : '') + '</span></button></li>';
    openSheet({
      title: aim.kind === 'whole' ? 'Add a source to “Also drawn on”' : aim.kind === 'change' ? 'Choose another source' : 'Add a source', ok: 'Add this source', wide: true, closed: back(aim),
      body: '<div class="sto-tabs se-tabs" role="tablist" aria-label="Which source"><button type="button" role="tab" id="se-t-have" aria-controls="se-p-have">Choose a source</button><button type="button" role="tab" id="se-t-fresh" aria-controls="se-p-fresh">A new source</button></div>' +
        '<div class="se-tab" id="se-p-have" role="tabpanel" aria-labelledby="se-t-have">' +
        (here.length ? '<p class="se-l" id="se-here-l">' + (aim.kind === 'whole' ? 'Not used now' : 'In this story') + '</p><ul class="srcf-hits se-list se-here" aria-labelledby="se-here-l">' + here.map((x) => row(x.m, x.no, source(x.m))).join('') + '</ul>' : '') +
        '<div class="field"><label for="se-src-q">Find a source in the family record</label><input type="search" id="se-src-q" autocomplete="off" spellcheck="false" placeholder="Words of its title"></div>' +
        '<p class="note" id="se-src-l" role="status">Looking…</p><ul class="srcf-hits se-list" id="se-src"></ul></div>' +
        '<div class="se-tab" id="se-p-fresh" role="tabpanel" aria-labelledby="se-t-fresh"><p class="note">' + (isAdmin ? 'It joins the family record when you save the story.' : 'It goes to the administrators with your story, and joins the family record when the story is approved.') + '</p>' + fields(typedBefore || NONE, some(typedBefore)) + '</div>',
      wire: (s) => {
        const q = u.el('se-src-q', HTMLInputElement), found = u.el('se-src'), label = u.el('se-src-l');
        const turn = (k: typeof tab): void => {
          tab = k;
          for (const x of ['have', 'fresh'] as const) { const on = (x === 'have') === (k === 'have'), t = u.el('se-t-' + x); t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; u.el('se-p-' + x).hidden = !on; }
          /* a source in the lists is taken with one press: only a new one has something to confirm */
          s.ok.hidden = k === 'have';
          u.clearErrors(s.form);
        };
        const quick = window.matchMedia('(pointer: fine)').matches;
        s.dlg.querySelectorAll<HTMLElement>('[role="tab"]').forEach((t) => {
          t.addEventListener('click', () => { turn(t.id === 'se-t-have' ? 'have' : 'new'); if (quick) (tab === 'have' ? q : u.el('se-ns-title')).focus(); });
          t.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); turn(tab === 'new' ? 'have' : 'new'); u.el(tab === 'have' ? 'se-t-have' : 'se-t-fresh').focus(); } });
        });
        const show = (all: Source[], words: string, none = ''): void => {
          all.forEach((x) => { known[x.n] = x; });
          const rest = all.filter((x) => !here.some((y) => y.m === x.n) && !(aim.kind === 'change' && aim.was === x.n) && !(aim.kind === 'whole' && (whole.includes(x.n) || list.some((c) => c.mark === x.n))));
          found.innerHTML = rest.map((x) => row(x.n, '', x)).join('');
          label.textContent = rest.length ? words : none;
        };
        /* those the pages of the story's people cite come first */
        const first = (): void => {
          const my = ++mine;
          Promise.all(h.people().slice(0, 12).map((id) => store.person(id).then((d) => d.sources || [], (): Source[] => []))).then((all) => {
            if (my !== mine || !s.dlg.isConnected) return;
            const near = new Map<number, Source>();
            all.flat().forEach((x) => { near.set(x.n, x); });
            if (near.size) { show([...near.values()].slice(0, 60), 'From the pages of the people in this story', 'Type to find a source.'); return; }
            store.sources({ limit: 30, offset: 0 }).then((r) => { if (my === mine && s.dlg.isConnected) show(r.sources, 'Type to find others.', 'The record has no other sources yet.'); }, () => { if (my === mine) label.textContent = 'Type to find a source.'; });
          });
        };
        const search = u.debounce(() => {
          const words = q.value.trim(), my = ++mine, n = /^\d{1,9}$/.test(words) ? Number(words) : 0;
          if (!words) { first(); return; }
          Promise.all([n ? lifeApi.source(n).then((d) => (d ? [d.source as Source] : []), (): Source[] => []) : Promise.resolve<Source[]>([]), store.sources({ q: words, limit: 30, offset: 0 }).then((r) => r.sources)]).then(([one, many]) => {
            if (my !== mine || !s.dlg.isConnected) return;
            const all = one.concat(many.filter((x) => !one.some((y) => y.n === x.n)));
            show(all, plural(all.length, 'source', 'sources'), all.length ? 'What matches is in the story already.' : 'Nothing in the record matches that. You can add it as a new source.');
          }, (e: StoreError) => { if (my === mine) label.textContent = e.message; });
        }, 200);
        q.addEventListener('input', search);
        q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = found.querySelector<HTMLElement>('[data-m]'); if (b) b.focus(); } });
        s.dlg.addEventListener('click', (e) => { const b = u.hit<HTMLElement>(e, '.srcf-hit[data-m]'); if (!b) return; s.close(); put(aim, toMark(b.dataset.m)); });
        u.el('se-p-fresh').addEventListener('input', () => { half.set('new', typed()); });
        turn(tab);
        first();
        if (quick) (tab === 'have' ? q : u.el('se-ns-title')).focus();
      },
      submit: (s: Sheet) => {
        if (tab === 'have') return;
        const errs: FormError[] = [], next = check(errs);
        if (u.showErrors(s.form, errs)) return;
        /* the same source again is not a second one */
        const twin = [...fresh.keys(), ...Object.keys(known).map(Number)].find((m) => { const x = source(m); return !!x && sameSource(x, asSource({ ref: '', ...next })); });
        const m: SourceMark = twin ?? newKey(next.title, fresh.keys());
        if (twin === undefined) fresh.set(String(m), { ref: String(m), ...next });
        half.delete('new');
        s.close();
        put(aim, m);
      },
    });
  }

  /* ---------- a number in the text ---------- */
  function chosen(view: EditorView, at: number): void {
    const e = h.editor(), node = view.state.doc.nodeAt(at);
    if (!e || !node) return;
    const m = node.attrs.mark as SourceMark, c = cited().find((x) => x.mark === m), s = source(m), line = s ? lineOf(s) : '', url = s ? u.safeUrl(s.url) : '';
    /* the cursor waits after it: what is typed next never takes its place */
    e.text.afterSource(view, at);
    openSheet({
      title: 'Source ' + (c ? c.no : ''), ok: '', cancel: 'Done', closed: () => { if (!view.isDestroyed) view.focus(); },
      body: '<div class="se-one"><p><b>' + esc(title(m)) + '</b>' + (typeof m === 'string' ? ' <span class="badge">New source</span>' : '') + '</p>' + (line ? '<p class="note">' + esc(line) + '</p>' : '') + (url ? '<p><a href="' + esc(url) + '" target="_blank" rel="noopener">Open its page <span aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span></a></p>' : '') +
        (c && c.at.length > 1 ? '<p class="note">The story cites it in ' + c.at.length + ' places.</p>' : '') + '</div>' +
        '<div class="se-acts"><button type="button" class="btn quiet" data-one="change">Choose another source here</button>' + (typeof m === 'string' ? '<button type="button" class="btn quiet" data-one="edit">Edit this source</button>' : '') + '<button type="button" class="btn quiet" data-one="remove">Remove the number from here</button></div>',
      wire: (sh) => {
        sh.form.addEventListener('click', (ev) => {
          const b = u.hit<HTMLElement>(ev, '[data-one]');
          if (!b) return;
          if (b.dataset.one === 'change') sheet({ kind: 'change', view, at, was: m });
          else if (b.dataset.one === 'edit') edit(String(m), () => { if (!view.isDestroyed) view.focus(); });
          else { sh.close(); e.text.removeSource(view, at); refresh(); h.say('The number is taken out.'); }
        });
      },
      submit: () => undefined,
    });
  }

  return {
    source, title, draw, chosen,
    learn: (found) => { Object.assign(known, found); },
    cite: (view) => { sheet({ kind: 'cite', view }); },
    fresh: () => [...fresh.values()].filter((d) => !off.has(d.ref) || cited().some((c) => c.mark === d.ref)),
    general: () => [...general],
  };
}

/** What a member's new story is sent with when it only cites sources of the record: one of them, written out, since a
    story is sent with a source. Publishing finds the record's own again, so nothing is added twice. */
export function writtenOut(marks: readonly SourceMark[], source: (m: SourceMark) => Source | null): { title: string; url?: string; citation?: string } | null {
  for (const m of marks) {
    const s = typeof m === 'number' ? source(m) : null;
    if (s && (u.safeUrl(s.url) || s.says)) return { title: s.title.slice(0, SOURCE_LIMITS.title), ...(u.safeUrl(s.url) ? { url: s.url } : {}), ...(s.says ? { citation: s.says.slice(0, SOURCE_LIMITS.citation) } : {}) };
  }
  return null;
}
