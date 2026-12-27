/* The few inline tags a text of the record may carry, let through in the browser. The server cleans every such text
   before it is stored (`safeInline` in tools/build.ts, `sanitizeBioHtml` in services/api/src/core/overlays.ts); a page
   does not rest on that, so that one write path that forgets cannot put markup into every reader's page.

   Pure (tested without a page): the profile's paragraphs and "where the paper runs out" (views.ts), and the words of a
   story's blocks (stories.ts). */

/* Everything is escaped first (entities the text already carries are kept), then <b>, <i>, <em> and <strong> with
   nothing in them but their name are let back in, balanced: a tag left open would run on into the rest of the page. */
export function allowInline(text: string): string {
  const open: string[] = [];
  let h = String(text).replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,30}|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  h = h.replace(/&lt;(\/?)(b|i|em|strong)&gt;/gi, (_m, slash: string, tag: string) => {
    const t = tag.toLowerCase();
    if (!slash) { open.push(t); return '<' + t + '>'; }
    const at = open.lastIndexOf(t);
    if (at < 0) return '';
    let closing = '';
    while (open.length > at) closing += '</' + open.pop() + '>';
    return closing;
  });
  while (open.length) h += '</' + open.pop() + '>';
  return h;
}

/** `[[person-id|words]]`, a link to a person in a story's blocks. (The words end where the next `[[` begins, so that a
    text of thousands left open is still read once: slow-text.test.ts.) */
export const PERSON_LINK = /\[\[([A-Za-z0-9_-]+)\|((?:[^[\]]|\[(?!\[))*)\]\]/g;

/** A profile's paragraphs, where the answer has no narrative. */
export const bioParagraphs = (bio: readonly string[]): string => '<div class="prose" data-fact="bio">' + bio.map((x, i) => '<p data-para="' + i + '">' + allowInline(x) + '</p>').join('') + '</div>';
/** "Where the paper runs out" on a profile. */
export const wallNote = (wall: string): string => '<div class="wallbox" data-fact="wall"><b>Where the paper runs out</b><span>' + allowInline(wall) + '</span></div>';
