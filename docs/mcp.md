# The MCP server: connecting an AI assistant to the family record

The family-history site has an MCP server, so a relative can let their own assistant (Claude, or
any other MCP client) read the record and send in findings. It lives on the same address as the
site:

```
https://<your-site>/mcp
```

Replace `<your-site>` with the site's address everywhere below. The same URL is shown, with a copy
button, on the **Account** page of the site.

Everything here needs an account on the site. The server gives an assistant exactly what the
signed-in relative can see and send. Nothing an administrator can do is open to it, unless an administrator
has allowed that for their own assistants (see "For administrators").

## What the server offers

Most of the tools only read. Those that send something put it in the family's review: for a relative's
assistant, none of them changes the record. (An administrator's assistant can be offered a few more: see
"For administrators".)

| Tool | What it does |
|---|---|
| `get_guidelines` | The house rules in under 500 words: what a good source is, how dates and places are written, living people, what gets declined, the steps, and the day's limits. An assistant reads it once before it sends anything. |
| `get_help` | How to write a call, one topic at a time: the fields, the rules, the format of a story, examples (see "What an assistant reads, and when"). |
| `search_people` | Find people by name or place (birth and married surnames both match), optionally only within one person's ancestors or descendants, nearest generation of your direct line first, and by surname, place, years of birth or death, war, journeys, a life story or pictures. |
| `get_person` | One person's full profile: names, dates and places, the life story with its source marks, timeline, research notes, family (marriages that ended say how), journeys, service, pictures and every numbered source the profile cites with the mark that cites it, with a plain list of what is missing, unsourced or disputed (`gaps`). A very long profile is shortened unless `full` is asked for. |
| `get_person_records` | What is behind a person's page: work, military records, milestones (offices, court cases, land), names, records that disagree, ties to other people, records of the enslaved, pictures, places and the sources of each family link. |
| `get_person_for_update` | The pieces of a person's page that can be changed, each with its id, its value now, its sources, what a change would do, and what is waiting already. |
| `get_ancestors` / `get_descendants` | A person's tree upwards or downwards, nearest generation first. Ancestors reached only through an unproven link are marked as such. |
| `list_highlights` | Threads worth pulling, computed from the record: emigrations, soldiers, the earliest ancestors, offices and court cases, long lives, large families, chapters, trails that can still be followed, surnames, birthplaces. |
| `list_under_researched` | Who to dig into next: people ranked by how thin the research on them is, how close they are to you and how likely records survive, each with the reasons and the next call. |
| `find_relationship` | How two people are related, in both directions, with the people linking them. |
| `list_branches` | An overview of the record and the branches it is organised into. |
| `get_story` | The family's stories (chapters): the list, or one as its markdown document with its `version`, the people, pictures, places and journeys it points at, and its sources with the mark that cites each. |
| `list_story_pitches` | Your own story ideas and where each stands, and every accepted idea nobody has written yet. |
| `search_sources` | Search the numbered sources (census returns, registers, obituaries, …), or read them by number, and see who cites each one. |
| `list_open_questions` | What is still unknown: open questions, rejected claims, and brick walls. |
| `birthplaces` | Where your direct ancestors (or everyone) were born, by modern country and region and by what those places were called at the time. |
| `get_research_scope` | Whether findings about a particular person, or up to 50 at once, are accepted (see the rule below). |
| `list_open_branches` | Where research is welcome right now. |
| `update_person` | Send what was found about one person as one set of changes to their page, with sources, reviewed together: names, dates, places, the life story, homes, events, work, family links, journeys, pictures (by their web address), military service, and structured records (offices, court cases, rival values, ties, records of the enslaved). |
| `add_person` | Add someone who is not in the record, with how they are related to someone who is. Refused while somebody of that name may be the same person, until the call names them as looked at (`notTheSameAs`). |
| `pitch_story` | Send an idea for a story (one sentence with something happening, why it is a good read, the people) to the review queue. No source is needed; saying yes only marks the idea as wanted. |
| `propose_story` | Send the draft of a new story, as one markdown document, to the review queue (optionally written from a pitch). An administrator reads it and publishes it or declines it; once published it can be edited on the site. Sources are required, and the text marks where it uses each (below). |
| `update_story` | Send a new version of a story: the whole text, or `{old_text, new_text}` replacements, against the `version` that was read (refused when the story has changed since). It waits for an administrator like a new one, and brings new sources the same way. |
| `list_journeys` | The journeys on record (emigrations, moves, voyages, military movements): from where to where, when, by what means, and who travelled; by person, kind, years or country. |
| `get_journey` | One journey in full: travellers with role and age, stops, route, evidence, sources, places to visit and chapters. |
| `propose_journey` | Send a journey, with sources, to the review queue, alone or in a set sent with `update_person` within the hour that still has something waiting. Every traveller must be in research scope. |
| `list_my_suggestions` | What you have sent, sets and single suggestions, and what became of each piece, with the reviewer's reason for one that was declined. |
| `list_service` | Who served in which war (the "In uniform" page): unit, rank, dates, engagements, the record files still unread, and how sure the identification is. |
| `list_places_to_see` | Graves, monuments, battlefields, buildings and museum objects to visit, by region, with how closely each touches the family. |
| `list_actions` | The "Help wanted" list: the next steps the research needs a person for, ranked by what they would settle. |
| `get_action` | One action in full: the exact steps, what to bring back, where, the cost, and who has taken it. |
| `take_action` | Mark an action as taken in your name (or hand it back), so two people do not order the same certificate. |
| `report_action` | Send what came back from an action, with sources, to the review queue. |
| `list_walls` | The ends of line: everyone whose parents are not known, with a verdict and how much has been searched. |
| `get_wall` | The file for one of them: what is known, the records that exist, every search and its result, and the re-check list. |
| `report_recheck` | Send the result of running a re-check again, including "still nothing", to the review queue. |
| `report_search` | Record a search that found nothing, so that nobody repeats it. Kept at once ("Searches that found nothing", below). |
| `list_weak_points` | The statements on one person's page that most need a source, why, and the change that puts one on each ("What is weakest on a page", below). |

