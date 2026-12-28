/* The line on a page that says whether findings about this person are accepted (docs/spec.md, "Research scope and
   consent"). Nothing here may touch `window` or `document`: research-line.test.ts reads it under node. */
import type { ResearchScope } from './types.ts';

/** `own`: the page is the reader's own, so it is theirs to open. A closed line needs no reason, so a refusal can be shown with `{ open: false }` alone. */
export function researchLineHtml(r: (Pick<ResearchScope, 'open'> & Partial<ResearchScope>) | null | undefined, esc: (s: string) => string, own = false): string {
  if (!r) return '';
  if (!r.open && own) return '<p class="research closed"><b>Closed:</b> relatives and their assistants cannot send findings about you. You can allow it on <a href="#account-research">your account page</a>.</p>';
  if (!r.open) return '<p class="research closed"><b>Closed:</b> no one in this branch has approved research yet. A relative in this branch who has an account (an administrator invites them) can switch on research consent on their account page.</p>';
  const why = r.reason === 'consented' && r.via ? ' — opened by <a href="#p-' + esc(r.via.personId) + '">' + esc(r.via.name || r.via.personId) + '</a>'
    : r.reason === 'direct-line' ? ' — a direct line of the family'
      : r.reason === 'unattached' ? ' — not attached to the living family’s tree yet' : '';
  return '<p class="research open"><b>Open for research</b>' + why + '</p>';
}
