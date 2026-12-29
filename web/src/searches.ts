/* "What has been searched" on a person's page (api mode): where somebody looked for them and found nothing, so that nobody
   repeats it (services/api/src/core/searches.ts). The person's answer brings the list with it (`searches`); it is drawn
   into a place of its own (`#p-searched`), which holds nothing while there is nothing to say, and is read again
   there after a search was added or taken out: the rest of the page stays as it is.

   A search is added in the small dialog of send-dialog.ts (`searchDialog`), from here or from "Add to this page"
   (profile-edit.ts). It shows at once. Whoever reported one takes their own out again; an administrator, any. */
import './ui.ts';
import { st, u, v } from './core.ts';
import { anyPage } from './hand.ts';
import { inPlace } from './person-layout.ts';
import { searchDialog } from './send-dialog.ts';
import { api, enc } from './store.ts';
import type { SearchMade, SearchTrail, StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** draws the list into its place on the page of this person */
    searched(box: HTMLElement, personId: string, trail: SearchTrail | undefined): void;
  }
}

const esc = u.esc;
/** More than these are folded to one line until they are asked for. */
const OPEN_AT_MOST = 3;
const RESULT: Record<string, string> = { nothing: 'Nothing found', 'nothing new': 'Nothing the record did not have', found: 'Something found', partial: 'Part of an answer', blocked: 'The site refused the search', 'sign-in': 'Needs a sign-in', 'not online': 'Not online' };
const COVERAGE: Record<string, string> = { 'first page': 'only the first page of results was read', 'every result': 'every result was read', 'gap in the collection': 'the collection has a gap for those years' };
const day = (s: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : s);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The reader may add one here: on their own page, or on any once an administrator has confirmed who they are. */
const mayAdd = (personId: string): boolean => anyPage() || !!(st.api && st.user && st.user.personId === personId);

function lineHtml(s: SearchMade): string {
  const href = u.safeUrl(s.url), where = href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(s.where) + '</a>' : esc(s.where);
  const when = s.times > 1 ? 'searched ' + s.times + ' times' + (s.date ? ', last on ' + day(s.date) : '') : s.date ? 'searched on ' + day(s.date) : '';
  const who = s.from === 'file' ? 'From the file of this end of line' : s.by ? 'By ' + s.by + (s.assistant ? ', through an assistant' : '') : '';
  return '<li><b>' + where + '</b>' + (s.terms ? '<span>' + esc(s.terms) + '</span>' : '') +
    '<span class="see-where">' + esc([RESULT[s.result] || cap(s.result), when].filter(Boolean).join(' · ')) + '</span>' +
    (s.coverage || s.note ? '<span class="see-where">' + esc([s.coverage ? cap(COVERAGE[s.coverage] || s.coverage) + '.' : '', s.note || ''].filter(Boolean).join(' ')) + '</span>' : '') +
    '<span class="see-where ps-by">' + esc(who + (s.waiting ? ' · waits for an administrator to look at it' : '')) +
    (s.removable && s.id ? ' <button type="button" class="ps-rm" data-rm="' + esc(s.id) + '" aria-label="' + esc('Take out the search of ' + s.where) + '">Take it out</button>' : '') + '</span></li>';
}
/** The section; '' when nothing was searched. `open`: a long list is shown whole. */
export function searchedHtml(list: readonly SearchMade[], add: boolean, open = false): string {
  if (!list.length) return '';
  const title = 'What has been searched', body = '<p class="note">Where relatives and their assistants looked and found nothing new, so that nobody has to look there again.</p><ul class="see-list ps-list">' + list.map(lineHtml).join('') + '</ul>' +
    (add ? '<p class="ps-add"><button type="button" class="btn quiet small" id="ps-look">I looked somewhere and found nothing</button></p>' : '');
  return '<section class="ps-searched" id="ps-searched">' + (list.length > OPEN_AT_MOST ? '<details class="p-fold"' + (open ? ' open' : '') + '><summary><h2 class="h3">' + title + ' (' + list.length + ')</h2></summary><div class="ps-in">' + body + '</div></details>' : '<h2 class="h3">' + title + '</h2>' + body) + '<p class="pl-sent" id="ps-said" role="status" hidden></p></section>';
}

v.searched = (box, personId, trail) => {
  const list = trail ? trail.searches : [], was = box.querySelector('details');
  box.innerHTML = searchedHtml(list, !!trail && trail.ready && mayAdd(personId), !!was && was.open);
  u.$('ps-look')?.addEventListener('click', () => { lookedDialog(personId, u.$('ps-look'), (words) => { say(words); u.$('ps-look')?.focus({ preventScroll: true }); }); });
  box.querySelectorAll<HTMLElement>('[data-rm]').forEach((b) => { b.addEventListener('click', () => { takeOut(personId, b, list.find((s) => s.id === b.dataset.rm)); }); });
};

/** What became of it, under the list (which may have gone with its last search). */
function say(words: string): void { const p = u.$('ps-said'); if (p) { p.textContent = words; p.hidden = false; } }

/** Reads the list again and draws it where it stands, if that person's page is still the one shown. */
export function searchedAgain(personId: string): Promise<void> {
  const box = u.$('p-searched');
  return api<SearchTrail>('GET', '/api/people/' + enc(personId) + '/searches').then((trail) => {
    if (!box || !box.isConnected) return;
    inPlace(() => { v.searched(box, personId, trail); });
  });
}

/** "I looked somewhere and found nothing": the dialog, and the list with it once it is kept. */
export function lookedDialog(personId: string, opener: HTMLElement | null, done: (words: string) => void): void {
  searchDialog({ personId, opener, done: (words) => { searchedAgain(personId).then(() => { done(words); }, () => { done(words); }); } });
}

function takeOut(personId: string, btn: HTMLElement, s: SearchMade | undefined): void {
  if (!s || !s.id) return;
  const id = s.id, all = !!(st.user && st.user.isAdmin);
  u.ask({ title: 'Take this search out?', body: '<p><b>' + esc(s.where) + '</b>: ' + esc(s.terms) + '</p><p>' + (all || s.times < 2 ? 'It goes from the page, and somebody may look there again.' : 'Your own reports of it go. If somebody else made the same search, theirs stays.') + '</p>', ok: 'Take it out', cancel: 'Keep it' }).then((yes) => {
    if (!yes) return;
    u.busy(btn, true, 'Taking it out…');
    api<unknown>('DELETE', '/api/searches/' + enc(id)).then(() => searchedAgain(personId)).then(() => { say('Taken out.'); u.$('ps-look')?.focus({ preventScroll: true }); }, (e: StoreError) => { u.busy(btn, false); say(e.message || 'It could not be taken out. Try again.'); });
  });
}