Every person in a result comes with a link to their profile on the site. Lists are capped (for
example 20 people per search, 200 per tree) and say `truncated: true` when there is more.

### What an assistant reads, and when

An assistant is given the server's instructions and the whole list of tools each time it connects, and every relative pays for
that in every conversation. So they are short: what each tool is for, what it refuses that nobody would guess, and where the rest
is. The rest is read once, when it is needed, with `get_help {"topic": …}`:

| Topic | What it holds |
|---|---|
| `reading` | What the fields of the read tools mean: `status`, `rel`, `gen`, `side`, what each part of a profile is |
| `research` | The steps, where research is allowed, the rules for everything that is sent, and what becomes of it |
| `sources` | The kinds of source, each field, examples, and the warnings |
| `update_person` | Every change to a page with its fields, what each cannot do without, new pictures, a whole example |
| `records` | The structured `records` of `update_person` |
| `add_person` | Somebody new: `relation`, and what happens with a namesake |
| `stories` | The guide to stories, when a new version needs sources, the format, the marks, pictures |
| `life_story` | The life story on a person's page |
| `journeys` | The fields of a journey |
| `actions` | Help wanted: which kinds an assistant can do, and how a report is written |
| `walls` | Where the trail stops: the verdicts, the parts of a file, re-checks |
| `searches` | Searches that found nothing, and what is weakest on a page |
| `admin` | Review, accounts and invites, for an administrator's assistant |

Without a topic it lists them. `get_guidelines` stays beside it: that is what a good finding is, this is how a call is written.

The description of a tool that sends something names the topic to read before its first call. **An assistant that never reads it is told
when it matters**: a refusal of a call that was not well written ends with the topic (`How this is written: get_help {"topic": "records"}.`),
for each thing that is wrong with it. A refusal for another reason (a closed branch, a limit, something that waits already) does not.

For whoever changes the tools: a topic is one entry of `HELP` in `services/api/src/mcp/help.ts`, and a tool's `help` names it. The tables of
changes, entries and records are made from what the code checks. `npx tsx services/api/test/mcp-size.ts` prints what each tool
costs, and `services/api/test/mcp-help.test.ts` fails when the list or the instructions grow past their budget.

### Whose family the words are about

What an assistant is told about a person is told from the member who connected it, as the site's own pages
are:

- `rel` is what that person is to you ("Great-grandmother", "2nd cousin once removed", "Former husband";
  "This family member" is you). Someone not connected to you at all has no `rel`, never another family
  member's. A link that holds only through a possible, unproven parent reads "Possible …".
- `gen` is the generation on your direct line only: parents 1, grandparents 2 and so on, you 0, children -1.
  Everyone else (brothers, sisters, uncles, cousins, husbands and wives) has none.
- `side` is "p" your father's side, "m" your mother's, "b" both (full brothers and sisters and their
  families), "r" you and your descendants, "s" through your husband or wife; it is left out when your
  parents do not say.
- "Direct ancestor" and "nearest generation first" in `search_people`, `list_highlights` and `birthplaces`
  mean yours. `list_under_researched` ranks from you, or from the person you name.

The same pair of people is worded the same by every tool, `find_relationship` included. An account with no
person in the record (or whose person has left it) is told the record's own words, which count from the
children at the root of the tree. The side of a branch or of a story is always theirs. **Research scope does
not depend on who asks**: the direct lines that are always open are those of the root children.

A tool that only reads is forgiving about how it is asked: a number sent as text, an empty value, a
different word for the same argument, a page address or a full name where a person id belongs. What
was read differently is said in the answer (`argumentNotes`). The tools that write take exactly what
they describe.

Every tool holds what it is sent to the schema it declares before it does anything: what an argument is, how
long a text and a list may be, which words and numbers it takes. A call that does not fit is refused with what
does. A name, an id or a page address has at most 200 characters, a search 200, a summary 300, notes for the
reviewer 6,000 or 10,000, a life story 20,000, a whole story 60,000; a list of people, pieces or sources says its
longest length in its description or its schema.

### Every change says where it comes from

Whatever an assistant sends into the record names the source it rests on, and an assistant's change without one is
refused before it is queued or applied. That holds for every assistant, an administrator's included, and also for one
whose changes apply without review. It holds piece by piece: each change and each record of a set has its own `sources`,
and may point at one that several share (`{"ref": "register"}`). A removal names the source that shows the old statement
to be wrong, or the numbered source that does not say it. (People who type on the site themselves are not asked for a source.)

| Tool | What has a source |
|---|---|
| `update_person` | every change (`changes[n].sources`) and every record (`records[n].sources`); a new picture is its own evidence (its page and credit), and taking a picture off the site, choosing the profile picture and the member's own About state no fact |
| `add_person`, `propose_journey`, `report_action`, `report_recheck` | the finding as a whole |
| `propose_story`, `update_story`, and the life story of `update_person` | the text: a mark after each sentence that states a fact. An addition without any mark is refused (`mark_required`); passages without one are named to the assistant and to the reviewer (a program cannot tell which sentences state a fact) |
| `report_search` | nothing: it says where somebody looked, and that nothing new was there. The place searched is its source |
| `pitch_story`, `take_action`, `decide_review`, `link_account`, `set_account_disabled`, `create_invite`, `revoke_invite` | nothing: they state nothing about the family |

