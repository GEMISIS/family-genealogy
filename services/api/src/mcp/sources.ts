/**
 * How the writing tools ask for sources, and how a refusal is worded for a model: which code, which argument, what is
 * wrong, and how to put it right. What a source is, and that there has to be one, is the core's (core/cited.ts).
 */
import { KINDS_HELP, READ_AS, byRef, readCited } from '../core/cited';
import type { Warning } from '../core/cited';
import type { SourceRef } from '../core/profile-changes';
import { MAX_SETS_WAITING, OTHERS_CHANGES_PER_DAY, OWN_CHANGES_PER_DAY, ProfileError, SETS_PER_DAY } from '../core/profile-changes';
import { SOURCE_KEY_MAX, SOURCE_KEY_RE } from '../core/story-md';
import { MAX_PENDING_PER_USER, SuggestionError } from '../core/suggestions';
import { UPLOADS_PER_DAY } from '../core/uploads';
import { MAX_ADDRESS } from '../core/web-files';
import { ToolError } from './shared';

/** The `sources` of a tool. `marks`: each may have a `ref`, by which a text marks it or a piece of the call points at it. */
export const SOURCES = (what: string, opts: { max?: number; ref?: string; file?: string } = {}): Record<string, unknown> => ({
  type: 'array',
  maxItems: opts.max ?? 20,
  description: `${what} Each is {n}; or {title, url | citation | file, says, read, quote?}; or {told}.`,
  items: {
    type: 'object',
    properties: {
      n: { type: 'integer', minimum: 1, description: 'A source the record has, by its number (search_sources).' },
      ...(opts.ref ? { ref: { type: 'string', pattern: SOURCE_KEY_RE.source, maxLength: SOURCE_KEY_MAX, description: opts.ref } } : {}),
      title: { type: 'string', maxLength: 300, description: '"1850 US census, Tarrow County, household 212"' },
      url: { type: 'string', maxLength: MAX_ADDRESS, description: 'The page itself: it is opened and searched for the quotation.' },
      citation: { type: 'string', maxLength: 2000, description: 'Without an address: who holds it, book and page, certificate number.' },
      file: { type: 'string', maxLength: 300, description: opts.file ?? 'A file of the family member\'s: what it is and who keeps it.' },
      says: { type: 'string', maxLength: 600, description: 'What it says of this fact, in your own words.' },
      quote: { type: 'string', maxLength: 3000, description: 'Word for word.' },
      read: { type: 'string', enum: [...READ_AS], description: 'How you read it. "index": only an index entry or a list of results.' },
      told: { type: 'string', maxLength: 600, description: 'Only what the family member told you from their own knowledge. Never made up: it is shown as their word.' },
      tradition: { type: 'boolean', description: 'With `told`: handed down; needed for who died before the member was born.' },
    },
    additionalProperties: false,
  },
});
export const FILE_OF_SCANS = 'One of `scans` ("scans[0]"), or a file the family member gave you: what it is and who keeps it.';

const refuse = (code: string, message: string): never => {
  throw new ProfileError(400, code, message);
};

/** The sources of one finding, for the core. `scans`: how many come with it; `attached`: the files the member attached on the site. Throws ProfileError. */
export function sourcesOf(v: unknown, where: string, opts: { shared?: readonly SourceRef[]; scans?: unknown; attached?: unknown } = {}): SourceRef[] {
  const scans = Array.isArray(opts.scans) ? opts.scans : [];
  const attached = Array.isArray(opts.attached) ? opts.attached : [];
  return readCited(v, where, refuse, {
    ...(opts.shared ? { shared: byRef(opts.shared) } : {}),
    file: (named) => {
      const n = /^scans\[(\d{1,2})\]$/.exec(named)?.[1];
      const scan = n === undefined ? undefined : (scans[Number(n)] as { description?: unknown } | undefined);
      if (scan) return `The scan sent with it: ${typeof scan.description === 'string' ? scan.description : named}`;
      return attached.includes(named) ? `A file attached on the site (${named})` : null;
    },
  });
}

