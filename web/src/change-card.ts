/* A change to a page, as a card: the one way it is shown wherever someone decides it or follows it — the person's
   inbox ("Changes to your page", approvals.ts), the administrators' queue (admin.ts) and My suggestions
   (account.ts). The words are profile-core.ts (`changeRows`, `outcomeOf`, `reasonProblem`), tested without a page.

     who suggested it, on whose page, when
     the part of the page now, and as it would be   ("Date of birth  1984 → 3 May 1984")
     how they know (the sources as links and lines), "Unverified: their own word" where that is all there is
     who has agreed, who is expected to answer
     Agree (or Approve) / Not right — "Not right" opens the reason in a small dialog (labelled, required, 3 to 300
     characters, a few reasons to start from), so the list does not move; `409 changed_since` says there what the page
     holds now and offers "Apply anyway" (acceptCurrent) or "Leave it".

   `changeCard` / `changeBody` give HTML; `wireCards(root, …)` handles every card under root by delegation. The page's
   review (profile-edit.ts) shows the same card in its dialog, with its own buttons. */
import './ui.ts';
import { u } from './core.ts';
import { hold } from './hold.ts';
import { DECLINE_REASONS, changeRows, outcomeOf, reasonProblem, sentWhen } from './profile-core.ts';
import { lifeChangePicture } from './profile-life-core.ts';
import type { ProfileChangeItem } from './profile-core.ts';
import { storyRows } from './story-card.ts';
import type { StoreError } from './types.ts';

const esc = u.esc;

/** The tidy form of a change to a page that the API gives a suggestion of kind `profile` (null for any other). */
export function profileOf(s: { kind?: string }): ProfileChangeItem | null {
  const x: unknown = Reflect.get(s, 'profile');
  return s.kind === 'profile' && !!x && typeof x === 'object' && 'before' in x && 'summary' in x ? (x as ProfileChangeItem) : null;
}

export type CardMode = 'inbox' | 'admin' | 'mine';
export interface CardOptions {
  mode: CardMode;
  /** the reader's own person (their page is "your page") */
  me?: string | null;
  /** the decision buttons (default: in the inbox and the queue, while it waits) */
  actions?: boolean;
  /** shown in a dialog over the page itself: no links that would leave it (a namesake's opens in a new tab) */
  inDialog?: boolean;
}

const first = (p: { name?: string } | null | undefined): string => String((p && p.name) || '').trim().split(/\s+/)[0] || '';
const cardId = (id: string): string => 'cc-' + id.replace(/[^A-Za-z0-9_-]/g, '_');

/** What changed, before → after, one row per part ('' when the change has no rows to show). */
export function rowsHtml(item: ProfileChangeItem): string {
  /* a life story is shown as it would read, not as a row (story-card.ts) */
  const story = storyRows(item);
  if (story) return story;
  const rows = changeRows(item);
  const row = (r: { label: string; before: string; after: string }): string => {
    const was = r.before ? '<s class="cc-was"><span class="sr">Before: </span>' + esc(r.before) + '</s>' : '';
    const now = r.after ? '<b class="cc-now"><span class="sr">' + (r.before ? 'After: ' : 'Added: ') + '</span>' + esc(r.after) + '</b>' : '<span class="cc-gone">taken away</span>';
    return '<div class="cc-row"><dt>' + esc(r.label) + '</dt><dd>' + (r.before && r.after ? was + '<span class="cc-arrow" aria-hidden="true">→</span>' + now : r.before ? was + ' ' + now : now + ' <span class="cc-new">new</span>') + '</dd></div>';
  };
  const pic = lifeChangePicture(item);
  return (pic ? '<img class="ple-preview" src="' + esc(pic) + '" alt="The picture this is about">' : '') + (rows.length ? '<dl class="cc-rows">' + rows.map(row).join('') + '</dl>' : '');
}