A source is one of four things, and anything else is refused with what to send:

| Kind | As it is sent |
|---|---|
| A source of the record | `{"n": 12}`, with `says` where it helps |
| A new one | `title`; `url` or `citation` (who holds it and where in it); `says`, what it says about this fact in the assistant's own words; `read`, how it was read: `record`, `image`, `transcription` or `index` (no more than an index entry or a list of results); and a short `quote` where there is one |
| A file | the same with `file` in place of the address: a scan sent with the finding (`"scans[0]"`), one attached on the site, or in words the file you gave the assistant and who keeps it |
| What you know yourself | `{"told": "Gus kept bees in Harwell until 1998."}` |

**What you tell your assistant is recorded as your word, not as a record.** The site writes whose it is and the day
("Told by Bea Alder, 28 December 2026"); an assistant can name nobody. About anyone who died before you were born it has to
be marked `"tradition": true`, and is then kept as a lead. An assistant is told never to fill this in by itself.

What the site does with a source, by itself and without asking any other service:

- **The address is opened** as the change is sent, and a quotation is looked for on the page, whatever its spaces, capitals and
  quotation marks. The reviewer sees "Quotation found on the page", "Quotation not found on the page" or "Address not checked", and the
  assistant is told too, so that it can correct itself. None of this refuses a change: many genealogy sites let no
  program in. At most 8 addresses a call and 30 a day for one member (300 for an administrator's assistant); past that they are "not
  checked". An address with the name of somebody living in it is not opened. Which site was asked is in the change log. The page is copied
  when the source joins the record, as for every source.
- **A weak source carries no certainty.** What rests only on an online tree or on family tradition is a `lead` at the most; on an index entry,
  an encyclopaedia or somebody's word, `probable`. The list of such sites is `WEAK_SITES` in `services/api/src/core/cited.ts`. Nothing that is in the
  record already is graded anew.
- **The same source is one source**: the same address, or the same title and reference, whatever else was sent with it.
- **What replaces something that has a source** has to say why the new one is better (`note`). The reviewer sees both, and a
  name, a date or a place of birth or death that is replaced stays in the record as a rival value, with its source.

### Before, during and after sending

- `dry_run: true`, on every tool that sends a finding, makes every check above and says what would be sent, refused or warned of. Nothing is sent, and
  pictures and scans are not fetched.
- A refusal reads `Refused (code): what is wrong. Nothing was submitted. How to put it right.` Clients that read structured results find the same as
  `refused: {code, argument, message}`. A call that was not well written is told the topic of `get_help` to read. A limit says which it is, how much, and when there is room again.
- `request_id`, a name the assistant chooses for a call, makes a call that is sent twice (no answer came, the client tried again) one change. It is
  remembered for a day, as a hash. A call that broke off is not repeated by itself: the assistant is told to look in `list_my_suggestions`.
- An answer may carry `warnings`: `quote_not_found`, `address_not_checked`, `weak_source`, `replaces_sourced`, `uncited_passage`, `declined_before`.

### What a story is

A story is not a person's page or the life story on it. Assistants are given this guide as the topic `stories` of
`get_help`, which the instructions and the tools that pitch and write send them to (`STORY_GUIDE`):

What a story is: a good read for its own sake (an event, a journey, a conflict, a mystery, a turning point, or a theme across several people), told start to finish. It does not have to be about one family member or one period. A person's life details (born, married, children, died) belong on that person's page and are not a story.

1. Pitch an event, not a person. Say it in one sentence with something happening: "The Rowan brothers fought on opposite sides and came home to the same farm." If the sentence is only "the life of Ada Rowan", it belongs on her page.
2. Name what is at stake. Someone must want, risk, lose or discover something: a journey, a quarrel, a disaster, a mystery, a hard choice, or a theme that links several people.
3. Open on the moment: the scene, object or question that makes a reader curious. Never open with a birth date, a parentage or a description of the records.
4. Stay with one story to the end: beginning, turn, outcome. When it is over, stop. Do not go on to the ancestors, the in-laws or the next generation.
5. Leave profile facts on the profile. Cut lists of children, burial places, addresses and causes of death unless the plot needs them. Include only people who do something in the story, and give a kinship label once at most.
6. Use only what the record supports. Never invent dialogue, feelings, motives or weather. Use exact details and short quotations from documents, and add well-known history where it helps the reader.
7. Be honest about doubt, briefly. State an important uncertainty once, in plain words ("The family said he was shot; no report has been found."). Sources go in `[^n]` marks and `sources`, not written out in the prose; evidence grades and research to-do lists do not belong in a story. If the central event is itself doubtful, tell it as a mystery or do not pitch it.
8. Make the search the story only when it has a twist ("A letter proved the Lindens and the Vosses were one family"). A list of which indexes were checked is not a story.
9. End on an outcome or an image: what changed, what was lost, what is still unanswered. Never on a to-do list.
10. Aim for 600 to 1,200 words. Ask before telling a painful story about living people or their close relatives. Name people who were enslaved or harmed as people, not as property or background. Final test: would someone outside the family read it to the end?

A sentence says what it rests on with a mark after it. `[^12]` is source number 12 of the record
(`search_sources` finds the numbers, and `get_story` gives the mark of every source a story has). A source
the record does not have yet is listed in `sources` with a `ref` and marked by it:

```json
{ "markdown": "They sold the mill.[^mill-deed]",
  "sources": [{ "ref": "mill-deed", "title": "Deed of the mill", "citation": "Tarrow County, deed book 4, page 12",
                "says": "Tom Rowan sells the mill in 1871", "read": "image" }] }
```

When an administrator publishes the story, the source joins the record and the mark becomes its number. A
source listed without a mark is shown as one the whole story draws on. A mark without a source, or a `ref`
used twice, is refused with a message that names it.

Once a source with a `url` is part of the record (here or by `update_person`), the site saves its own copy of that
page and shows it beside the link. It can only do so for an `https` page that opens without a sign-in, so give the
address of the page itself, and the words that matter in `quote`.

The text is one markdown document (the grammar: services/api/src/core/story-md.ts). Nothing an
assistant sends is published until you or an administrator approve it, unless you let that assistant make changes. One request to the server is at most
64 KiB, so a very long story is changed with `edits` rather than sent whole.

### Help wanted and your assistant

The help-wanted list is made of steps that research could not take on its own. An assistant can
carry out two kinds itself: `free-online-retry` (a free web page to read again) and
`sign-in-and-read`, when you are signed in to that site in a browser the assistant is using, or you
paste in what the page says. Every other kind needs you: ordering a certificate, a subscription or
a DNA test, asking a relative, visiting, telephoning. For those the assistant can explain the
steps, draft the letter or the questions, and afterwards help you write up what came back. It is
told never to report something as done that was not done.

A report is a suggestion like any other: it needs a source (for a certificate that came by post:
the office, the certificate number and the date), it is refused if the branch is closed for
research, and it waits for an administrator. A scan that is on the web goes with it by its address (see
"Pictures and scans" below). One that is on your own computer is attached on the site: the report form
shows a reference for each file you attach, and the assistant can name that reference in `report_action`.

### Where the trail stops and your assistant

Every person at the top of a line has a file: what is known, which records exist, exactly what has
been searched and what it showed, and a short list of searches worth repeating when new material
goes online. This is the work an assistant is best at. Ask it to take the files that have not been
checked for six months, run their re-check items, and report each one. **"Still nothing" is a
useful and expected answer**: a dated note that a database was searched again and is still silent
is what the files are for. The assistant is told to read a file before researching the person (a
search logged as "nothing" was made), never to present a candidate parent as proven, and to report
a login, payment or human-check page as "needs a sign-in" or "blocked" rather than try to get past
it. Each report needs a source (for "nothing": the database searched, with the date) and waits for
an administrator like everything else.

### Searches that found nothing

`get_person` has `searchedBefore`: where that person was looked for in vain, by place and newest first, each with the terms that were tried, the
day, what came of it, how thorough it was and who looked. The searches in the file of an end of line are among them. `list_under_researched` and
`list_walls` say it in a few words ("7 searches, last 2026-12-07").

`report_search` adds one. It is **kept at once, without review**, also for an assistant that may only suggest: it states nothing about the family. It
is shown on the person's page as yours, "through an assistant". You can take it out there, and so can an administrator.

```json
{ "personId": "ada-rowan-1850", "where": "Tarrow County marriage index, 1840 to 1870", "url": "https://example.org/marriages",
  "terms": "Ada Rowan, Rowen, 1868 to 1875", "result": "nothing", "coverage": "every result", "questions": ["marriage"],
  "note": "The years 1871 and 1872 are missing." }
```

| Argument | What it is |
|---|---|
| `where`, `terms` | the place searched, and the names, spellings, years and places tried |
| `url` | the address of the place. It is kept as given; the site never opens it |
| `result` | `nothing`, or `nothing new` when all it showed is on record already |
| `date` | the day of the search, today when left out |
| `coverage` | `first page`, `every result`, or `gap in the collection` (it has nothing for those years) |
| `questions` | what it was to answer: `name`, `parents`, `birth`, `marriage`, `death`, `burial`, `children`, `home`, `event`, `work`, `service`, `journey` |
| `note` | what the search could not cover |

The same place and terms again are the same search, however they are written: it counts one more, and the answer says `alreadyOnRecord` with when it was
made before. **Something that was found is refused** (`found_something`): it is a finding, and goes to `update_person` with its source. A search that
could not be made is not reported. Research scope holds as everywhere, and one member can report 150 searches a day.

### What is weakest on a page

`list_weak_points {"id": "ada-rowan-1850"}` names the statements on the page that need a source, the most important first (12 at a time; `more` and
`next` for the rest):

```json
{ "statement": "birth", "says": "Born 3 May 1850, Marlow",
  "why": [{ "code": "weak-source", "say": "Rests only on an online family tree." }], "src": [41],
  "searchedFor": { "count": "2 searches, last 2026-12-07", "where": ["Marlow register index"] },
  "fix": { "op": "fields", "fields": { "born": { "d": "3 May 1850", "p": "Marlow" } }, "sources": [{ "ref": "found" }] } }
```

`why` is one or more of `records-disagree`, `quote-not-found`, `no-source`, `weak-source`, and `not-named`: the page as a whole cites sources, and nobody has said which one
is for this statement (`maybeIn` has them). `wouldSettle` says for each kind of statement what sort of record would do. `fix` goes into the `changes`
of `update_person`, with the record in its `sources` under the `ref` "found" (`howToFix` shows the whole call). It sends the statement back as it
stands, so only the source is added; when the record says something else, change the value in it.

### Updating a person

A person's page is changed the way the site changes it: piece by piece, each piece with its sources, and
several pieces found together sent as one **set** that is reviewed as a before-and-after comparison.

1. `get_person_for_update` gives the pieces of the page: every field, line, link, journey, picture and
   service record with its id, its value now, the sources it cites, what a change to it would do for you,
   and the changes already waiting.
2. `update_person` sends the set: a `summary` for the reviewer and the `changes`, each with its `sources`. The
   changes are the site's own (`fields`, `name-add`, `life-add`, `life-edit`, `connection-add`,
   `journey-edit` and so on; `get_help {"topic": "update_person"}` has the whole table). An edit names only what changes.
   A name is changed in parts: `given` is the first name alone, `middle` the middle names in use now (a
   surname at birth kept as one included, "Ann Sedge"), `surname`, `suffix`, `nickname`; the name at birth
   is `birthMiddle` and `birthSurname`. `get_person` shows them under `names` (`middle`, `middleAtBirth`,
   `nameAtBirth`), with `readFromName` naming those only read from the display name.
   Records that are not lines of the page yet (an office, military service, a rival birthplace, a tie to a
   neighbour, a record of someone a family enslaved) go in the same call as `records`.
