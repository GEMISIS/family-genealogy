-- Work, wars with their sides and battles, life milestones, organisations, names, the people a
-- family enslaved, conflicting evidence, other ties between people, where sources are kept, dates
-- with their qualifiers, burials, and a visibility mark for later.
--
-- New tables carry their rules in CREATE TABLE. A column added to a table that exists is a plain
-- nullable column (the only form Aurora DSQL takes), each in a statement of its own; a rule that
-- changes is dropped by name and added again NOT VALID.
--
-- Dates everywhere: the text as written is always kept (`*_text`, or `*_date` on the oldest
-- tables), with the year read from it, a qualifier (exact, about, before, after, between,
-- calculated, baptism-for-birth) and, for a range or a double-dated year such as 1736/7, the
-- second year in `*_year_to`.

-- An employer, a military unit, a church, a school, a government body, a society, a ship.
CREATE TABLE IF NOT EXISTS fh.organization (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'other' CHECK (kind IN ('military-unit', 'employer', 'church', 'school', 'government', 'society', 'ship', 'other')),
  place_id     text REFERENCES fh.place (id),
  from_year    integer,
  to_year      integer,
  -- the body it was part of (a company's regiment, a parish's diocese)
  parent_id    text REFERENCES fh.organization (id),
  note         text,
  origin       text NOT NULL DEFAULT 'import',
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Where a source is kept.
CREATE TABLE IF NOT EXISTS fh.repository (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'website' CHECK (kind IN ('archive', 'courthouse', 'library', 'website', 'society', 'private')),
  place_id     text REFERENCES fh.place (id),
  url          text,
  origin       text NOT NULL DEFAULT 'import',
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Work: what someone did for a living, where and for whom, over what years. A person has many.
CREATE TABLE IF NOT EXISTS fh.occupation (
  id               text PRIMARY KEY,
  person_id        text NOT NULL REFERENCES fh.person (id),
  title            text NOT NULL,
  sector           text,
  organization_id  text REFERENCES fh.organization (id),
  place_id         text REFERENCES fh.place (id),
  place_text       text,
  from_text        text,
  from_year        integer,
  from_qualifier   text,
  from_year_to     integer,
  to_text          text,
  to_year          integer,
  to_qualifier     text,
  to_year_to       integer,
  note             text,
  grade            text NOT NULL DEFAULT 'unknown',
  position         integer NOT NULL DEFAULT 0,
  origin           text NOT NULL DEFAULT 'import',
  visibility       text NOT NULL DEFAULT 'family',
  hidden_at        timestamptz,
  hidden_by        text,
  import_hash      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS occupation_person_idx ON fh.occupation (person_id, from_year);

-- A war, a campaign within one, a rebellion, or a stretch of peacetime service. Generic ones are
-- seeded from db/seed/conflicts.json (origin 'seed'); one the research names that the seed does not
-- have comes from the import (origin 'import'). This replaces fh.service_era.
CREATE TABLE IF NOT EXISTS fh.conflict (
  id                   text PRIMARY KEY,
  name                 text NOT NULL,
  -- unknown: the research knows a man served and not in which war
  kind                 text NOT NULL DEFAULT 'war' CHECK (kind IN ('war', 'campaign', 'rebellion', 'peacetime-service', 'unknown')),
  from_year            integer,
  to_year              integer,
  summary              text,
  source_url           text,
  -- the same war on the shared timeline (not a foreign key: that table is re-seeded)
  historical_event_id  text,
  position             integer NOT NULL DEFAULT 0,
  origin               text NOT NULL DEFAULT 'seed',
  import_hash          text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- The sides of a conflict: Union and Confederate; Patriot, Loyalist and British.
CREATE TABLE IF NOT EXISTS fh.conflict_side (
  id           text PRIMARY KEY,
  conflict_id  text NOT NULL REFERENCES fh.conflict (id),
  name         text NOT NULL,
  position     integer NOT NULL DEFAULT 0,
  origin       text NOT NULL DEFAULT 'seed',
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS conflict_side_conflict_idx ON fh.conflict_side (conflict_id);

CREATE TABLE IF NOT EXISTS fh.battle (
  id              text PRIMARY KEY,
  conflict_id     text NOT NULL REFERENCES fh.conflict (id),
  name            text NOT NULL,
  kind            text NOT NULL DEFAULT 'battle' CHECK (kind IN ('battle', 'siege', 'raid', 'march', 'prison', 'garrison', 'campaign', 'surrender', 'other')),
  place_id        text REFERENCES fh.place (id),
  place_text      text,
  from_date_text  text,
  from_year       integer,
  from_qualifier  text,
  to_date_text    text,
  to_year         integer,
  summary         text,
  source_url      text,
  -- true: checked against its source (the seed says so). false: named in the family's own
  -- research and not yet matched to a battle of the seed.
  is_verified     boolean NOT NULL DEFAULT false,
  position        integer NOT NULL DEFAULT 0,
  origin          text NOT NULL DEFAULT 'seed',
  import_hash     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS battle_conflict_idx ON fh.battle (conflict_id, from_year);

-- A service record now belongs to a conflict and, within it, to a side; its unit is an
-- organisation; and it says how it ended. Someone who changed sides is two service records in
-- order, each with its own side, the first ending `changed-sides`. `war_key` is the war as the
-- research's own list names it (the list is served unchanged by GET /api/service).
ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS war_key text;

ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS conflict_id text;

ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS side_id text;

ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS organization_id text;

-- mustered-out, discharged, deserted, captured, died, changed-sides, unknown; and the words the
-- research uses, which are kept whatever the mapping
ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS ended_as text;

ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS ended_text text;

ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS from_qualifier text;

ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS to_qualifier text;

-- the order of one person's records, when the dates do not give it
ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS sequence integer;

-- null: from the research's own list of service. import: from its structured file. site: made on the site.
ALTER TABLE fh.service_record ADD COLUMN IF NOT EXISTS origin text;

ALTER TABLE fh.service_record DROP CONSTRAINT IF EXISTS service_record_conflict_fk;

ALTER TABLE fh.service_record ADD CONSTRAINT service_record_conflict_fk FOREIGN KEY (conflict_id) REFERENCES fh.conflict (id) NOT VALID;

ALTER TABLE fh.service_record DROP CONSTRAINT IF EXISTS service_record_side_fk;

ALTER TABLE fh.service_record ADD CONSTRAINT service_record_side_fk FOREIGN KEY (side_id) REFERENCES fh.conflict_side (id) NOT VALID;

ALTER TABLE fh.service_record DROP CONSTRAINT IF EXISTS service_record_organization_fk;

ALTER TABLE fh.service_record ADD CONSTRAINT service_record_organization_fk FOREIGN KEY (organization_id) REFERENCES fh.organization (id) NOT VALID;

-- the old list of wars goes: its column first (the rule that tied it goes with the column)
ALTER TABLE fh.service_record DROP COLUMN IF EXISTS era_id;

DROP TABLE IF EXISTS fh.service_era;

CREATE INDEX ASYNC IF NOT EXISTS service_record_conflict_idx ON fh.service_record (conflict_id);

-- Where a service record meets a battle: was the man there, and what happened to him.
CREATE TABLE IF NOT EXISTS fh.service_battle (
  service_record_id  text NOT NULL REFERENCES fh.service_record (id),
  battle_id          text NOT NULL REFERENCES fh.battle (id),
  -- probably-present: his unit was there and nothing says he was not
  presence           text NOT NULL DEFAULT 'unknown' CHECK (presence IN ('present', 'probably-present', 'absent', 'unknown')),
  outcome            text NOT NULL DEFAULT 'none-recorded' CHECK (outcome IN ('unharmed', 'wounded', 'captured', 'killed', 'missing', 'died-of-disease', 'none-recorded')),
  note               text,
  grade              text,
  position           integer NOT NULL DEFAULT 0,
  origin             text NOT NULL DEFAULT 'import',
  import_hash        text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_record_id, battle_id)
);

CREATE INDEX ASYNC IF NOT EXISTS service_battle_battle_idx ON fh.service_battle (battle_id);

-- Life milestones ride on fh.event, the one timeline spine: an election, an office held, a court
-- case, a land grant, a census entry. `title` names it ("Elected sheriff"), `outcome` says how it
-- came out (won, lost), `detail` holds what is particular to the kind (for an election: office,
-- party, opponent, votes), `end_date_text` with the `end_year` already there gives a span.
ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS title text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS organization_id text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS outcome text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS end_date_text text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS detail jsonb;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS date_qualifier text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS year_to integer;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS grade text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS visibility text;

ALTER TABLE fh.event ADD COLUMN IF NOT EXISTS import_hash text;

ALTER TABLE fh.event DROP CONSTRAINT IF EXISTS event_kind_known;

ALTER TABLE fh.event DROP CONSTRAINT IF EXISTS event_kind_check;

ALTER TABLE fh.event DROP CONSTRAINT IF EXISTS event_kind;

ALTER TABLE fh.event ADD CONSTRAINT event_kind CHECK (kind IN (
    'birth', 'baptism', 'residence', 'work', 'military', 'migration', 'marriage', 'death', 'burial', 'other',
    'education', 'election', 'office', 'religious', 'legal', 'property', 'honour', 'census', 'membership'
  )) NOT VALID;

ALTER TABLE fh.event DROP CONSTRAINT IF EXISTS event_organization_fk;

ALTER TABLE fh.event ADD CONSTRAINT event_organization_fk FOREIGN KEY (organization_id) REFERENCES fh.organization (id) NOT VALID;

-- "everyone who held an office" is one index range
CREATE INDEX ASYNC IF NOT EXISTS event_kind_year_idx ON fh.event (kind, year);

-- Names: every name a person is known by, one row each, searched together. `person.display_name`
-- and `person.birth_surname` stay; `person.also_known_as` is no longer written.
CREATE TABLE IF NOT EXISTS fh.person_name (
  id          text PRIMARY KEY,
  person_id   text NOT NULL REFERENCES fh.person (id),
  kind        text NOT NULL DEFAULT 'alias' CHECK (kind IN ('birth', 'married', 'alias', 'spelling', 'nickname', 'title')),
  given       text,
  surname     text,
  full_text   text NOT NULL,
  from_year   integer,
  source_id   text REFERENCES fh.source (id),
  -- further sources for the same name: a list of source ids
  other_source_ids jsonb,
  position    integer NOT NULL DEFAULT 0,
  -- record: from the person's own record (its "also known as"). Anything else was added beside it.
  origin      text NOT NULL DEFAULT 'record',
  import_hash text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS person_name_person_idx ON fh.person_name (person_id);

-- Capt., Rev.; Jr., III
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS name_prefix text;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS name_suffix text;

-- the plot within the cemetery, kept apart from the cemetery itself (burial_place, burial_place_id)
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS burial_plot text;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS birth_qualifier text;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS birth_year_to integer;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS death_qualifier text;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS death_year_to integer;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS visibility text;

ALTER TABLE fh.partnership ADD COLUMN IF NOT EXISTS start_qualifier text;

ALTER TABLE fh.partnership ADD COLUMN IF NOT EXISTS start_year_to integer;

ALTER TABLE fh.partnership ADD COLUMN IF NOT EXISTS end_year integer;

ALTER TABLE fh.partnership ADD COLUMN IF NOT EXISTS end_qualifier text;

ALTER TABLE fh.journey ADD COLUMN IF NOT EXISTS depart_qualifier text;

ALTER TABLE fh.journey ADD COLUMN IF NOT EXISTS depart_year_to integer;

ALTER TABLE fh.journey ADD COLUMN IF NOT EXISTS arrive_qualifier text;

ALTER TABLE fh.journey ADD COLUMN IF NOT EXISTS arrive_year_to integer;

-- the ship as an organisation, when it is one on record
ALTER TABLE fh.journey ADD COLUMN IF NOT EXISTS vessel_organization_id text;

ALTER TABLE fh.journey ADD COLUMN IF NOT EXISTS visibility text;

ALTER TABLE fh.media ADD COLUMN IF NOT EXISTS visibility text;

-- for a picture of a document: what it says
ALTER TABLE fh.media ADD COLUMN IF NOT EXISTS transcription text;

ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS visibility text;

-- Sources: where it is kept, how it can be reached, and what was actually read.
ALTER TABLE fh.source ADD COLUMN IF NOT EXISTS repository_id text;

-- free-online, sign-in, subscription, center-or-library-only, archive-only, private
ALTER TABLE fh.source ADD COLUMN IF NOT EXISTS access text;

-- image, transcript, index-entry, printed-abstract, quoted-second-hand
ALTER TABLE fh.source ADD COLUMN IF NOT EXISTS read_as text;

ALTER TABLE fh.source ADD COLUMN IF NOT EXISTS read_on text;

ALTER TABLE fh.source DROP CONSTRAINT IF EXISTS source_repository_fk;

ALTER TABLE fh.source ADD CONSTRAINT source_repository_fk FOREIGN KEY (repository_id) REFERENCES fh.repository (id) NOT VALID;

-- People a family enslaved, as records in their own right: one row for each time a document
-- names or describes someone. Searchable by name, so that their descendants can find them.
CREATE TABLE IF NOT EXISTS fh.enslaved_record (
  id                     text PRIMARY KEY,
  name_as_written        text,
  description            text,
  sex                    text,
  age_text               text,
  est_birth_year         integer,
  held_by_person_id      text REFERENCES fh.person (id),
  source_id              text REFERENCES fh.source (id),
  other_source_ids       jsonb,
  -- which document it is, in words ("Inventory of the estate of …, 1823")
  record_text            text,
  record_date_text       text,
  record_year            integer,
  record_qualifier       text,
  place_id               text REFERENCES fh.place (id),
  place_text             text,
  valuation_text         text,
  -- what the record says happened: allotted, sold, bequeathed, given, hired-out, freed, listed, other
  disposition            text,
  disposition_text       text,
  -- who received them, when that person is in the tree; else the name as written
  received_by_person_id  text REFERENCES fh.person (id),
  received_by_name       text,
  note                   text,
  -- when the individual is also a person in the tree
  linked_person_id       text REFERENCES fh.person (id),
  -- folded text of the name, for search
  search_text            text,
  position               integer NOT NULL DEFAULT 0,
  origin                 text NOT NULL DEFAULT 'import',
  hidden_at              timestamptz,
  hidden_by              text,
  import_hash            text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS enslaved_record_holder_idx ON fh.enslaved_record (held_by_person_id);

-- Conflicting evidence: the preferred value stays on the row; the rivals are kept here and shown
-- with it ("born in Alabama by the 1900 census; in Indiana by the 1910 census").
CREATE TABLE IF NOT EXISTS fh.alternate_fact (
  id             text PRIMARY KEY,
  -- the table and row it is about ('person', 'event', 'partnership', 'occupation', 'journey', …)
  subject_table  text NOT NULL,
  subject_id     text NOT NULL,
  field          text NOT NULL,
  value_text     text NOT NULL,
  -- the value the row itself holds, as it stood when the rival was recorded (for showing the two together)
  preferred_text text,
  source_id      text REFERENCES fh.source (id),
  other_source_ids jsonb,
  note           text,
  grade          text,
  position       integer NOT NULL DEFAULT 0,
  origin         text NOT NULL DEFAULT 'import',
  import_hash    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS alternate_fact_subject_idx ON fh.alternate_fact (subject_table, subject_id);

-- Other ties between people: guardian, godparent, witness, bondsman, executor. Many proofs rest
-- on them. The second party may be someone who is not in the tree (other_name_text).
CREATE TABLE IF NOT EXISTS fh.association (
  id               text PRIMARY KEY,
  person_a_id      text NOT NULL REFERENCES fh.person (id),
  person_b_id      text REFERENCES fh.person (id),
  other_name_text  text,
  -- what person_b (or the other name) was to person_a
  kind             text NOT NULL DEFAULT 'other' CHECK (kind IN ('guardian', 'godparent', 'witness', 'bondsman', 'executor', 'administrator', 'apprentice', 'master', 'neighbour', 'comrade', 'other')),
  date_text        text,
  year             integer,
  date_qualifier   text,
  source_id        text REFERENCES fh.source (id),
  other_source_ids jsonb,
  note             text,
  position         integer NOT NULL DEFAULT 0,
  origin           text NOT NULL DEFAULT 'import',
  import_hash      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (person_b_id IS NOT NULL OR other_name_text IS NOT NULL)
);

CREATE INDEX ASYNC IF NOT EXISTS association_a_idx ON fh.association (person_a_id);

CREATE INDEX ASYNC IF NOT EXISTS association_b_idx ON fh.association (person_b_id);

-- A citation may also point at an occupation.
ALTER TABLE fh.citation ADD COLUMN IF NOT EXISTS occupation_id text;

ALTER TABLE fh.citation DROP CONSTRAINT IF EXISTS citation_target;

ALTER TABLE fh.citation ADD CONSTRAINT citation_target CHECK (
    (CASE WHEN person_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN event_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN partnership_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN child_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN journey_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN occupation_id IS NULL THEN 0 ELSE 1 END) = 1
  ) NOT VALID;

ALTER TABLE fh.citation DROP CONSTRAINT IF EXISTS citation_occupation_fk;

ALTER TABLE fh.citation ADD CONSTRAINT citation_occupation_fk FOREIGN KEY (occupation_id) REFERENCES fh.occupation (id) NOT VALID;

CREATE INDEX ASYNC IF NOT EXISTS citation_occupation_idx ON fh.citation (occupation_id);