// ---------------------------------------------------------------------------------------------
// refusals
// ---------------------------------------------------------------------------------------------

/** What to do about each refusal. */
export const FIXES: Record<string, string> = {
  source_required: KINDS_HELP,
  told_before_their_time: 'Mark it "tradition": true if the family member says it was handed down, or cite a record.',
  why_needed: 'Add `note` to this change.',
  reason_required: 'Add `reason`: 3 to 300 characters saying why it should go.',
  not_found: 'Read get_person_for_update again and use an id it gives.',
  nothing_changes: 'Leave this change out.',
  already_pending: 'Do not send it again. The family member can withdraw the waiting one under "My suggestions" on the site.',
  duplicate_in_set: 'Keep one of the two.',
  unusual_dates: 'Check the dates against the sources; if they are right, add "allowUnusual": true.',
  already_married: 'Check the sources; if both are right, add "allowUnusual": true, or record how the earlier marriage ended.',
  namesake_exists: 'Open the people named with get_person. If it is one of them, use their id ("other": {"personId": …}). If it is none of them, say so with their ids: "notTheSameAs": ["…"].',
  street_address: 'Give the town or village only.',
  branch_closed: 'Leave this person out: nobody in their branch has opened it for research.',
  set_closed: 'Leave `set_id` out.',
};

/** Which limit was met, how much it is, and when there is room again. */
function limitOf(code: string, message: string, nowMs: number): string {
  const LIMITS: Record<string, string> = {
    too_many_sets: `${SETS_PER_DAY} sets a day, ${MAX_SETS_WAITING} of them waiting at once`,
    too_many_changes: `${OTHERS_CHANGES_PER_DAY} people or changes a day sent outside a set, ${OWN_CHANGES_PER_DAY} changes a day to one's own page`,
    too_many_pending: `${MAX_PENDING_PER_USER} findings waiting at once`,
    too_many_uploads: `${UPLOADS_PER_DAY} files a day`,
  };
  if (!LIMITS[code]) return '';
  const daily = /\b(?:today|daily|one day)\b/i.test(message);
  const hours = Math.ceil((86_400_000 - (nowMs % 86_400_000)) / 3_600_000);
  return ` The limit: ${LIMITS[code]}. ${daily ? `The day's count starts again at 00:00 UTC, in ${hours === 1 ? 'less than an hour' : `about ${hours} hours`}. Keep what you have and send it then.` : 'There is room again when a reviewer has decided some of them.'}`;
}

/** A refusal of the whole call, in words the model can act on; anything unexpected is thrown on. */
export function refusal(e: unknown, nowMs: number, at?: string): never {
  if (!(e instanceof ProfileError) && !(e instanceof SuggestionError)) throw e;
  // (a message that names its place itself begins with it)
  const argument = /^([a-z_]+(?:\[\d+\](?:\.[a-z]+(?:\[\d+\])?)?)?): /i.exec(e.message)?.[1] ?? (e.code === 'source_required' ? 'sources' : at);
  const told = { code: e.code, ...(argument ? { argument } : {}) };
  if (e.code === 'branch_closed') {
    throw new ToolError(`Refused (branch_closed): ${e.message} Nothing was submitted. Do not research this branch further and do not send this again. Tell the family member that research here has to be opened by someone in that branch; nobody, including administrators, can bypass this. list_open_branches shows where research is welcome.`, told);
  }
  const fix = FIXES[e.code];
  throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.${fix && !e.message.includes(fix) ? ` ${fix}` : ''}${limitOf(e.code, e.message, nowMs)}`, told);
}

/** Warnings as an answer gives them; nothing when there are none. */
export const warnings = (list: readonly (Warning & { at?: string })[] | undefined): Record<string, unknown> => (list?.length ? { warnings: list } : {});

export const DRY_RUN = { type: 'boolean', description: 'true: check everything and say what would happen; nothing is sent, no file fetched.' } as const;
export const DRY_SAID = 'Nothing was sent: this is what would happen. Send the same call without dry_run to do it.';