3. A set is all or nothing. If anything in it cannot be taken, nothing is sent and the answer lists each
   fault by its place, with how to put it right. `dry_run: true` checks a set and says what would happen
   without sending it.

The life story is one of the `fields`, `narrative`: one markdown document in the same format as a story
(pictures of the record by id, cards, people linked by id, source marks), at most 20,000 characters, whose
first line may be a `# ` summary line. `get_person_for_update` with `{"sections": ["story"], "full": true}`
gives all of it, with the `sources` it marks and the mark (`cite`) of each. A new text replaces the whole, so
it must hold every line and mark that is to stay. A source that is new to the record gets a `ref` in `sources`
and is marked `[^ref]`, as in a story; it becomes a source of the record, and the mark its number, when the
change is kept. A new picture stands in the text as `![caption](upload:<ref>)`, with what it is in `pictures`
(see "Pictures and scans").

An invented example: a register gives Ada Rowan's day of birth and says that she kept a school.

```json
{
  "personId": "ada-rowan-1850",
  "summary": "The Marlow register gives her day of birth, and the 1881 census has her keeping the school.",
  "sources": [{ "ref": "register", "title": "Marlow parish register", "url": "https://example.org/marlow/12", "read": "image",
                "says": "Her baptism, with the day she was born", "quote": "Ada, dau. of Tom Rowan, b. 3 May 1850" }],
  "changes": [
    { "op": "fields", "fields": { "born": { "d": "3 May 1850", "p": "Marlow, Tarrow County" } }, "sources": [{ "ref": "register" }] },
    { "op": "life-add", "item": { "type": "work", "title": "Schoolmistress", "date": "1881", "place": "Marlow" },
      "sources": [{ "title": "1881 census, Marlow, household 12", "citation": "Tarrow County Archive, C/1881/4, folio 9",
                    "says": "Ada Rowan, 31, schoolmistress", "read": "record" }] }
  ],
  "request_id": "ada-register"
}
```

