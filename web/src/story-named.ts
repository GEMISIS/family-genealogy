/* Who and what a text of a story names, before anything of it is drawn: the ids of the people and of the pictures, so
   that they can be asked for first (story-needs.ts). One function for every form such a text takes: the document
   (story-md.ts), as a story, a life story or a draft has it, and the older list of blocks (stories-api.ts).

   Pure (tested without a page). */
import { PERSON_LINK } from './inline.ts';
import { parseStory, storyRefs } from './story-md.ts';
import type { StoryDoc as StoryText } from './story-md.ts';

/** A block of the older form, as far as it can name anything. */
interface Block { type?: string; id?: string; media?: string; text?: string; source?: string; caption?: string; items?: readonly { text?: string; people?: readonly string[] }[] }
/** A story or a draft of one: whatever of these it has. */
export interface Nameable { text?: StoryText; body?: readonly Block[]; people?: readonly string[]; hero?: string }
export interface Named { people: string[]; media: string[] }

/** The people and pictures some texts and stories name, each once, in order of first appearance. A string is a
    document (markdown). A picture still being added ("upload:<id>") is not one of the record's: left out. */
export function namedBy(...docs: readonly (string | Nameable | null | undefined)[]): Named {
  const people = new Set<string>(), media = new Set<string>();
  const picture = (ref: string | undefined): void => { if (ref && !ref.startsWith('upload:')) media.add(ref.replace(/^picture:/, '')); };
  const person = (id: string | undefined): void => { if (id) people.add(id); };
  const linked = (text: string | undefined): void => { for (const m of (text || '').matchAll(PERSON_LINK)) people.add(m[1]); };
  const written = (text: StoryText): void => { const refs = storyRefs(text); refs.people.forEach(person); refs.media.forEach((id) => media.add(id)); };
  for (const d of docs) {
    if (!d) continue;
    if (typeof d === 'string') { written(parseStory(d)); continue; }
    (d.people || []).forEach(person);
    picture(d.hero);
    if (d.text) written(d.text);
    for (const b of d.body || []) {
      linked(b.text); linked(b.source); linked(b.caption);
      if (b.type === 'person') person(b.id);
      if (b.type === 'figure') picture(b.media);
      (b.items || []).forEach((it) => { linked(it.text); (it.people || []).forEach(person); });
    }
  }
  return { people: [...people], media: [...media] };
}
