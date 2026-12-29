/* What an assistant said of a source it cites, and what the site saw at its address, for whoever reviews the piece
   (services/api/src/core/cited.ts and source-checks.ts write it). People who type a source by hand are asked for none
   of this, and nothing is drawn of theirs. No page and no network: tested as it is. */

export interface SourceHow {
  /** what it says about this fact, in the assistant's own words */
  says?: string;
  read?: 'record' | 'image' | 'transcription' | 'index';
  /** a scan sent with it, or a file of the member's */
  file?: true;
  /** a member's own word, on this day */
  told?: string;
  /** … handed down in the family */
  tradition?: true;
  check?: { address: 'opened' | 'not-checked'; why?: string; quote?: 'found' | 'not-found' };
}
/** What stands behind a whole piece. */
export interface Cited {
  ceiling?: 'probable' | 'lead';
  replaces?: { what: string; has: string; sources: number[]; rival?: true }[];
  uncited?: string[];
}
/** `warn`: worth a second look before the piece is kept. */
export interface HowWord { words: string; warn: boolean }

const READ: Record<string, HowWord> = {
  record: { words: 'Read: the record itself', warn: false }, image: { words: 'Read: a picture of the record', warn: false },
  transcription: { words: 'Read: somebody’s transcription', warn: false }, index: { words: 'Read: only an index entry', warn: true },
};
const WHY: Record<string, string> = {
  refused: 'the site does not let itself be read', 'not-found': 'there is no such page', unreachable: 'the site did not answer', limit: 'enough addresses were checked for one day',
  'names-living': 'the address names somebody living, so it was not asked for', off: 'addresses are not checked here',
};

/** The marks of one source, in the order they matter. */
export function howWords(s: SourceHow): HowWord[] {
  const out: HowWord[] = [];
  if (s.told) out.push({ words: s.tradition ? 'Family tradition: handed down, with no record behind it' : 'Personal knowledge: their own word, with no record behind it', warn: true });
  if (s.read && READ[s.read]) out.push(READ[s.read]);
  const c = s.check;
  if (c?.quote === 'found') out.push({ words: 'Quotation found on the page', warn: false });
  else if (c?.quote === 'not-found') out.push({ words: 'Quotation not found on the page', warn: true });
  else if (c?.address === 'opened') out.push({ words: c.why === 'not-text' ? 'Address opens; its words cannot be searched' : 'Address opens', warn: false });
  else if (c) out.push({ words: 'Address not checked' + (c.why && WHY[c.why] ? ': ' + WHY[c.why] : ''), warn: c.why === 'not-found' });
  return out;
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');

/** Beneath a source: what it says in the assistant's words, and its marks ('' when it has none). */
export function howHtml(s: SourceHow): string {
  const marks = howWords(s);
  return (s.says ? '<small class="sh-says">What it says, as the assistant puts it: ' + esc(s.says) + '</small>' : '') +
    (marks.length ? '<span class="sh-marks">' + marks.map((m) => '<span class="sh-mark' + (m.warn ? ' sh-warn' : '') + '">' + esc(m.words) + '</span>').join('') + '</span>' : '');
}

/** Sources whose titles are drawn with the text that cites them: their marks alone, by title ('' when none has any). */
export function howList(sources: readonly (SourceHow & { title?: string })[]): string {
  const rows = sources.map((s) => ({ s, html: howHtml(s) })).filter((x) => x.html);
  return rows.length ? '<div class="cc-src"><p class="cc-l">How the sources were read</p><ul>' + rows.map((x) => '<li><span>' + esc(x.s.title) + '</span>' + x.html + '</li>').join('') + '</ul></div>' : '';
}

/** What there is to know of the piece as a whole ('' for nothing). */
export function citedHtml(c: Cited | undefined): string {
  if (!c) return '';
  const line = (words: string): string => '<p class="sh-note">' + words + '</p>';
  return (c.ceiling ? line('It rests on ' + (c.ceiling === 'lead' ? 'an online tree or family tradition' : 'an index entry, an encyclopaedia or somebody’s word') + ' alone, so it is recorded as “' + c.ceiling + '” at the most.') : '') +
    (c.replaces || []).map((r) => line('<b>' + esc(r.what) + '</b>: the record has ' + (r.has ? '“' + esc(r.has) + '”' : 'it') + ' on source ' + esc(r.sources.join(', ')) + '. ' + (r.rival ? 'If you keep this, the earlier value stays beside it as a rival.' : 'The earlier entry stays in the page’s history.'))).join('') +
    (c.uncited && c.uncited.length ? line((c.uncited.length === 1 ? 'One new passage names' : c.uncited.length + ' new passages name') + ' no source: ' + c.uncited.map((t) => '“' + esc(t) + '…”').join('; ')) : '');
}