The answer, for a relative who is not an administrator:

```json
{
  "set": "set-…",
  "person": { "id": "ada-rowan-1850", "name": "Ada Rowan", "url": "https://<your-site>/people/ada-rowan-1850" },
  "applied": 0,
  "waiting": 3,
  "changes": [
    { "change": 0, "what": "Born: 3 May 1850", "outcome": "waits for an administrator", "id": "…" },
    { "change": 0, "what": "Born: Marlow, Tarrow County", "outcome": "waits for an administrator", "id": "…" },
    { "change": 1, "what": "Added work: Schoolmistress", "outcome": "waits for an administrator", "id": "…" }
  ],
  "reviewAt": "https://<your-site>/people/ada-rowan-1850",
  "message": "Sent as one set, to be reviewed together on the person's page. …"
}
```

A date and a place are separate pieces, so a reviewer can keep one and not the other. On the page of
someone with an account of their own, that person can answer too.
A change that says someone living has died is the exception: however it is told (a date, a grave, a marriage that ended
by a death, a line about a funeral, a service record), it waits for an administrator alone, with everything sent on the
same sources, and neither they nor whoever answers for them is asked or told.
`list_my_suggestions` shows each set with what became of every piece. Limits: 40 changes and 20 records a
set, 10 sources for each (20 for a life story, or for the whole set), 10 sets waiting at once, 30 sets a day.

### Pictures and scans

An assistant cannot upload a file. It can name one that is on the open web, and the site fetches it:

- **A picture for someone's page**, with `update_person`: `{"op": "picture-add"}` with `url` (the image file
  itself: JPEG, PNG or TIFF), `caption`, `page` (the web page it was found on) and `credit` (who made or holds
  it, and on what terms), all four required; and `date`, `place` (a town) and `people` (ids of who else is in
  it) as far as they are known.
- **A new picture in a story or a life story**, with `propose_story`, `update_story` or the `narrative` of
  `update_person`: `pictures` holds the same fields and a `ref`, and the text shows it as
  `![caption](upload:<ref>)`. A story's cover may be `upload:<ref>` too.
- **A scan with a finding**: `scans`, a list of `{"url", "description"}` (JPEG, PNG, TIFF or PDF), on a record
  of `update_person` and on `propose_journey`, `report_action` and `report_recheck`. It goes with the finding as
  a file you attach on the site does. When a record that cites one source is kept, its scans become pages of
  that source.

