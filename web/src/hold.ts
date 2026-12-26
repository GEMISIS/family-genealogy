/* While something is being sent, nothing in its dialog can be changed or left (profile-edit.ts, change-card.ts):
   what was on screen at the press is what was sent, and the answer arrives to the same dialog. */

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement;

/** Locks `box` (a dialog, or a card) and puts `words` on the button pressed. Every control in it is disabled, its
    contents and Close take no press or focus, and Escape and the browser's own closing do nothing. The answer
    takes the lock off again, with everything as it was. */
export function hold(box: HTMLElement, btn: HTMLElement | null, words: string): () => void {
  const was = btn ? btn.innerHTML : '';
  const off: Control[] = [];
  box.querySelectorAll<Control>('input, select, textarea, button').forEach((x) => { if (!x.disabled) { x.disabled = true; off.push(x); } });
  const still = (box.localName === 'dialog' ? Array.from(box.querySelectorAll<HTMLElement>(':scope > .pd-head > button, :scope > .pd-body, :scope > .pd-foot')) : [box]).filter((x) => !x.inert);
  still.forEach((x) => { x.inert = true; });
  if (btn) { btn.textContent = words; btn.setAttribute('aria-busy', 'true'); }
  box.setAttribute('aria-busy', 'true');
  const dlg = box.closest('dialog');
  const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); } };
  const stay = (e: Event): void => { e.preventDefault(); e.stopImmediatePropagation(); };
  /* a second Escape closes a dialog whatever it is told: it is opened again */
  const reopen = (): void => { if (dlg && !dlg.open && dlg.isConnected) dlg.showModal(); };
  window.addEventListener('keydown', esc, true);
  if (dlg) {
    dlg.addEventListener('cancel', stay, true);
    dlg.addEventListener('close', reopen);
    /* the focus stays in the dialog, on its heading */
    const head = dlg.querySelector<HTMLElement>('.pd-head h2');
    if (head) head.focus({ preventScroll: true });
  }
  return () => {
    window.removeEventListener('keydown', esc, true);
    if (dlg) { dlg.removeEventListener('cancel', stay, true); dlg.removeEventListener('close', reopen); }
    off.forEach((x) => { x.disabled = false; });
    still.forEach((x) => { x.inert = false; });
    box.removeAttribute('aria-busy');
    if (btn) { btn.innerHTML = was; btn.removeAttribute('aria-busy'); }
  };
}
