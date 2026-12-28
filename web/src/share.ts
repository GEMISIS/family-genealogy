/* Sharing a page with the family (api mode only; the read-only build has no button).

   - `shareButton()` is the "Share" button of a person's page, a story and a place to visit. One listener on the
     document opens the popup, so a page only writes the button.
   - The popup asks the server for a link and shows it with the preview a messaging app will draw from it (only what
     the server says an outsider will see), for the few hours that preview lasts. It is a dialog like the others
     (pd-dlg): the page under it does not move or scroll, Back, Escape and the dark around it close it, the focus
     goes back to the button, it is a full-height sheet on a phone, and while something is being done it is locked
     (hold.ts).
   - `/shared/<token>` is where a link lands once the reader is signed in: it goes on to the page that was shared. */
import './ui.ts';
import { A, addRoute, st, u } from './core.ts';
import { hold } from './hold.ts';
import { nav } from './nav.ts';
import { shareApi } from './share-api.ts';
import { OFFLINE, PREVIEW_OVER, SHARE_TITLE, lastsWords, makeRefusal, previewPictures, stopRefusal, targetRoute } from './share-core.ts';
import type { ShareKind, ShareMade } from './share-core.ts';
import type { StoreError } from './types.ts';

const esc = u.esc;

/* ---------- the button ---------- */
const ICON = '<svg class="sh-ico" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V1.7M5.1 4.4 8 1.5l2.9 2.9M5.3 6.8H3.2v7.7h9.6V6.8h-2.1"/></svg>';
/** The "Share" button of a page, as HTML: '' in the read-only build and for someone who is not signed in. `name` says
    what is shared to a screen reader; `cls` adds to the button's classes. */
export function shareButton(kind: ShareKind, id: string, name: string, cls = ''): string {
  if (!st.api || !st.user || A.gated()) return '';
  return '<button type="button" class="btn quiet sh-btn' + (cls ? ' ' + cls : '') + '" data-share="' + kind + '" data-share-id="' + esc(id) + '" aria-haspopup="dialog" aria-label="Share ' + esc(name) + '">' + ICON + 'Share</button>';
}

/* ---------- the popup ---------- */
/* how long the server is waited for before the popup says it cannot be reached (and can be closed again) */
const PATIENCE = 20000;
/* opened again for the same page soon after, with nothing else shown in between: the same link, not another one */
const AGAIN = 10 * 60000;
/* how long the place a link led to stays marked */
const MARKED = 6000;
let last: { key: string; made: ShareMade; at: number } | null = null;
let open: { close(away?: boolean): void } | null = null;
/* a step back the popup is taking itself (closing), so that the next one heard is not taken for the reader's */
let stepping = false;

function patient<T>(p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { reject(Object.assign(new Error(OFFLINE), { status: 0, code: 'network' })); }, PATIENCE);
    p.then((x) => { clearTimeout(t); resolve(x); }, (e: unknown) => { clearTimeout(t); reject(e instanceof Error ? e : new Error(OFFLINE)); });
  });
}

function readyHtml(m: ShareMade): string {
  const p = m.preview, pics = previewPictures(m.url), phone = typeof navigator.share === 'function';
  return '<p class="sh-label" id="sh-as">How it looks in a message</p>' +
    '<figure class="sh-card" aria-labelledby="sh-as"><div class="sh-pic"><img src="' + esc(pics[0]) + '" data-next="' + esc(pics.slice(1).join(' ')) + '" alt=""><span class="sh-off" hidden>Preview ended</span></div>' +
    '<figcaption><b class="sh-title">' + esc(p.title) + '</b>' + (p.description ? '<span class="sh-desc">' + esc(p.description) + '</span>' : '') +
    '<span class="sh-site">' + esc(u.siteTitle() + ' · ' + location.host) + '</span></figcaption></figure>' +
    '<div class="sh-link"><label class="sr" for="sh-url">The link</label><input id="sh-url" type="text" readonly value="' + esc(m.url) + '">' +
    '<button type="button" class="btn' + (phone ? ' quiet' : '') + '" data-sh="copy">Copy link</button></div>' +
    '<p class="sh-lasts" id="sh-lasts" tabindex="-1">' + esc(lastsWords(m.previewUntil, new Date())) + '</p>' +
    '<p class="sh-say field-err" id="sh-say" role="alert" hidden></p>' +
    '<p class="sh-stop"><button type="button" class="btn quiet" data-sh="stop">Stop the preview now</button></p>';
}

