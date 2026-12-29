# The database

The family record lives in **Aurora DSQL** (PostgreSQL-compatible, serverless, no VPC), in the schema
`fh`. Files (pictures, saved copies of sources, scans, uploads, the nightly export) live in the two
private S3 buckets; the database holds their keys. Nothing of the record is in the repository.
DynamoDB is still there for the things that expire by themselves and nothing else: agent tokens,
OAuth clients and codes, one-time form tokens, sign-ins waiting for their second factor, pending
registration handles, "find me" candidate handles, daily rate counters.

The schema is `db/schema/NNN_name.sql`, plain SQL in the subset PostgreSQL and DSQL share, applied
by `scripts/db-migrate.ts` and recorded in `fh.schema_migration`. Tests and the local dev server run
the same files on PGlite (PostgreSQL in the Node process).

## Rules the code follows because DSQL enforces them

| Rule | Where it is handled |
|---|---|
| A transaction changes at most 3,000 rows and 10 MiB | `db/sync.ts`: a plan of row changes is cut into transactions of at most 1,000 rows and 3 MB (`TX_MAX_ROWS`, `TX_MAX_BYTES`), in an order that keeps every foreign key satisfied at each step. A change made through the site must fit in one (`atomic`). |
| Optimistic concurrency: a conflicting transaction fails at commit with SQLSTATE 40001 | `db/types.ts` `withRetry`: the whole transaction function runs again, up to 6 times, with a randomised wait that doubles (25 ms … 1 s). Transaction functions touch nothing outside the database. |
| One DDL statement per transaction, never DDL with DML | The migration runner sends each statement on its own; every statement is repeatable (`IF NOT EXISTS`). |
| Secondary indexes are built in the background (`CREATE INDEX ASYNC`) | Written that way in the schema. For PostgreSQL the runner drops the word `ASYNC`; on DSQL it waits for each build (`sys.wait_for_job`). |
| No temporary tables, no `TRUNCATE`, no extensions | Not used. Ancestor and descendant walks are done in memory, not with recursive queries. |
| IAM sign-in, TLS required, connections last at most an hour | `db/pg.ts`: a token per new connection (`@aws-sdk/dsql-signer`), certificate checked, pool of 2 kept across warm invocations, connections retired after 50 minutes. |
| A table is restructured by adding, not renaming | `006_life_records.sql` makes `conflict` beside `service_era`, adds the new columns to `service_record`, then drops the old column and the old table (`DROP COLUMN IF EXISTS`, `DROP TABLE IF EXISTS`), so every statement can be repeated. No database of record existed when 004 to 006 were written; one made from 004 alone must be imported again after 006. |
| A constraint is added to an existing table only as `ADD CONSTRAINT … NOT VALID` | `005_journeys.sql` replaces the citation rule that way (drop by name, add `NOT VALID`): it holds for every row written from then on. The rule it replaces is named in `001_tree.sql` so that it can be dropped by name on any database. |
| `ALTER TABLE … ADD COLUMN` takes a name and a type only (no default, no `NOT NULL`, no constraint) | `004_times_stories_tags.sql` adds each new column as a plain nullable column in a statement of its own; the code treats null as the default. New tables carry their constraints in `CREATE TABLE`. |
| Only `admin` manages `public`; other roles need their own schema | Everything is in `fh`. The API signs in as `fh_api` (rows, never the schema), the export as `fh_export` (read only), the function that fetches cited pages as `fh_copier` (`source`, `source_file`, `source_fetch` and `tree_version` only); `003_roles.sql` and `019_source_fetch.sql` create them and the migration script maps each to its Lambda role with `AWS IAM GRANT`. |

Every table has `created_at` and `updated_at`. Values always travel as parameters (`$1`, `$2` …).
`ON CONFLICT` is not used (its `DO UPDATE` form is not confirmed for DSQL): upserts are an `UPDATE`
followed by an `INSERT` when no row changed, inside a transaction.

## Tables

Types: ids are `text`; `jsonb` only where a value is a list or free-form (`detail`,
`biography`, `names_then`, `body`, `details`, `before`/`after`); dates as the record wrote them are
`text` (`"c. 1435"`), with an `integer` year beside them for sorting.

### The tree