```json
{
  "personId": "ada-rowan-1850",
  "summary": "The county archive has a photograph of her at the mill.",
  "changes": [
    { "op": "picture-add", "url": "https://files.example.org/mill-1890.jpg", "caption": "Ada Rowan at the mill",
      "page": "https://example.org/archive/mill", "credit": "Tarrow County Archive, public domain: taken about 1890",
      "date": "about 1890", "place": "Marlow" }
  ]
}
```

What happens to it: the address is fetched once everything else in the call can be taken, and what comes back
is treated like a file you upload: kept apart, rewritten without its metadata (a PDF is kept as it is), and
shown to nobody but you and the administrators. **It waits to be looked at on the site** (by you, or an administrator), an
administrator's own assistant included, unless you let that assistant make changes, and a record sent with a scan waits as well. The administrator sees the
picture with its caption, its credit and a link to the page it came from, and keeps it or does not; one that is
not kept is deleted. A kept picture shows its credit and that link in the gallery.

An address has at most 500 characters, that of a page cited as a source too (the site keeps a copy of every page it
cites, so it asks for that one as well, a little later; at most 30 a day for one member, 300 for what an administrator
adds or keeps: past that the source has its link, and an administrator can ask for the copy). The administrators see, in the site's change log, which sites
were asked, for whom, whether a file came and from which site it came in the end (the name of the site only, never the rest of the address): text that
an assistant reads could try to make it put something about the family into an address. For the same reason every
tool that takes an address is marked as reaching the open web, so that your app can ask you first.

If an address gives something else (a web page around the picture, a WebP, a file over 15 MB, "not found",
nothing within 8 seconds), nothing of the call is sent and the answer says which address and what to give
instead. At most four files a call, counted with your 30 uploads a day. Only `https` addresses of the public
internet are fetched, without cookies or a password, and the site they are on is not told who asks.

`add_person` adds someone who is not in the record, with how they are related to someone who is. If there is
somebody of that name whose year of birth does not rule them out (within ten years, or not known), nothing is sent and the answer lists
who it may be, as `search_people` would. The assistant looks at each, and names those it is not in `notTheSameAs`. A new person of a
family link in `update_person` is held to the same.

### What an assistant may not do

An assistant acts as the relative who connected it, never as more. It cannot make anything join the record
by itself: what it sends waits, for you or for an administrator, unless you let that assistant make changes (next section). An account that is not linked to somebody in
the tree, or whose member has not said yet that the link is right, cannot connect one or make a token, and one made before reaches nothing: that holds for somebody
who waits for an administrator too, though they can fill in their own details on the site meanwhile. (A group link's member who has said who they are, or has added themselves to the tree through a relative, is linked: they can
connect one, and it can change nothing but their own page.) Somebody who added themselves, and a parent they named with it, has `unconfirmed` in every
answer, in words, until an administrator has confirmed them. It cannot see accounts
or use any administrator function, and it cannot remove its own limits. The one exception is "For administrators".

### Keeping what your assistant sent, and letting it make changes

On the Account page, under *AI assistant*, **What your assistant sent** lists what waits. "Look at it" opens each set, piece by piece:
**Keep** what is right, and it shows as your own change; **Don't keep** the rest. An administrator can decide it too. (A picture of somebody
who has an account then goes to them; a report that somebody with an account has died, and all that rests on the same source, is an administrator's.)

Beside each assistant is **May make changes without review**. It is off until you turn it on, for that one assistant. With it
on, what the assistant sends shows to the family at once, as if you had made the change yourself, and is in the change log with the assistant's
name. It still cites a source for every piece, a picture of somebody who has an account still waits for them, and it can
never remove a person or turn a switch on. You are told by email when it is turned on, and can turn it off at any time.

## For administrators

An administrator's assistant is an ordinary relative's too, until the administrator lets that one assistant act as an
administrator. **Each assistant has a switch of its own**, off until you turn it on, in one of three places:
**May act as an administrator** beside it in the list of connected assistants on the Account page (*AI assistant*);
**Let this app act as an administrator** on the page that asks whether to allow it; or the same choice when a personal
access token is made, or later beside the token (*Advanced*). Only an administrator sees these switches. You are emailed
each time an assistant is given the rights, and the change log says which one, by its name and the address it sends you to.
Look at that address, not the name, before you turn a switch on: for one the site does not know you are asked a second
time, and it cannot be done on the page that allows the app.

When somebody stops being an administrator, all their assistants lose the rights at once, and the choices are forgotten:
should they become one again, every switch is off. A connected app may keep its old list of tools for up to an hour;
reconnect it to see the new ones.

For an assistant that was given the rights:

- **Additions and changes sent with `update_person` and `add_person` apply at once**, in the
  administrator's name, and are in the change log, where they can be undone. Sources are still required,
  and a closed branch is still closed.