function openShare(kind: ShareKind, id: string, back: HTMLElement): void {
  if (open) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'pd-dlg sh-dlg';
  dlg.setAttribute('aria-labelledby', 'sh-t');
  dlg.innerHTML = '<div class="pd-head"><h2 id="sh-t" tabindex="-1">' + SHARE_TITLE[kind] + '</h2><button type="button" class="btn quiet small pd-x" data-sh="close">Close</button></div>' +
    '<div class="pd-body" id="sh-body"></div>' +
    '<div class="pd-foot"><button type="button" class="btn" data-sh="share" hidden>Share…</button><button type="button" class="btn quiet" data-sh="close">Done</button></div>' +
    '<p class="sr" id="sh-live" role="status"></p>';
  document.body.append(dlg);
  const body = u.el('sh-body'), share = dlg.querySelector<HTMLButtonElement>('[data-sh="share"]')!;
  const key = kind + ' ' + id;
  let made: ShareMade | null = null, held: (() => void) | null = null, ends: ReturnType<typeof setTimeout> | undefined, gone = false, pushed = false;

  function close(away?: boolean): void {
    if (gone) return;
    gone = true;
    open = null;
    clearTimeout(ends);
    stopNav();
    window.removeEventListener('popstate', popped);
    if (held) held();
    if (dlg.open) dlg.close();
    dlg.remove();
    document.documentElement.classList.remove('pd-lock', 'sh-open');
    /* `away`: the page is going elsewhere, so there is no step to take back and no focus to return */
    if (away) return;
    if (pushed) { stepping = true; setTimeout(() => { stepping = false; }, 600); nav.skipNext(600); history.back(); }
    /* the page may have been drawn again meanwhile: the same button, where it is now */
    const at = back.isConnected ? back : document.querySelector<HTMLElement>('[data-share="' + kind + '"][data-share-id="' + CSS.escape(id) + '"]');
    if (at) at.focus({ preventScroll: true });
  }
  const leave = (): void => { if (!held) close(); };
  /* Back closes the popup (while it is working, the step is put back) */
  function step(): void { nav.set(nav.route(), { push: true, state: { shDlg: 1 } }); pushed = true; }
  function popped(): void {
    if (stepping) { stepping = false; return; }
    const at: unknown = history.state;
    if (!pushed || (at && typeof at === 'object' && 'shDlg' in at)) return;
    pushed = false;
    if (held) step(); else close();
  }
  const stopNav = nav.onChange(() => { close(true); });
  open = { close };

  /* said to a screen reader; emptied first, so that the same words are said again */
  const say = (words: string): void => { const l = u.el('sh-live'); l.textContent = ''; setTimeout(() => { l.textContent = words; }, 50); };
  const complain = (words: string): void => { const p = u.$('sh-say'); if (p) { p.textContent = words; p.hidden = false; p.scrollIntoView({ block: 'nearest' }); } };

  /* the preview has ended, stopped or in its own time: the card is marked and the link stays */
  function over(): void {
    last = null;
    clearTimeout(ends);
    body.querySelector('.sh-card')?.classList.add('over');
    const off = body.querySelector<HTMLElement>('.sh-off'); if (off) off.hidden = false;
    const stop = body.querySelector('.sh-stop'); if (stop) stop.remove();
    const line = u.$('sh-lasts'); if (line) line.textContent = PREVIEW_OVER;
    say(PREVIEW_OVER);
  }

  function draw(m: ShareMade): void {
    made = m;
    body.innerHTML = readyHtml(m);
    share.hidden = typeof navigator.share !== 'function';
    const img = body.querySelector<HTMLImageElement>('.sh-pic img')!;
    img.addEventListener('error', () => {
      const [next, ...rest] = (img.dataset.next || '').split(' ').filter(Boolean);
      if (next) { img.dataset.next = rest.join(' '); img.src = next; } else img.remove();
    });
    const field = u.el('sh-url', HTMLInputElement);
    field.addEventListener('focus', () => { field.select(); });
    const left = new Date(m.previewUntil).getTime() - Date.now();
    if (left > 0) ends = setTimeout(() => { if (!held) over(); }, Math.min(left, 2 ** 31 - 1)); else over();
  }

  function make(): void {
    body.innerHTML = '<p class="sh-label">Making a link…</p><div class="sh-wait" aria-hidden="true"><div class="sh-pic"></div><i></i><i></i><i></i></div>';
    share.hidden = true;
    say('Making a link…');
    const release = hold(dlg, null, '');
    held = release;
    patient(shareApi.make(kind, id)).then((m) => {
      release(); held = null;
      if (gone) return;
      last = { key, made: m, at: Date.now() };
      draw(m);
      say('The link is ready.');
    }, (e: StoreError) => {
      release(); held = null;
      if (gone) return;
      const no = makeRefusal(e);
      body.innerHTML = '<p class="sh-err" role="alert">' + esc(no.words) + '</p>' + (no.retry ? '<p><button type="button" class="btn" data-sh="retry">Try again</button></p>' : '');
      u.el('sh-t').focus({ preventScroll: true });
    });
  }

  function copy(btn: HTMLButtonElement): void {
    const field = u.el('sh-url', HTMLInputElement);
    /* (the clipboard answers later: the popup may have been closed meanwhile) */
    const done = (): void => {
      if (gone) return;
      btn.textContent = 'Copied';
      say('Copied');
      setTimeout(() => { btn.textContent = 'Copy link'; }, 2500);
      const p = u.$('sh-say'); if (p) p.hidden = true;
    };
    /* without the clipboard API (or refused by it): the old way, from the selected field; else it is left selected */
    const byHand = (): void => {
      if (gone) return;
      field.focus({ preventScroll: true }); field.select(); field.setSelectionRange(0, field.value.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { /* not allowed here */ }
      if (ok) { btn.focus({ preventScroll: true }); done(); } else complain('The link could not be copied for you. It is selected above: copy it from there.');
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(field.value).then(done, byHand); else byHand();
  }

  function stop(btn: HTMLButtonElement): void {
    if (!made) return;
    const release = hold(dlg, btn, 'Stopping…');
    held = release;
    const p = u.$('sh-say'); if (p) p.hidden = true;
    patient(shareApi.stop(made.id)).then(() => {
      release(); held = null;
      if (gone) return;
      over();
      u.$('sh-lasts')?.focus({ preventScroll: true });
    }, (e: StoreError) => {
      release(); held = null;
      if (gone) return;
      complain(stopRefusal(e));
      btn.focus({ preventScroll: true });
    });
  }

  share.addEventListener('click', () => {
    if (!made) return;
    /* the address alone, with a title for the apps that use one: more text would be sent beside the preview */
    navigator.share({ title: made.preview.title, url: made.url }).catch((e: unknown) => {
      if (!(e instanceof Error && e.name === 'AbortError')) complain('Your device could not open its share list. Copy the link instead.');
    });
  });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); leave(); } });
  dlg.addEventListener('close', () => { if (!gone && !held) close(); });
  let out = false;
  dlg.addEventListener('pointerdown', (e) => { out = e.target === dlg; });
  dlg.addEventListener('click', (e) => {
    const b = u.hit<HTMLButtonElement>(e, '[data-sh]');
    if ((e.target === dlg && out) || (b && b.dataset.sh === 'close')) { leave(); return; }
    if (!b || held) return;
    if (b.dataset.sh === 'copy') copy(b);
    else if (b.dataset.sh === 'stop') stop(b);
    else if (b.dataset.sh === 'retry') make();
  });

  document.documentElement.classList.add('pd-lock', 'sh-open');
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  u.el('sh-t').focus({ preventScroll: true });
  step();
  window.addEventListener('popstate', popped);
  if (last && last.key === key && Date.now() - last.at < AGAIN && new Date(last.made.previewUntil).getTime() > Date.now()) draw(last.made); else make();
}