**`person`** — one row per human being. Key `id` (the readable id used in links).
`display_name`, `given_names`, `surname` (read from the name, best effort, editable), `birth_surname`
(recorded only, never written by a guess), `nickname` (migration 009), `middle_names` and
`birth_middle_names` (migration 017: the middle names in use now and those at birth; null unless set on
the site, marked `part.middle` and `part.birthMiddle` in `site_fields`; `given_names` is the first name
where `part.given` is marked and otherwise a copy of all the given names in the display name), `name_prefix`,
`name_suffix` (Capt., Rev.; Jr.), `sex` (M, F, U), `birth_date`,
`birth_year`, `birth_qualifier`, `birth_year_to`, `birth_place`, `birth_place_id` → place,
`birth_country`, `birth_region`, `birth_place_then`, `birth_place_quality` (exact, region, guess),
`death_date`, `death_year`, `death_qualifier`, `death_year_to`, `death_place`, `death_place_id`,
`burial_place` and `burial_place_id` (the cemetery), `burial_plot` (the plot within it, kept apart),
`memorial_url` (the grave's page on a memorial site), `visibility`, `lived`, `is_living`, `is_minor`, `grade` (confirmed, probable, lead,
rejected, unknown), `evidence`, `summary`, `biography`, `narrative`, `research_note`, `change_note`, `branch_id` →
branch, `position` (list order), `hidden_at`/`hidden_by`, `import_hash`, `updated_by`.
Also `side`, `years_text`, `relation_label`, `relation_via_id`, `generation`, `possible_generation`,
`step_generation`, `is_new`: **as the research build worked them out for this family's root people**.
(The approved design said generation and relationship labels would be computed in memory. They are
stored because the build derives them with rules and hand-written fallbacks the API does not have,
and the profiles must come back as they went in. Labels between any two people are still computed in
memory.) Indexes: `surname`, `birth_year`, `branch_id`.
Migration 008 adds three columns the import never writes: `about` and `about_by` ("About" on the page,
in the person's or the family's own words, at most 1,200 characters of plain text, and the account that
wrote it) and `site_fields` (`jsonb`): the fields of the person's record changed on the site, each with
when, by whom and what the record held before (`{"born.d": {"at", "by", "was"}, "name": {…}}`;
born, died and buried count part by part). The import keeps the site's value of every marked field
(docs/spec.md, "The import and what was changed on the site"); a change that puts the earlier value back
removes the mark.
Migration 010 adds the life story (docs/spec.md, "Life story in one document"): `narrative` (`text`,
markdown, at most 20,000 characters as the site accepts it), the summary line and paragraphs as one
document, with `summary` and `biography` kept as its older form (derived from it once the story is changed
on the site); and `narrative_research`, the research's document for a story changed on the site, once the
research says something new. Both are nullable and start empty: the API composes the document from the
older columns until the import (`npx tsx scripts/import-workspace.ts`) or a change on the site fills it.
The mark that it was changed on the site is `narrative` in `site_fields`. The text is in the format of a story
(docs/spec.md); the sources it cites are rows of `citation` with `field = 'narrative'`. That needed no migration.

**`hidden_field`** — one field of one person that an administrator has hidden. Key (`person_id`, `field`).