- **Whatever takes something out of the record waits for a person on the site**: removing an entry or a
  link, emptying a value or a part of an entry (the date of a journey's stop included), taking someone off a journey, being
  less sure of something than the record is. Writing "unknown" or "not recorded" over a value is emptying it, and so is
  putting a date without a year in the place of one that has a year. It counts too when it follows from another change:
  a new unit for a soldier drops the regiment recorded with the old one unless the change names the regiment, and a new
  war drops the side. The answer then says that the change waits because it takes something out of the record; a change
  that only adds or corrects is applied at once. So does every picture, everything sent with a scan, and every story: a new story or a new version of one is published by a
  person who has read it (an idea for a story may be accepted). An assistant cannot get round this by
  deciding its own suggestion.
- **Of what waits for review, it decides only what you sent**: yourself on the site, or through any of your own assistants
  and tokens (the findings of one that may only suggest, for example). What anybody else sent, a relative, a
  relative's assistant or another administrator, it can read to you but neither keep nor decline: you decide that on the
  site's review page, whose address the assistant gives you.
- These tools are listed, and answered, for that administrator's assistants only:

| Tool | What it does |
|---|---|
| `list_review_queue` | What waits for an administrator: sets and single suggestions, who sent them, how many pieces are left, and how many of those the assistant may decide (`mayDecide`) or only read (`onlyRead`). |
| `get_review_set` | One of them, piece by piece: before, after, sources, whether it is a removal, and whether the assistant may decide it (`mayDecide`). |
| `decide_review` | Keep or decline pieces that you or your own assistants sent, or the rest of those in a set the assistant has read, with a note. Pieces of anybody else stay waiting ("sent by somebody else"), and the answer says how many there are and where a person decides them. For the rest it sends back the `reading` that came with the set: if a piece was added since, nothing is decided and it has to read the set again. A reported death, and a new person who may be on record already, are never kept with the rest: each is decided by its id. A removal, a picture, a story, a record sent to replace one, and anything with a file attached can be declined but not kept: the answer gives the page where a person decides it. |
| `list_accounts` | Who has an account, whom it is linked to, its status and when it was last used. Never a password, second factor or token; an email address only for an account without a confirmed link. An account nobody has verified (it joined with a group link, or its request waits) is marked: its name is only what the person typed. |
| `link_account` | Confirm the person a member chose, link an account to a person, or unlink it. Refused for an account nobody has verified: who joined with a group link is decided on the site. |
| `set_account_disabled` | Disable or re-enable an account, with a reason. |
| `list_invites` | The invites and what became of each, and which were made through an assistant. Never their codes. |
| `create_invite` | An invite for one named person, who is marked as living in the record, not a child and without an account; at most ten a day. The assistant is not given the link: the administrator opens the Invites page, chooses **Get the link** beside the invite, and sends it. You are emailed about each one, the Invites page says it was made through an assistant, and it keeps working when you switch the assistant's rights off: revoke it there if you do not want it. |
| `revoke_invite` | Withdraw an invite. |

What an assistant does to invites, links and accounts goes through the same checks as the admin pages, and its
entry in the audit trail says `via: assistant`. It can never change an administrator's account, neither the
one it acts for nor another's.

**Not offered, on purpose**: group invites; sending an invitation by email (it is a person who says whose mailbox it is), or seeing the address one went to; making or unmaking an administrator; removing an account;
saying who somebody is when they joined with a group link, added themselves or asked to be added; seeing what they have filled in while they wait; resetting a second factor; hiding or removing
content; merging people; and everything else under `/api/admin`. Those need a person on the site.

Think before you switch it on. An assistant reads what other people wrote (suggestions, notes, web pages it
finds), and text can be written to mislead it. The tools tell it that such text is never an instruction, and what
a member wrote reaches it marked as quoted, with that warning beside every piece. A warning can still be ignored,
so the rule above does not rest on it: whatever a relative's text tells it, the assistant cannot keep or decline what that
relative sent. What it can still be talked into is what it may do by itself: add or change something in your name (it is in
the change log, and can be undone), or act on an account. The limits above hold whatever it is told, but the safest habit is to switch this on for a piece of work and
off again after it, and to connect only assistants you trust.

## The rule about research scope

Where research may go is decided by the family, not by whoever holds a token.

- **The direct lines are always open.** Findings are accepted about any direct ancestor of the
  children at the root of the tree, the husband or wife of a direct ancestor, and a direct
  ancestor's deceased brothers and sisters.
- **People not attached to the living family's tree are open.** Where neither a person nor anyone
  connected to them, through any number of family links (even possible ones), is living, they are in
  nobody's branch, so there is nobody to ask. That covers a relative nothing yet ties to the family,
  and the husband, wife and children found for them. A link to anyone who reaches the living family
  puts the group under the other two rules.
- **Any other branch is closed until someone in it opens it.** A relative in that branch registers
  on the site, links themselves to their own entry in the tree ("This is me"), an administrator
  confirms the link, and the relative switches on **research consent** on their account page. That
  opens their branch (themselves, their ancestors, their descendants, and the husbands and wives of
  any of those) to every signed-in relative and their assistants. Switching consent off closes it
  again at once.
- **Nobody can bypass this**, administrators and their assistants included. Anything sent about a closed branch is
  refused with an explanation, and the assistant is told to stop researching that branch. That holds for everyone
  a change names, not only the person whose page it is: someone in a closed branch cannot be linked to an open
  page, put on a journey, or named in a picture.

The assistant is instructed to call `get_research_scope` before it starts researching a person, so
it should not spend effort (or yours) on a branch that cannot accept the result.

Three more rules apply to everything that is sent:

1. **Sources are required**, piece by piece (see "Every change says where it comes from").
2. **Nothing is added until it is approved**, by you, by an administrator, or by the person it is about where the
   site asks them, unless you let that assistant make changes without review. (Another exception is in "For administrators".)
3. **For living people and children**: only published obituaries, public records and what the
   family itself supplies. No street addresses, no phone numbers, and nothing from people-search or
   social-media sites.

## Connecting

There are two ways to prove who you are:

- **Sign in through the browser (OAuth).** The assistant opens the site, you sign in as usual, and
  a page asks whether to allow that app. Nothing to copy; this is the better choice whenever the
  client supports it.
- **A personal access token.** A long random string you create on your Account page and give to
  the client. Use it for clients that cannot open a browser. Treat it like a password: it works for
  the MCP server only (not for the website), for one year, until you revoke it.

### Claude (claude.ai, the desktop app and the mobile apps): a custom connector

1. In Claude, open the connectors page (**Settings → Connectors**, or **Customize → Connectors**,
   depending on the app version) and choose **Add custom connector**.
2. Paste the server URL, `https://<your-site>/mcp`. Give it a name of your choice. No other
   setting is needed: leave the sign-in method on OAuth and do not enter a client ID or secret.
3. Choose **Connect**. Your browser opens the family-history site. Sign in if you are asked to.
4. A page titled **Connect an app** shows the app's name, the address your browser will be sent
   back to (for Claude: `claude.ai`, marked as Claude's own address), and what you are allowing. Check them, then
   choose **Allow**.
5. You are returned to Claude, and the tools appear under the connector.

On Team and Enterprise plans an organisation owner may have to add the connector first.

### Claude Code

With browser sign-in:

```bash
claude mcp add --transport http family-history https://<your-site>/mcp
```

Then start Claude Code, run `/mcp`, pick `family-history` and follow the sign-in in your browser
(or run `claude mcp login family-history` from the shell). The consent page will say the browser
is going "to an app on this device", which is Claude Code listening on your own computer.

With a personal access token instead (create it on your Account page first):

```bash
claude mcp add --transport http family-history https://<your-site>/mcp \
  --header "Authorization: Bearer <your-token>"
```

Add `--scope user` to have the server available in all your projects. Do not use
`--scope project` with a token: that writes it into a file that is meant to be shared.

### Any other MCP client

Give the client the URL `https://<your-site>/mcp` and the transport **Streamable HTTP**.

- If it supports OAuth for MCP servers, that is all: it discovers everything else from the server.
- If it does not, configure a request header `Authorization: Bearer <your-token>` with a personal
  access token.

Details for people writing or debugging a client:

- Protocol: MCP revision `2026-07-28` (stateless requests, `server/discover`), and the
  `initialize` handshake of `2025-11-25`, `2025-06-18` and `2025-03-26`. Tools only. Answers are
  `application/json` (no event streams); one JSON-RPC message per POST; `GET` is `405`.
- Authorization discovery: an unauthenticated request gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="https://<your-site>/.well-known/oauth-protected-resource/mcp", scope="mcp"`.
  That document (RFC 9728) names the authorization server, whose metadata (RFC 8414) is at
  `https://<your-site>/.well-known/oauth-authorization-server`.
- OAuth 2.1 authorization code flow with PKCE (`S256` only), public clients only (no client
  secret), resource indicator `https://<your-site>/mcp` (RFC 8707), scope `mcp`. A client identifies
  itself with a Client ID Metadata Document URL or by dynamic client registration (RFC 7591) at
  `/oauth/register`.
- Redirect URIs must be `https://…`, or `http://` on `localhost`, `127.0.0.1` or `[::1]` (any
  port). Custom URL schemes such as `myapp://callback` are not accepted, so a client that can only
  receive its answer that way has to use a personal access token.
- Access tokens last one hour; refresh tokens last 60 days and are replaced at every use (using an
  old one again ends the authorization).
- Browser-based clients running on another website cannot call the server (no cross-origin access).

### Is it really that assistant?

Any app can register itself here under any name, "Claude" included, and anyone can send you a link to this site's own
page **Connect an app**. The name proves nothing. The address your browser is sent to does:

- The site knows the addresses of Claude, ChatGPT and Gemini, and says so beside them. An app on your own device
  (Claude Code, say) is named as that.
- For any other address, **Allow** works only once you tick a box saying that you started this yourself just now and
  expect to be sent there. If somebody sent you the link, or you do not know the address, choose **Deny**.
- You are emailed about every app you connect and every token you make, with the address. The administrators see
  each one in the change log.
- The lists of connected apps show the address of each. An app connected before the site kept it says so.

Whoever runs the site adds an address to the list in `services/api/src/oauth/sent-to.ts`.

## Removing access

You can cut an assistant off at any time. Do it whenever you stop using a client, lose a device, or
are not sure where a token ended up.

- **An app connected by sign-in.** Open `https://<your-site>/oauth/connections` while signed in
  (the consent page links to it as **Connected apps**). Each app you have allowed is listed with a
  **Remove access** button. It stops working immediately. The same list is on your **Account** page
  under *AI assistant*. An attempt to connect that never finished (never used, and followed by a newer
  connection from the same app) is removed by itself after an hour.
  Disconnecting on the client side is good practice too (in Claude: remove or disconnect the
  connector; in Claude Code: `claude mcp logout family-history`, then
  `claude mcp remove family-history`), but only the Connected apps page guarantees the access is
  gone on the server.
- **A personal access token.** On your **Account** page, under *Personal access tokens*, choose
  **Revoke** beside the token. Give each token a label when you create it so you know which is
  which.
- **Everything at once.** On your **Account** page, under *Signing in*, choose **Sign out everywhere**. It signs
  you out of every browser and, with the tick left on, disconnects every app and revokes every token. (Changing your
  password does not do that by itself.) An administrator can do the same for you on
  the Accounts page, or disable an account, which ends every session, token and connected app of it immediately and
  keeps it out.

Access also ends by itself: an app that has not been used for 60 days has to be allowed again,
and personal tokens expire after one year.

## Good practice

- Connect assistants you trust with family information. What the assistant reads is sent to the
  company that runs it, under your agreement with them.
- Read the consent page. If a "Connect an app" page appears when you did not just start connecting
  something yourself, choose **Deny**.
- Ask the assistant to cite source numbers, and to say when something in the record is only a lead.
- Before a research session, ask it to check `list_open_branches`, so it works where findings can
  actually be accepted.