/** The part of the page before and after, how they know, and who has agreed (no header, no buttons). */
export function changeBody(item: ProfileChangeItem, o: CardOptions): string {
  const lines = item.sourceLines || [];
  const srcs = lines.length ? '<div class="cc-src"><p class="cc-l">How they know</p><ul>' + lines.map((l) => {
    const url = u.safeUrl(l.url);
    return '<li>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(l.title) + '</a>' : '<span>' + esc(l.title) + '</span>') + (l.citation && !/^Source \d+$/.test(l.citation) ? '<small>' + esc(l.citation) + '</small>' : '') + (l.quote ? '<q>' + esc(l.quote) + '</q>' : '') + '</li>';
  }).join('') + '</ul></div>' : (item.state === 'waiting' && !/remov|taken/i.test(item.summary) ? '<p class="note">No source was given.</p>' : '');
  /* the API records whoever answered in `agreed`, a turn-down too: shown only for a change that went through or still waits */
  const agreed = item.agreed.length && item.state !== 'declined' && item.state !== 'withdrawn' ? '<p class="cc-agreed">' + esc(item.agreed.map((a) => (a.person ? a.person.name : 'Someone') + (a.role === 'parent' ? ' (a parent)' : '') + ' agreed' + (a.at ? ' ' + sentWhen(a.at, Date.now()) : '')).join('; ')) + '.' + (item.state !== 'waiting' || !item.critical ? '' : /^New person:/.test(item.summary) ? ' An administrator decides it too.' : ' It changes something already on the page, so an administrator decides it too.') + '</p>' : '';
  const expected = o.mode === 'admin' && item.state === 'waiting' && item.needs !== 'admin' && item.expected.length ? '<p class="cc-expect">Also waiting for ' + esc(item.expected.map((p) => p.name).join(' and ')) + ' to answer. Your decision settles it.</p>' : '';
  return (rowsHtml(item) || '<p>' + esc(item.summary) + '</p>') +
    (o.mode === 'admin' && item.state === 'waiting' && item.candidates && item.candidates.length ? '<div class="cc-cands"><p>Already in the tree? Someone of that name is:</p><ul>' + item.candidates.slice(0, 5).map((c) => '<li><span><a href="#p-' + esc(c.personId) + '"' + (o.inDialog ? ' target="_blank" rel="noopener"' : '') + '>' + esc(c.name || c.personId) + '</a>' + ((c.born || c.died) ? ' <small>' + esc([c.born || '?', c.died || ''].join(' – ')) + '</small>' : '') + (c.parents && c.parents.length ? ' <small>child of ' + esc(c.parents.join(' and ')) + '</small>' : '') + '</span><button type="button" class="btn quiet small" data-cc-exist="' + esc(c.personId) + '">Link this person instead<span class="sr">: ' + esc(c.name || '') + '</span></button></li>').join('') + '</ul></div>' : '') +
    (item.deathReport ? '<p class="cc-mark cc-death">A death report: it goes to the administrators only, and ' + esc(first(item.person) || 'the person') + ' is not told.</p>' : '') +
    (item.reason ? '<p class="cc-reason">Why: “' + esc(item.reason) + '”</p>' : '') +
    (item.unverified ? '<p class="cc-mark">Unverified: their own word, with no record behind it.</p>' : '') + srcs + agreed + expected;
}

/** The whole card. */
export function changeCard(item: ProfileChangeItem, o: CardOptions): string {
  const waits = item.state === 'waiting', acts = o.actions !== false && waits && o.mode !== 'mine';
  const yours = !!o.me && item.personId === o.me;
  const page = yours ? 'your page' : item.person ? (o.inDialog ? esc(item.person.name) : '<a href="#p-' + esc(item.person.id) + '">' + esc(item.person.name) + '</a>') + '’s page' : 'the family tree'; /* a new person on no page yet (POST /api/people) */
  /* "You agreed" only when the reader is among those who did (the other side of a family link may have) */
  const iAgreed = o.mode === 'inbox' && item.agreed.some((a) => !!a.person && a.person.id === o.me);
  const from = item.by.mine ? 'You suggested this' : 'Suggested by <b>' + esc((item.by.person && item.by.person.name) || item.by.name || 'a member of the family') + '</b>';
  const state = o.mode === 'mine' ? outcomeOf(item) : waits ? (iAgreed ? 'Agreed, with an administrator' : o.mode === 'inbox' ? 'Waiting for you' : 'Waiting') : outcomeOf(item);
  const yes = o.mode === 'admin' ? (item.candidates && item.candidates.length ? 'Add as someone new' : 'Approve') : 'Agree';
  return '<article class="card cc st-' + esc(item.state) + '" id="' + cardId(item.id) + '" data-cc="' + esc(item.id) + '" aria-labelledby="' + cardId(item.id) + '-h">' +
    '<header class="card-h"><span class="status ' + (waits ? 'pending' : item.state === 'applied' ? 'approved' : 'rejected') + '">' + esc(o.mode === 'mine' ? (waits ? 'Waiting' : item.state === 'applied' ? 'Applied' : item.state === 'withdrawn' ? 'Taken back' : 'Not accepted') : waits ? (iAgreed ? 'You agreed' : 'Waiting') : item.state === 'applied' ? 'Applied' : 'Not accepted') + '</span>' +
    '<h3 id="' + cardId(item.id) + '-h">' + esc(item.summary) + '</h3>' +
    '<p class="note">' + from + ' for ' + page + (item.created ? ' · ' + esc(sentWhen(item.created, Date.now())) : '') + '</p></header>' +
    changeBody(item, o) +
    (o.mode === 'mine' || !waits ? '<p class="cc-outcome">' + esc(state) + '</p>' : '') +
    (acts ? '<div class="cc-acts"><button type="button" class="btn" data-cc-yes>' + yes + '<span class="sr">: ' + esc(item.summary) + '</span></button><button type="button" class="btn quiet" data-cc-no aria-haspopup="dialog">Not right<span class="sr">: ' + esc(item.summary) + '</span></button></div>' : '') +
    '<p class="field-err cc-err" role="alert" hidden></p></article>';
}