**`parent_link`** — one row per child-and-parent pair. Key (`child_id`, `parent_id`), both → person.
`kind` (birth, adoptive, step, foster), `grade` (confirmed, probable, lead, rejected, alternative,
unknown), `evidence`, `is_possible` (kept beside the child as a possible parent, never drawn as an
ancestor), `step_position`/`step_timing`/`via_parent_id` (set when the pair is, or is also, a step
relation: which marriage, and whether it came after the child's birth), `position`. Index on
`parent_id`. A link graded `rejected` stays as a recorded claim and is left out of the tree.
`origin` (008): `site` when the link was made or last changed on the site (an administrator's editor,
an approved change, a tag request's new person); null: the research's. The import leaves `site` rows
alone, and no writer rewrites or deletes from a person record a `foster` link or one graded `rejected`
(the record has no way to say either).

**`partnership`** — a marriage or partnership. Key `id` (`<a>~<b>`), `person_a_id` < `person_b_id`,
unique together. `kind`, `start_date`, `start_year`, `start_place`, `end_date`, `end_reason`, `end_place` (011), `grade`,
`evidence`, `text_a`/`text_b` (the marriage as each person's own record words it; the two differ in
places), `position_a`/`position_b`. `origin` (008): as for `parent_link`. A partnership graded
`rejected` is not a spouse in the record, and no writer rewrites or deletes it from a person record.

**`event`** — everything dated in a life. Key `id`. `person_id` → person, `kind` (birth, baptism,
residence, work, military, migration, marriage, death, burial, other), `date_text`, `year`,
`end_year`, `place_id` → place, `place_text`, `text`, `origin` (`timeline`: a line of the research's
timeline; `lived`: a home read from the "lived" summary; `self`: added by the person from their
account; `site`: added on the site about someone else, by an administrator; `milestone`: a structured
record, db/facts.ts), `position`, `contributed_by`, `contribution_id`, `review` (pending, approved),
`hidden_at`/`hidden_by`. Index (`person_id`, `year`).

**`place`** — each town, parish or burial ground once. Key `id` (from the normalised name),
`normalised_name` unique ("Spokane, Washington State" is "spokane washington", as "Spokane, Washington" is). `name`, `kind`, `country`, `region`, `latitude`, `longitude`, `names_then`,
`parent_place_id`. Coordinates are never invented: they stay empty until someone records them.

**`source`** — key `id` (`s<number>`), `number` unique (what the site cites it by). `title`, `kind`,
`url`, `says`, `quote`, `checked`, `held_by`, `reference`, `branch_id`, `origin`, `dead_link`,
`wayback_url`, `copy_kept`, `position`, `hidden_at`/`hidden_by`, `import_hash` (null for a source
made on the site: the import never deletes a citation of one), `media_id` (008: a picture of the record
used as the source; not a foreign key; unused until phase 2 of "Edit profile").
A family statement ("I know this myself") is a source of `kind = 'family-statement'`,
`checked = 'statement'`, `access = 'private'`, `origin = 'statement:<author person id>:<YYYY-MM-DD>'`:
one per author per day.

**`source_file`** — the scans and saved copies of a source, in page order. Key `id`. `source_id` →
source, `bucket` (archive, data), `s3_key`, `role` (scan, saved-page, page-text, printed-pdf,
archive-capture), `page_number`, `content_type`, `bytes`, `sha256`, `original_name`, `added_by`,
`added_at`, `hidden_at`/`hidden_by`. Index (`source_id`, `page_number`). `added_by` is `import` for a copy
the research keeps, `web` for one the site fetched itself, else the administrator's account.

**`source_fetch`** (migration 019) — what became of fetching the page a source cites, for sources made on the
site. Key `source_id` (not a foreign key). `url` (the address that was tried: another one in `source` is tried
anew), `state` (wanted, trying, waiting, kept, given-up), `attempts`, `reason` (why the last try gave
nothing), `http_status`, `last_at`, `next_at` (when it is due again; while `trying`, when the run that has it loses
it; null when nothing more is to come). A source with an address, no import hash, no copy and no row here
has not been tried yet: that is all it takes to want one. Written by the copy function and by an
administrator's "try again" (`core/web-copies.ts`), never by an import; and with the source itself, as `given-up` with
no attempts and no reason, when its page is one more than the site copies for one account in a day.

Source numbers below 100,001 belong to the research build. A source made anywhere else (by the
journeys file, by an approved suggestion, by an administrator) is numbered from 100,001 up, so a later
build can never be given its number.

**`citation`** — what a source proves. Key `id`. `source_id` → source and **exactly one** of
`person_id`, `event_id`, `partnership_id`, or the pair `child_id` + `parent_id` (→ parent_link); a
check constraint enforces it. `note`, `position`. Indexed on each target. `field` (008): on a person
citation, the one fact of the person it is for (`born`, `died`, `buried`, `name`, `sex`); null: the
person as a whole. A field's citations are not part of the record's `src` and no writer of the record
removes them.

**`media`**, **`media_person`** — a picture (file in the data bucket) and who is in it.
media: `id`, `s3_key`, `avatar_s3_key`, `kind`, `caption`, `year` (as written), `taken_date`,
`taken_year`, `credit`, `page_url`, `rights`, `width`, `height`, `identity_confidence`, `place_id`,
`place_text`, `gallery_hidden`, `position`, `origin` (import, self, admin), `contributed_by`,
`contribution_id`, `review`, `avatar_crop`, `hidden_at`/`hidden_by`, `import_hash`.
media_person: key (`media_id`, `person_id`), `is_profile_picture`, `position` (the order people are
listed in; −1: only the portrait is cut from the picture), `person_position`, and the tag by
selection (migration 004): `region_x`, `region_y`, `region_w`, `region_h` (fractions of the picture
from its top left corner; all four or none), `label` (what is written there), `tag_order` (left to
right, 1 first), `tagged_by` (the account that made or last changed the tag on the site; null: as the
research has it, and only those rows are the import's to change).

**`branch`** — branch label, side, summary, open questions, rejected claims.

**`story`**, **`story_person`**, **`story_place`** — a chapter. story: key `slug`, `position`,
`branch_id`, `side`, `kicker`, `title`, `dek`, `hero` (a picture id), `body` (`jsonb`: a list of typed
blocks, see below), `contributed_by` and `suggestion_id` (set when the text was published from a
member's or an agent's draft), `hidden_at`/`hidden_by`, `import_hash`. story_person: key (`story_slug`,
`person_id`), `position`, `in_list` (true or null: in the chapter's own list of people; false: only
named on a card or in the text). story_place: key (`story_slug`, `target`), and exactly one of
`place_to_visit_id` (a `place` block) or `place_id` (a place on a `map` block), `position`. Both link
tables are rewritten from the blocks whenever the blocks are written, by the importer and by
publishing alike (`db/story-writer.ts`).

Migration 013 adds `body_md` (`text`: the chapter as one markdown document, core/story-md.ts; while
null the API composes it from `body`), which the import fills and publishing from the site writes,
emptying `body`; `site_edited_at` (when the text was last replaced on the site: with `contributed_by`,
what keeps the import from writing over it); and `body_md_research` (the research's newer text for such a
chapter, waiting for an administrator). All nullable and empty to start.

Migration 014 adds `general_sources` (`jsonb`: a list of source numbers, `source.number`): the sources the
chapter draws on as a whole, which its text does not mark. The marked ones are read from `body_md`
(`[^12]`). Null: none. Only publishing from the site writes it; the import leaves it as it is.

Migration 016 adds `moved_to` (`text`): set, the row is no story but a former address of one, and this is the
slug the story has now (`db/story-moves.ts`). `slug` being the key, a story whose address changes is written
under the new one with every column, `story_person`, `story_place` and `story_journey` go with it, and the old
row stays as the marker: hidden (`hidden_by`: the account whose text moved it, or `import`), without text,
sources or `import_hash`, its `title` the one the story had there. A move points every marker of the story at
the new slug, so one step is always enough. A marker keeps its slug from any other story; it goes when the
story comes back to it. No foreign key. Anything that reads stories without asking for `hidden_at IS NULL` has
to leave out rows with `moved_to`. Whoever stores a slug of its own resolves it with `currentStorySlug`.

A block is `{"type": …}` with: `heading` (`text`); `text` (`text`, `src?`); `quote` (`text`, `source`,
`n?`, `src?`); `figure` (`media`, `caption?`, `src?`); `person` (`id`, `note?`); `place` (`visit`, `note?`); `timeline`
(`title?`, `items: [{date, text, src?}]`); `map` (`title?`, `places: [{name, cc?, rg?, year?, note?}]`).
The research build's older blocks are converted on import: `h` → heading, `p` → text, `q` → quote
(`cite` becomes `source`), `fig` → figure, `people` → one `person` block for each id; `src` stays with its
block.

**`conflict`**, **`conflict_side`**, **`battle`** (migration 006; they replace `service_era`, which
006 drops) — wars, their sides and battles. conflict: `id`, `name`, `kind` (war, campaign, rebellion,
peacetime-service, unknown), `from_year`, `to_year`, `summary`, `source_url`, `historical_event_id`
(the same war on the shared timeline; not a foreign key), `position`, `origin`, `import_hash`.
conflict_side: `id`, `conflict_id` → conflict, `name` (Union, Confederate; Patriot, Loyalist, British),
`position`, `origin`. battle: `id`, `conflict_id` → conflict, `name`, `kind` (battle, siege, raid,
march, prison, garrison, campaign, surrender, other), `place_id` → place, `place_text`,
`from_date_text`, `from_year`, `from_qualifier`, `to_date_text`, `to_year`, `summary`, `source_url`,
`is_verified`, `position`, `origin`. `origin` is `seed` for the generic rows of
`db/seed/conflicts.json` (a battle's place is a shared place row with the coordinates the seed gives;
`is_verified` is its `checked`), `import` for what the family's own research names that the seed does
not have (a militia, a skirmish: a battle of that kind is `is_verified = false`), `site` for one an
administrator made. Ids of the family's own are `<conflict id>:<slug of the name>`.

**`service_record`**, **`service_record_source`**, **`service_battle`** — military service.
service_record: `id`, `person_id` → person (null for a relative named in a record who is not in the
tree; then `name`, `years_text`, `relation_text`, `via_person_id` → the profile it is shown on,
`via_name`), `war_key` (the war as the research's own list names it; null for a record that list does
not have), `conflict_id` → conflict, `side_id` → conflict_side, `organization_id` → organization (the
unit, when it is one on record), `also_eras`, `era_label`, `detail`, `side` and `side_group` (as the
research's list writes them), `branch` (of service), `unit`, `rank`, `from_text`, `to_text` (as
written), `from_year`, `to_year` (read from them, else the war's), `from_qualifier`, `to_qualifier`,
`ended_as` (mustered-out, discharged, deserted, captured, died, changed-sides, unknown: set only where
the record's words plainly say so) and `ended_text` (those words, always kept), `sequence` (the order
of one man's records), `engagements`, `fate`, `files` (the record files known to exist), `grade`,
`ties`, `is_unproven`, `extra`, `position`, `origin` (null: the research's list; import: its structured
file; site), `hidden_at`/`hidden_by`, `import_hash`. A check requires `person_id` or `via_person_id`.
**A man who changed sides is two service records in order (`sequence` 1, 2), each with its own
`side_id`;** the import marks the first `changed-sides` when two records of one man in one conflict
follow each other on different sides and the record says nothing else of how the first ended.
service_record_source: key (`service_record_id`, `source_id`), `position`. service_battle: key
(`service_record_id`, `battle_id`), `presence` (present, probably-present: his unit was there; absent;
unknown), `outcome` (unharmed, wounded, captured, killed, missing, died-of-disease, none-recorded),
`note`, `grade`, `position`, `origin`.

**`organization`** — an employer, a military unit, a church, a school, a government body, a society,
a ship: `id`, `name`, `kind` (military-unit, employer, church, school, government, society, ship,
other), `place_id` → place, `from_year`, `to_year`, `parent_id` → organization, `note`, `origin`.
Referenced by `occupation.organization_id`, `service_record.organization_id`,
`event.organization_id` and `journey.vessel_organization_id`. A record that names an organisation
that is not on record makes one (`org-<slug of the name>`).

**`occupation`** — work. `id`, `person_id` → person, `title`, `sector`, `organization_id`, `place_id`
→ place, `place_text`, `from_text`, `from_year`, `from_qualifier`, `from_year_to`, `to_text`,
`to_year`, `to_qualifier`, `to_year_to`, `note`, `grade`, `position`, `origin`, `visibility`,
`hidden_at`/`hidden_by`, `import_hash`. A person has many; they are read in order of `from_year`.
Its sources are rows of `citation` with `occupation_id`.

**Life milestones are rows of `event`** (origin `milestone`), the one timeline spine. 006 adds to
event: `title`, `organization_id` → organization, `outcome` (won, lost, granted…), `end_date_text`
(with the `end_year` already there: a span), `detail` (`jsonb`: what is particular to the kind; for
an election `{office, party, opponent, votes}`; free text is kept as `{text}`), `date_qualifier`,
`year_to`, `grade`, `visibility`, `import_hash`; and the kinds `education`, `election`, `office`,
`religious`, `legal`, `property`, `honour`, `census`, `membership` beside the earlier ones (the rule
`event_kind`). Index (`kind`, `year`): "everyone who held an office between 1700 and 1750" is one
range of it. Writing a person's own record rewrites only its timeline and homes (origins `timeline`,
`lived`): milestones and what a member added about themselves are left alone.

**`person_name`** — every name a person goes by, one row each: `id`, `person_id` → person, `kind`
(birth, married, alias, spelling, nickname, title), `given`, `surname`, `full_text`, `from_year`,
`source_id` → source, `other_source_ids` (`jsonb`: further sources for the same name), `position`,
`origin`. Origin `record` rows are the person record's own "also known as" and follow that record
(they replace `person.also_known_as`, which is no longer written); `import` rows come from the
structured file, `site` rows were added on the site, and neither is touched when the record is
rewritten. All but titles are searched: the function's search text for a person holds them.

**`enslaved_record`** — people a family enslaved, as records in their own right: one row for each
time a document names or describes someone. `id`, `name_as_written`, `description`, `sex`,
`age_text`, `est_birth_year`, `held_by_person_id` → person, `source_id` → source,
`other_source_ids`, `record_text` (which document, in words), `record_date_text`, `record_year`,
`record_qualifier`, `place_id` → place, `place_text`, `valuation_text`, `disposition` (allotted,
sold, bequeathed, given, hired-out, freed, listed, other: set only where the record's words plainly
fit) and `disposition_text` (those words, always kept), `received_by_person_id` → person (when the
receiver is in the tree) or `received_by_name`, `note`, `linked_person_id` → person (when the
individual is also a person row), `search_text` (the folded name and description, for search),
`position`, `origin`, `hidden_at`/`hidden_by`, `import_hash`.

**`alternate_fact`** — conflicting evidence. The preferred value stays on the row it belongs to; the
rivals are kept here and shown with it. `id`, `subject_table` (person, event, partnership,
occupation, journey, service_record), `subject_id`, `field`, `value_text` (the rival), `preferred_text`
(what the row held when the rival was recorded), `source_id` → source, `other_source_ids`, `note`,
`grade`, `position`, `origin`. Index (`subject_table`, `subject_id`).

**`association`** — other ties between people: `id`, `person_a_id` → person, `person_b_id` → person
or `other_name_text` (the second party is not in the tree; a check requires one of the two), `kind`
(guardian, godparent, witness, bondsman, executor, administrator, apprentice, master, neighbour,
comrade, other: what the second party was to the first), `date_text`, `year`, `date_qualifier`,
`source_id` → source, `other_source_ids`, `note`, `position`, `origin`.

**`repository`** — where a source is kept: `id`, `name`, `kind` (archive, courthouse, library,
website, society, private), `place_id` → place, `url`. On `source` (006): `repository_id` →
repository, `reference` (volume, page, film or image number; it was there already), `access`
(free-online, sign-in, subscription, center-or-library-only, archive-only, private), `read_as`
(image, transcript, index-entry, printed-abstract, quoted-second-hand), `read_on`. The import fills
`access` and `read_as` once, from what the research already says (the link's site; whether the source
was opened, seen as a search snippet or taken from an earlier tree); it never assumes an image was
seen. On `media`: `transcription` (what a picture of a document says).

**Dates everywhere.** The text as written is always kept (`*_text`, or `*_date` on person and
partnership), double-dated years such as 1736/7 included. Beside it: the year (`*_year`, the first
year in the text), `*_qualifier` (exact, about, before, after, between, calculated,
baptism-for-birth) and, for a range or a double date, the second year in `*_year_to`. On person
(birth, death), event, occupation (from, to), journey (depart, arrive), partnership (start; `end_year`
and `end_qualifier` for the end), service_record (from, to), battle, association, enslaved_record.
All are read from the text by one function (`parseDate` in `db/records.ts`).

**Visibility, for later.** `visibility` on person, event, media, story, occupation and journey
(null and `family` mean the same: everyone signed in). Nothing enforces it yet; every reader that
could one day be limited asks one function (`visible` in `core/facts.ts`), so limits can be switched
on there without a change to the tables.

All of the kinds above are described once in `db/facts.ts` (table, columns, and the name each column
has in the written form); the import, an administrator's edit, an approved proposal and an undo all
read and write them through that description.

**`place_to_visit`**, **`place_to_visit_person`** — somewhere to go and see. `id`, `title`,
`institution`, `town`, `region`, `country`, `region_group` (the group the list is shown under,
`US-PA`), `place_id` → place (the town's shared row), `kind`, `relevance` (names, unit, context),
`what`, `catalogue`, `url`, `visit_note`, `media_id` (a picture id; not a foreign key), `near_home`,
`position`, `hidden_at`/`hidden_by`, `import_hash`. place_to_visit_person: key (`place_to_visit_id`,
`person_id`), `position`. Chapters point at a place to visit through `story_place`.

**`historical_event`** — the shared timeline: general history, nothing about the family. `id`,
`title`, `kind` (war, migration, settlement, epidemic, law, disaster, politics, religion, economy,
other), `from_year`, `to_year` (null: one year), `country` (ISO alpha-2; null: world-wide), `region`
(the region code places use; null: the whole country), `summary`, `source_url`, `importance` (1 to 3),
`origin` (`seed`), `import_hash`. Seeded from `db/seed/historical-events.json` by
`scripts/db-seed.ts` (the migration script runs it too): idempotent, a seeded row the file no longer
has is removed, a missing file changes nothing.

**`journey`**, **`journey_person`**, **`journey_stop`** (migration 005) — travelling from one place
to another. journey: `id`, `title`, `kind` (emigration, migration, relocation, voyage, military,
return, other), `from_place_id`, `to_place_id` → place, `from_text`, `to_text` (as written),
`depart_date_text`, `depart_year`, `arrive_date_text`, `arrive_year`, `means` (ship, wagon, rail,
road, air, foot, river, unknown), `vessel`, `route`, `summary`, `grade`, `evidence`,
`historical_event_id` (an id of `historical_event`; not a foreign key, because that table is
re-seeded), `position`, `origin` (import, site), `contributed_by`, `suggestion_id`,
`hidden_at`/`hidden_by`, `import_hash`. Indexed on `depart_year` and on each place.
journey_person: key (`journey_id`, `person_id`), `role` (traveller, head, born-on-the-way,
died-on-the-way, crew), `age_text`, `note`, `grade`, `position`; indexed on `person_id`. One journey
carries a family or a ship's company; a person has many journeys. journey_stop: key (`journey_id`,
`seq`), `place_id` → place, `place_text`, `date_text`, `year`, `note`.

What hangs off a journey: **`citation.journey_id`** (a passenger list, a manifest, a land-entry
record: a citation has exactly one of person, event, partnership, parent link, journey or (006)
occupation; the constraint `citation_target` replaces `citation_one_target`, and `citation_journey_fk` ties the
column to `journey`; both are added `NOT VALID`, the only form DSQL takes for a table that exists),
**`media_journey`** (`media_id`, `journey_id`, `position`), **`journey_place_to_visit`**
(`journey_id`, `place_to_visit_id`, `position`) and **`story_journey`** (`story_slug`, `journey_id`,
`position`). All are written by one writer (`db/journey-writer.ts`) for the import, an
administrator's edit, an approved proposal and an undo alike.

**`document`** (`kind`, `id`, `body jsonb`) — what is left of the research notebooks as JSON:
`meta/site`; `service/main` (the list of wars as the research names them, likeness leads, open
questions, the count of men checked: the records themselves are rows) and `visit/main` (the list of graves and the region table: the entries are rows);
`action-list/main` + `action/<id>`, `wall-list/main` + `wall/<person id>`; and the live state of the
task list (`action-state`, `action-taken`, `action-edit`, `action-note`, `action-proposal`) and
`admin-notice`; and `unconfirmed/<person id>` (`{how, parents, partnership?}`): somebody who added themselves to the tree, or the parent they named with it,
whom no administrator has confirmed yet (core/join.ts). It goes when one has, and with the person.

**`tree_version`** — one row. Bumped in the same transaction as every write to anything the function
keeps in memory.

### Accounts and what people send in

**`account`** — one per signed-in relative. Key `id` (the Cognito user id). `person_id` → person,
**unique, and required except while `status = 'unlinked'`** (a check constraint ties the two).
`email`, `role` (a copy for display: the user pool's `admins` group decides), `status` (pending,
active, disabled, unlinked), names, `research_consent`, `research_consent_at`, `invited_by`,
`link_state` (confirmed: an administrator's; self-confirmed: the member found themselves),
`link_decided_at`/`link_decided_by`, `identity_settled_at` ("Is this you?" answered yes),
`setup_state` (confirm-identity, details, picture, life, done), `setup_skipped`, `valid_after`, `mfa`,
`mfa_set_at`, `mfa_reset_at`/`mfa_reset_by`, `last_seen_at`. `assistant_admin` and
`assistant_admin_at` (migration 012) are **unused**: they held a switch for all of an administrator's assistants at
once. Nothing reads or writes them any more, whatever they say; the right belongs to one connection and is kept in the
key-value store (`TOKENADMIN#<sub>`, and `TOKENCHANGES#<sub>` for the right to make changes without review, see `docs/spec.md`, "Change sets, and what an assistant may do").
`start_person_id` (the person the member chose to see the family from; null: their own) and
`recent_starts` (`jsonb`: their earlier choices, newest first), both from migration 004.

**`invite`** — key `code_hash` (SHA-256 of the code, by which it is looked up). `code` (migration 024): the code
itself, for an invite whose link an administrator passes on by hand, so that the Invites page can give the link
again while the invite can be used; null once revoked, for an invite the site emailed (that code is in the message
only) and for one made before the column was there. `id`,
`person_id` → person, `label`, `created_by`, `expires_at` (required), `used_at`, `used_by`,
`revoked_at`, `revoked_by`, `email` and `sent_at` (migration 020: the address the site emailed it to, which
alone can use it, and when last; null for a link sent by hand). An invite for one named person, used once.

**`group_invite`** (migration 007) — an invite for a group of relatives: key `code_hash` and `code`
(as for `invite`), `id`, `label` (required: "Alder cousins"), `max_uses` (1 to 50), `uses`
(`CHECK uses <= max_uses`), `created_by`, `expires_at` (required, at most 30 days on), `revoked_at`,
`revoked_by`. Its own table because `invite.person_id` is NOT NULL and dropping that rule is not an
ALTER the earlier migrations use on DSQL; the registration route looks a code up in both tables.
**`invite_use`** (007) — who joined with which group invite: key `account_id` (no foreign key, so
the row outlives a removed account), `invite_id` → group_invite.id, `used_at`, `confirmed_at` (the
emailed code was entered or the account has signed in; until then an abandoned registration gives
its place back). An account made with a group invite is unlinked until its member picks themselves in the tree, or adds themselves to it, which links it (`self-confirmed`).

**`suggestion`**, **`attachment`** — who, about which person, the proposed change, its sources,
status, who decided and when, the patch that was applied; uploaded files by S3 key.
Two kinds carry something an approval publishes as it stands, in `proposed`: `kind = 'story'` with
`proposed.story` (a chapter draft as markdown, with `proposed.base`, `newStory`, `pitchId`) and `kind = 'tag'` with `proposed.tag`
(`{op: "add"|"move"|"remove"|"replace", mediaId, personId?, replacesId?, newPerson?, region?, label?,
order?}`: `replacesId` is the person a replace takes the box from; `newPerson` (`{name, born?, died?, sex?,
living?, relative?: {relativeId, relation}, note?}`) names someone not in the tree yet, with no `personId`).
When an approval makes or links the person for a `newPerson`, `proposed.outcome = {personId, created,
attached?}` records who the tag went to. A tag request has `person_id` null when it names someone new who
is attached to nobody. A turned-down tag request keeps the administrator's reason in `note` (required for
this kind), and its audit entry (`change_log.action = 'tag-request-declined'`, `table_name = 'suggestion'`)
keeps who, when and the reason. All of this lives in the existing columns: no migration was needed.
A record or a journey that named one already there keeps that one, as it was, in `proposed.replaced` once approved.
`kind = 'story-pitch'` (an idea for a chapter) keeps `proposed.pitch`; nor did it need one.
`kind = 'profile'` (a change to a person's page, docs/spec.md "Edit profile") keeps the change in
`proposed.change` and, once applied, what it did in `proposed.applied` (`{fields, sources, made, noop}`).
The sources a life story marks by `ref` are in `change.sources`, its new pictures (rows of `media` with
`review = 'pending'`) in `change.pictures`.
Migration 008 adds `other_person_id` (the second person of a change that joins two; phase 3),
`approvals` (`jsonb` `[{personId, by?, at?}]`: who besides an administrator must agree; null or empty:
an administrator only), `decided_role` (`self`: the person's own change, applied at once; `member`: a member's change to
somebody else's page, by hand or through an assistant they let make changes, applied at once, or one of their assistant's that they kept; `admin`;
`subject` and `sender` from phase 2), and indexes (`person_id`, `status`) and (`other_person_id`, `status`).
A change applied at once is stored already `approved`, in the transaction that applies it.
Migration 012 adds, for every kind, `batch_id` (the change set it was sent in; null: on its own; no foreign
key), `batch_seq` (its place in the set from 0: the order the set is decided in), `decided_via` (`web` or
`mcp`; null for what was decided before) and the index (`batch_id`, `status`). A withdrawal is written with
`decided_role = 'sender'` from here on, for every kind.

**`change_set`** (migration 012) — several suggestions sent and reviewed together: `id` (`set-…`,
time-ordered), `author_id`, `author_name`, `via` (web, mcp), `target_kind` (person, new-person, journey,
story), `target_id` (no foreign key; null for something not made yet), `target_name` (as it was when sent),
`summary`. What became of a set is read from its rows; one that holds none is never shown.

**`identity_request`** — someone who signed in and is not in the tree: what they told us, for an
administrator to decide. `person_id` is the person an approval linked; for a claim (`details.claim`: a member who picked themselves) it is the person they chose. A claim is
`approved` with `decided_by` the account itself when it linked them at once, `declined` by an administrator who said it is not them, and `pending` only
for an account an administrator had said no to; `details.join` with it says that they added that person themselves, and what was made with them (core/join.ts: ids of people, for
administrators and the loader only); one the account closed itself (`details.fell`) counts for nothing against it. While one waits, what the account adds is on a provisional person (`person.id` =
`waiting <account id>`, hidden: core/waiting.ts). **`contribution`** — what a member added about themselves, as one item of
the administrators' queue. `account_id` is no foreign key (migration 021): a contribution outlives a removed account.

**`share_link`** (migration 015) — a link a member sent to a relative: `id` (`sh-…`, not a secret), `token_hash`
(unique; the SHA-256 of the token, which is stored nowhere), `kind` (person, story, place), `target_id` (a
person's id, a story's slug, a place to visit's id), `created_by`, `preview_until` (four hours after `created_at`;
moved to the moment it is stopped), `stopped_at`, `stopped_by`. No foreign keys: a link outlives what it points at
and who made it. Index (`created_by`, `preview_until`). Rows are never deleted: once the preview is over a row is
only a pointer for members. A preview is one lookup by `token_hash` with the maker's `account.status`.

**`record_search`** (migration 022; its index is 023) — a search for a person that found nothing, so that nobody repeats it: `id`
(`rs-…`), `person_id` (not a foreign key: a search never holds a person back), `same_key` (a hash of the place and the terms, whatever
their spelling and order), `place`, `url` (as given, never fetched), `terms`, `result` (nothing, nothing new), `coverage` (first page,
every result, gap in the collection), `questions` (`jsonb`: what it was to answer), `note`, `searched_on` (the last day), `times`,
`runs` (`jsonb`: the last 50 reports, `{on, at, by, via}`; `by` is an account id, whose name is read from the account while there is one).
Unique index (`person_id`, `same_key`). It goes with the person and follows a merge (`db/searches.ts`); it outlives the account.
Written by the site only, never by an import. `core/searches.ts`.

**`change_log`** — `id` (time-ordered), `at`, `account_id`, `actor` (account, import, script),
`table_name`, `row_id`, `action`, `before`, `after` (`jsonb`: the whole record before and after),
`suggestion_id`, `reason`, `detail` (`member: true` for what a member changed, `assistant`: the name of the assistant it came
through), `undone_at`/`undone_by`, `undoes`. Every write to the tree by
anyone, imports included. An entry for hiding or removing has no `before`/`after`; removing something
for good also blanks what earlier entries kept of it.

## The queries the app runs

**Cold start** (`db/tree-store.ts` `loadRecord`, one transaction, set-based): the tree version;
`person` without the long texts where not hidden; `hidden_field`; `parent_link`; `partnership`;
`citation` for people and (joined to `event`) for timeline lines, as source ids only; `source`;
`source_file` keys; `media` and `media_person` (approved, not hidden); `story` without bodies and
`story_person`; `branch`; the notebook documents; which people and sources an approved suggestion
changed. From these the function builds its in-memory index (children, spouses, search text, sort
orders). Ancestor and descendant walks, search and relationship labels never touch the database.

**Every request that reads the tree**: `SELECT version FROM fh.tree_version WHERE id = 1`, at most
once every 10 seconds per function instance; the tree is reloaded only when it has moved.

**A profile** (`GET /api/people/{id}`): the person's long texts; their timeline events; the
citations of those events. `GET /api/people/{id}/life` adds the places and the pictures' dates;
`GET /api/people/{id}/links` the parent links, partnerships and their citations.

**Every authenticated request**: the caller's `account` row (cached 30 s per instance).

**Writing a person** (an approved suggestion, an admin's edit, an undo, the import: `db/people-writer.ts`):
load the rows of the people involved, compare with the record wanted, and in one transaction insert,
update and delete only what differs in `person`, `parent_link`, `partnership`, `event`, `citation`
(and add any new `place`), insert the `change_log` entries, and bump `tree_version`.

**Registration**: `UPDATE fh.invite SET used_at … WHERE code_hash = $1 AND used_at IS NULL AND
revoked_at IS NULL AND expires_at > now` and `INSERT INTO fh.account …` in one transaction; of two
at once, one commits. With a group invite: `UPDATE fh.group_invite SET uses = uses + 1 WHERE
code_hash = $1 AND revoked_at IS NULL AND expires_at > now AND uses < max_uses RETURNING id`, then
`INSERT INTO fh.invite_use …` and the (unlinked) account, in one transaction: of two racing for the
last place one finds it full (on DSQL the second writer of the row fails at commit, is retried, and
then finds it full).

**Import** (`db/importer.ts`): the `import_hash` of every person, source, picture, chapter and
notebook page; then only for those whose hash changed, the comparison above, in batches.

**Export** (`db/export.ts`): each table in pages of 500 rows by primary key.

## Backups

Three layers: DSQL point-in-time recovery (`dbRecoveryDays`, default 7; a restore makes a new
cluster); the nightly export of every table as newline-delimited JSON to
`s3://<data bucket>/exports/<date>/`, kept 35 days; and the versioned buckets for the files.
A removal for good deletes rows and every stored version of the files at once, but the recovery
window and the exports still hold the removed rows until they age out (at most 35 days).

A self-hosted site has the export in its data folder, and a backup of everything in one command
([self-hosting.md](self-hosting.md#backups)); `services/api/src/db/load.ts` puts an export into an empty PostgreSQL database.
