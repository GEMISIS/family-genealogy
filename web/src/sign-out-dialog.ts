/* "Sign out everywhere", and an administrator's "Help them sign in again", which does that too: asked in one small dialog, on the account page and the first setup page for oneself and on the Accounts page by an
   administrator for a member. It says plainly what happens; the tick (on unless it is taken off) ends the assistants
   and personal tokens as well. While it works nothing in it can be changed or left (hold.ts), and a refusal is said
   in the dialog, which stays as it was. */
import './ui.ts';
import { A, u } from './core.ts';
import { hold } from './hold.ts';
import { store } from './store.ts';
import type { StoreError } from './types.ts';

export interface SignOutOptions {
  title: string;
  /** what will happen, as HTML */
  body: string;
  /** the words beside the tick */
  tick: string;
  /** the button that does it, and what it says meanwhile; without them it is "Sign out everywhere" */
  ok?: string;
  busy?: string;
  /** where the focus goes back to when it is left */
  opener: HTMLElement;
  run(assistants: boolean): Promise<unknown>;
  /** it has been done, and the dialog is closed */
  done(assistants: boolean): void;
}

/** For oneself: `opener` asks. */
export function signOutSelf(opener: HTMLElement): void {
  opener.addEventListener('click', () => {
    signOutDialog({ title: 'Sign out everywhere?', body: '<p>You will have to sign in again on every device, this one included, with your password and your second step.</p>',
      tick: 'Also disconnect my assistants and personal tokens', opener, run: (assistants) => store.signOutEverywhere(assistants),
      done: (assistants) => { A.signedOut(assistants ? 'You are signed out everywhere, and your assistants and personal tokens are disconnected.' : 'You are signed out everywhere. Your assistants and personal tokens still work.'); } });
  });
}

export function signOutDialog(o: SignOutOptions): void {
  const old = u.$('so-dlg'); if (old) old.remove();
  document.body.insertAdjacentHTML('beforeend', '<dialog class="dlg so-dlg" id="so-dlg" aria-labelledby="so-t" aria-describedby="so-b"><form id="so-form" novalidate><div class="pd-head"><h2 id="so-t" tabindex="-1">' + u.esc(o.title) + '</h2></div>' +
    '<div id="so-b">' + o.body + '</div>' +
    '<label class="so-check" for="so-all"><input type="checkbox" id="so-all" checked><span>' + u.esc(o.tick) + '</span></label>' +
    '<p class="field-err" id="so-err" role="alert"></p>' +
    '<div class="actions"><button type="button" class="btn quiet" id="so-no">Cancel</button><button type="submit" class="btn' + (o.ok ? '' : ' danger') + '" id="so-ok">' + u.esc(o.ok || 'Sign out everywhere') + '</button></div></form></dialog>');
  const d = u.el('so-dlg') as HTMLDialogElement, all = u.el('so-all', HTMLInputElement), err = u.el('so-err');
  let busy = false;
  const close = (): void => { if (d.open) d.close(); d.remove(); };
  const leave = (): void => { if (busy) return; close(); if (o.opener.isConnected) o.opener.focus({ preventScroll: true }); };
  u.el('so-no').addEventListener('click', leave);
  d.addEventListener('cancel', (e) => { e.preventDefault(); leave(); });
  u.el('so-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true; err.textContent = '';
    const assistants = all.checked, release = hold(d, u.el('so-ok'), o.busy || 'Signing out…');
    o.run(assistants).then(() => { release(); close(); o.done(assistants); },
      (x: StoreError) => { busy = false; release(); err.textContent = 'That did not work: ' + (x.message || 'try again.'); u.el('so-ok').focus({ preventScroll: true }); });
  });
  d.showModal();
  u.el('so-no').focus({ preventScroll: true });
}
