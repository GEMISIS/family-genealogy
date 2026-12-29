/**
 * The house rules in one short answer, for an assistant that is about to send something (`get_guidelines`). The
 * server's instructions say that it is there; a client that shows its model none of them has it in the list of tools.
 * Kept short on purpose: it is read again and again (test/mcp-sourced.test.ts holds its length).
 */
import { ADMIN_COPIES_PER_DAY, COPIES_PER_DAY } from '../core/audit';
import { MAX_SET_CHANGES, MAX_SETS_WAITING, OTHERS_CHANGES_PER_DAY, SETS_PER_DAY } from '../core/profile-changes';
import { MAX_PENDING_PER_USER } from '../core/suggestions';
import { UPLOADS_PER_DAY } from '../core/uploads';
import { LOOK_FIRST } from './searches';
import { object } from './shared';
import type { ToolDefinition } from './shared';

export const GUIDELINES: Record<string, readonly string[]> = {
  sources: [
    'Every change, record, journey and report names the source it rests on; in a text, a mark after the sentence does ([^12], [^ref]). A removal names the source that shows the old statement to be wrong.',
    'Best is the original or a picture of it, made near the event by somebody who was there. Say truly how you read it: record, image, transcription or index.',
    'An online tree, an index entry, a list of results or an encyclopaedia says where to look. Alone it never makes anything "confirmed".',
    'Quote word for word and give the address of the very page: the site opens it and looks for the words.',
    'What the family member knows is {"told": "…"}. Ask them; never fill it in yourself. For anyone who died before they were born it is "tradition": true.',
    'Nothing to cite? Do not send it. Tell the family member what is missing.',
  ],
  writing: [
    'Dates as the document has them: "3 May 1850", "about 1850", "between 1850 and 1855", "1736/7". Never more exact than the source.',
    'Places from small to large: town, county, state or country ("Marlow, Tarrow County, Ohio"). Never a street address. The US state is "Washington"; the capital is "Washington, D.C.".',
    'Names as the record of birth has them; other spellings are names of their own (name-add).',
  ],
  living: ['For living people and children: only published obituaries, public records and what the family gives. No addresses, telephone numbers, social media or people-search sites. Never put a living person\'s name in a web address or a search of your own making.'],
  declined: ['Guesses; the same name taken for the same person; one tree copied from another; what was declined before (list_my_suggestions gives the reason); more exact dates than the source has; life summaries sent as stories.'],
  steps: [
    'get_research_scope, get_person (its `gaps`), get_person_records, then look outside. Before sending: get_person_for_update.',
    LOOK_FIRST,
    'Send with dry_run first, put right what it says, then send. Give request_id, and use the same one if you have to send the same call again.',
    'Read the `warnings` in the answer. Tell the family member what waits, and for whom.',
  ],
  limits: [
    `A day, starting again at 00:00 UTC: ${SETS_PER_DAY} sets of up to ${MAX_SET_CHANGES} changes, ${OTHERS_CHANGES_PER_DAY} new people sent on their own, ${UPLOADS_PER_DAY} files, ${COPIES_PER_DAY} addresses checked (${ADMIN_COPIES_PER_DAY} for an administrator's assistant).`,
    `Waiting at once: ${MAX_SETS_WAITING} sets, ${MAX_PENDING_PER_USER} other findings. There is room again as they are decided.`,
  ],
};

export const guidelinesTool: ToolDefinition = {
  name: 'get_guidelines',
  title: 'How to send good findings',
  readOnly: true,
  description: 'The house rules in short: what a good source is, how dates and places are written, living people, what gets declined, the steps, and today\'s limits. Read it once before you send anything.',
  inputSchema: object({}),
  run: () => Promise.resolve({ ...GUIDELINES }),
};