/** The reason box (the photo viewer's design). */
function reasonBox(item: ProfileChangeItem): string {
  const f = cardId(item.id) + '-why', who = item.by.mine ? 'You are' : (first(item.by.person) || first({ name: item.by.name }) || 'The member who suggested it') + ' is';
  return '<div class="pv-reason cc-why"><label class="sr" for="' + f + '">Why is it not right?</label><p class="hint" id="' + f + '-hint">' + esc(who) + ' told, in these words. 3 to 300 characters.</p>' +
    '<div class="pv-chips" role="group" aria-label="Reasons to start from">' + DECLINE_REASONS.map((r) => '<button type="button" class="pv-chip" data-chip="' + esc(r) + '">' + esc(r) + '</button>').join('') + '</div>' +
    '<textarea id="' + f + '" rows="2" maxlength="300" required aria-required="true" aria-describedby="' + f + '-hint ' + f + '-err"></textarea><p class="field-err" id="' + f + '-err" hidden></p>' +
    '<div class="pv-dec"><button type="button" class="btn" data-why-send>Turn it down</button><button type="button" class="btn quiet" data-why-x>Cancel</button></div></div>';
}

/** What the page holds now, from `409 changed_since` (`now`), in words. */
export function nowWords(now: unknown): string {
  if (!now || typeof now !== 'object') return '';
  return changeRows({ before: now, after: now }).map((r) => r.label + ': ' + (r.before || 'nothing')).join('; ');
}

export interface WireOptions {
  find(id: string): ProfileChangeItem | undefined;
  decide(item: ProfileChangeItem, body: { decision: 'approve' | 'reject'; note?: string; acceptCurrent?: true; existingPersonId?: string; allowDuplicate?: true }): Promise<unknown>;
  /** after a decision went through (or another had been made meanwhile): the caller reads the list again */
  done(item: ProfileChangeItem, decision: 'approve' | 'reject' | 'gone'): void;
}

