/* The one dialog of the story editor (story-desk.ts): what each tool of the editor asks for opens in it, and so does
   the step before a story is sent. Over the popup a life story is written in (profile-story.ts) it stands on top, and
   leaves the page under both as still as the popup had it. A real <dialog> in the look of the app's others (`pd-dlg`): the page under it
   does not move or scroll, Escape and the dark around it close it, a phone shows it as a full-height sheet that
   follows the keyboard, and while something is being sent it is locked (hold.ts). */
import './ui.ts';
import { u } from './core.ts';
import { hold } from './hold.ts';

const esc = u.esc;

export interface Sheet {
  dlg: HTMLDialogElement;
  form: HTMLFormElement;
  ok: HTMLButtonElement;
  /** Locks it with `words` on the confirming button; the answer unlocks it. */
  lock(words: string): () => void;
  close(): void;
}
export interface SheetOptions {
  title: string;
  /** the fields, as HTML */
  body: string;
  /** the confirming button ('' for none) */
  ok: string;
  cancel?: string;
  /** wider, for pictures and lists */
  wide?: boolean;
  /** called once it is on the screen */
  wire?(s: Sheet): void;
  submit(s: Sheet): void;
  /** after it has closed, however it was closed */
  closed?(): void;
}

let live: { s: Sheet; o: SheetOptions; back: HTMLElement | null; held: (() => void) | null; locked: boolean } | null = null;
export const sheetOpen = (): boolean => !!live;
/** Closes it as its Close button does (not while something is being sent): the phone's Back, over a popup. */
export function leaveSheet(): void { if (live && !live.held) end(); }

function fit(): void {
  const d = live && live.s.dlg, vp = window.visualViewport;
  if (!d) return;
  if (vp && window.matchMedia('(max-width: 700px)').matches && window.innerHeight - vp.height > 80) {
    d.style.height = d.style.maxHeight = vp.height + 'px'; d.style.top = vp.offsetTop + 'px';
    const f = document.activeElement;
    if (f && d.contains(f) && f.matches('input, select, textarea')) f.scrollIntoView({ block: 'nearest' });
  } else d.style.height = d.style.maxHeight = d.style.top = '';
}
if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);

function end(): void {
  const l = live;
  if (!l) return;
  live = null;
  if (l.held) l.held();
  if (l.s.dlg.open) l.s.dlg.close();
  l.s.dlg.remove();
  if (!l.locked) document.documentElement.classList.remove('pd-lock');
  if (l.o.closed) l.o.closed();
  /* whoever closed it may have put the focus where it belongs already */
  if (l.back && l.back.isConnected && (document.activeElement === document.body || !document.activeElement)) l.back.focus({ preventScroll: true });
}

export function openSheet(o: SheetOptions): Sheet {
  end();
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null, dlg = document.createElement('dialog');
  dlg.className = 'pd-dlg se-dlg' + (o.wide ? ' se-dlg-wide' : '');
  dlg.setAttribute('aria-labelledby', 'se-dlg-t');
  dlg.innerHTML = '<div class="pd-head"><h2 id="se-dlg-t" tabindex="-1">' + esc(o.title) + '</h2><button type="button" class="btn quiet small pd-x" data-se="close">Close</button></div>' +
    '<div class="pd-body"><form class="form se-dlg-f" id="se-dlg-f" novalidate>' + u.formTop() + o.body + '</form></div>' +
    '<div class="pd-foot">' + '<button type="submit" form="se-dlg-f" class="btn" id="se-ok"' + (o.ok ? '' : ' hidden') + '>' + esc(o.ok) + '</button><button type="button" class="btn quiet" data-se="close">' + esc(o.cancel || 'Cancel') + '</button></div>';
  document.body.append(dlg);
  const form = u.el('se-dlg-f', HTMLFormElement), ok = u.el('se-ok', HTMLButtonElement);
  const s: Sheet = {
    dlg, form, ok, close: end,
    lock: (words) => {
      const l = live, off = hold(dlg, ok, words), done = (): void => { if (l && l.held === done) l.held = null; off(); };
      if (l) l.held = done;
      return done;
    },
  };
  live = { s, o, back, held: null, locked: document.documentElement.classList.contains('pd-lock') };
  const leave = (): void => { if (live && live.s === s && !live.held) end(); };
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); leave(); } });
  dlg.addEventListener('close', () => { if (live && live.s === s && !live.held) end(); });
  let out = false;
  dlg.addEventListener('pointerdown', (e) => { out = e.target === dlg; });
  dlg.addEventListener('click', (e) => { if ((e.target === dlg && out) || u.hit(e, '[data-se="close"]')) leave(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); if (live && live.s === s && !live.held) o.submit(s); });
  document.documentElement.classList.add('pd-lock');
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  if (o.wire) o.wire(s);
  if (!dlg.contains(document.activeElement) || u.hit({ target: document.activeElement } as unknown as Event, '.pd-x')) u.el('se-dlg-t').focus({ preventScroll: true });
  fit();
  return s;
}