if (st.api) {
  /* another page shown: the next "Share" asks for a link of its own (opening and closing the popup is not another page) */
  nav.onChange(() => { last = null; });
  document.addEventListener('click', (e) => {
    const b = u.hit(e, 'button[data-share]');
    const kind = b ? b.dataset.share : '';
    if (b && (kind === 'person' || kind === 'story' || kind === 'place')) openShare(kind, b.dataset.shareId || '', b);
  });
}

/* ---------- /shared/<token>: on to what was shared ---------- */
/* A place is a card among the others on "Places to visit": brought into view and marked once it is drawn. */
function findPlace(id: string): void {
  let over: ReturnType<typeof setTimeout> | undefined, chips = false;
  const seen = new MutationObserver(look);
  const stop = (): void => { seen.disconnect(); clearTimeout(over); };
  function look(): void {
    if (nav.route() !== 'stories-places') return;
    const list = u.$('sto-places');
    if (!list || !list.childElementCount) return;
    const card = list.querySelector('[data-share="place"][data-share-id="' + CSS.escape(id) + '"]')?.closest<HTMLElement>('article');
    if (!card) {
      /* left out by the reader's own choice of which places to show: every kind is shown again, once */
      if (!chips) { chips = true; u.main.querySelectorAll<HTMLButtonElement>('.sto-chip[aria-pressed="false"]:not([disabled])').forEach((b) => { b.click(); }); }
      /* or among those of a large record that are not read yet: the page reads on until it has it (stories.ts) */
      list.dispatchEvent(new CustomEvent('sto-find', { detail: id }));
      return;
    }
    stop();
    requestAnimationFrame(() => {
      card.classList.add('sh-found');
      setTimeout(() => { card.classList.remove('sh-found'); }, MARKED);
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
  }
  seen.observe(u.main, { childList: true, subtree: true });
  over = setTimeout(stop, PATIENCE);
}

function openShared(n: number, token: string): void {
  u.title('Shared link');
  u.loading('Opening what was shared with you…');
  const nowhere = (): void => { u.problem('Shared link', { message: 'This link does not lead anywhere now.' }); };
  shareApi.open(token).then((t) => {
    if (!A.current(n)) return;
    const to = targetRoute(t, nav.routeOf(t.path || null));
    if (!to) { nowhere(); return; }
    if (t.kind === 'place') findPlace(t.id);
    /* in place of this entry: Back does not come through here again */
    nav.go(to, { replace: true });
  }, (e: StoreError) => {
    if (!A.current(n) || e.code === 'signin') return;
    if (e.status === 404) nowhere(); else u.problem('This link could not be opened', e, () => { A.route(); });
  });
}

if (st.api) addRoute({ match: /^shared-([A-Za-z0-9_-]{1,200})$/, view: (n, m) => { openShared(n, m ? m[1] : ''); } });