/** Handles the buttons of every card under `root`. */
export function wireCards(root: HTMLElement, o: WireOptions): void {
  const cardOf = (el: Element): { card: HTMLElement; item: ProfileChangeItem } | null => {
    const card = el.closest<HTMLElement>('[data-cc]'), item = card ? o.find(card.dataset.cc || '') : undefined;
    return card && item ? { card, item } : null;
  };
  const errAt = (card: HTMLElement, msg: string): void => { const e = card.querySelector<HTMLElement>('.cc-err'); if (e) { e.textContent = msg; e.hidden = !msg; } };
  /* the one small dialog over the list. It is inside `root`, so its buttons come here as a card's do, and it goes
     with the page when the reader leaves */
  let box: HTMLDialogElement | null = null, opener: HTMLElement | null = null;
  function shut(back?: boolean): void {
    const d = box; if (!d) return;
    box = null;
    if (d.open) d.close();
    d.remove();
    if (back && opener && opener.isConnected) opener.focus({ preventScroll: true });
  }
  function dialog(item: ProfileChangeItem, title: string, html: string, from: HTMLElement): HTMLDialogElement {
    shut();
    opener = from;
    root.insertAdjacentHTML('beforeend', '<dialog class="pd-dlg pr-dlg" data-cc="' + esc(item.id) + '" aria-labelledby="pr-dlg-t"><div class="pd-head"><h2 id="pr-dlg-t" tabindex="-1">' + esc(title) + '</h2><button type="button" class="btn quiet small pd-x" data-why-x>Close</button></div>' +
      '<div class="pd-body"><p class="pr-about">' + esc(item.summary) + '</p>' + html + '<p class="field-err cc-err" role="alert" hidden></p></div></dialog>');
    const d = root.lastElementChild as HTMLDialogElement;
    box = d;
    d.addEventListener('cancel', (e) => { e.preventDefault(); shut(true); });
    d.showModal();
    return d;
  }
  function send(card: HTMLElement, item: ProfileChangeItem, body: { decision: 'approve' | 'reject'; note?: string; acceptCurrent?: true; existingPersonId?: string; allowDuplicate?: true }, btn: HTMLElement): void {
    errAt(card, '');
    /* nothing in the card (or its dialog) can be changed or left until the answer arrives */
    const release = hold(card, btn, body.decision === 'approve' ? 'Sending…' : 'Turning it down…');
    o.decide(item, body).then(() => { release(); shut(); o.done(item, body.decision); }, (e: StoreError) => {
      release();
      if (e.code === 'changed_since') {
        const now = nowWords(e.body && (e.body as Record<string, unknown>).now);
        const d = dialog(item, 'It has changed since', '<div class="cc-moved" role="alert"><p>This part of the page has changed since it was suggested' + (now ? '. It now reads: <b>' + esc(now) + '</b>' : '') + '.</p><p>Apply the suggestion anyway, in place of what is there now? Or leave it, and nothing changes.</p></div>' +
          '<div class="cc-acts"><button type="button" class="btn" data-cc-anyway>Apply anyway</button><button type="button" class="btn quiet" data-cc-leave>Leave it</button></div>', opener && box ? opener : btn);
        const b = d.querySelector<HTMLElement>('[data-cc-anyway]'); if (b) b.focus();
        return;
      }
      if (e.code === 'already_decided' || e.code === 'not_found') { shut(); o.done(item, 'gone'); return; }
      if (e.code === 'reason_required') { const t = card.querySelector<HTMLTextAreaElement>('textarea'); if (t) { why(t, e.message); return; } }
      errAt(card, e.message || 'That could not be sent. Try again.');
    });
  }
  function why(t: HTMLTextAreaElement, msg: string): void {
    const e = u.$(t.id + '-err');
    t.setAttribute('aria-invalid', 'true');
    if (e) { e.textContent = msg; e.hidden = false; }
    t.focus();
  }
  root.addEventListener('click', (ev) => {
    const b = u.hit<HTMLElement>(ev, 'button');
    if (!b || (b instanceof HTMLButtonElement && b.disabled)) return;
    if (b.hasAttribute('data-why-x') || b.hasAttribute('data-cc-leave')) { shut(true); return; }
    const at = cardOf(b);
    if (!at) return;
    const { card, item } = at;
    /* a new person with namesakes: "Add as someone new" makes them (allowDuplicate), or one of the namesakes is linked instead */
    if (b.hasAttribute('data-cc-yes')) { opener = b; send(card, item, item.candidates && item.candidates.length ? { decision: 'approve', allowDuplicate: true } : { decision: 'approve' }, b); }
    else if (b.dataset.ccExist) { opener = b; send(card, item, { decision: 'approve', existingPersonId: b.dataset.ccExist }, b); }
    else if (b.hasAttribute('data-cc-no')) {
      const d = dialog(item, 'Why is it not right?', reasonBox(item), b);
      const t = d.querySelector<HTMLTextAreaElement>('textarea'); if (t) t.focus();
    } else if (b.dataset.chip) {
      const t = card.querySelector<HTMLTextAreaElement>('.cc-why textarea');
      if (t) { t.value = b.dataset.chip; t.removeAttribute('aria-invalid'); const e = u.$(t.id + '-err'); if (e) e.hidden = true; t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
    } else if (b.hasAttribute('data-why-send')) {
      const t = card.querySelector<HTMLTextAreaElement>('.cc-why textarea');
      if (!t) return;
      const p = reasonProblem(t.value);
      if (p) { why(t, p); return; }
      send(card, item, { decision: 'reject', note: t.value.trim() }, b);
    } else if (b.hasAttribute('data-cc-anyway')) send(card, item, { decision: 'approve', acceptCurrent: true }, b);
  });
  root.addEventListener('input', (ev) => { const t = ev.target; if (t instanceof HTMLTextAreaElement && t.closest('.cc-why')) { t.removeAttribute('aria-invalid'); const e = u.$(t.id + '-err'); if (e) e.hidden = true; } });
}
