-- Service records, the shared timeline, places to visit, chapters as typed blocks, picture tags
-- by selection, and each member's chosen starting person.
--
-- Columns added to tables that already exist are plain nullable columns: Aurora DSQL's
-- ALTER TABLE ... ADD COLUMN takes a name and a type, nothing else, and each is its own statement.

-- A war, or a long stretch of militia or peacetime service, as the research names it.
CREATE TABLE IF NOT EXISTS fh.service_era (
  id           text PRIMARY KEY,
  label        text NOT NULL,
  from_year    integer,
  to_year      integer,
  -- a long stretch of service rather than one conflict
  is_span      boolean NOT NULL DEFAULT false,
  -- only where the family stood on more than one side: [{ id, label, count }]
  sides        jsonb,
  position     integer NOT NULL DEFAULT 0,
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- One person's service in one war or era. `person_id` is the person; for a relative who has no
-- entry of their own in the tree it is null, `name` is who served and `via_person_id` is the
-- profile the record is shown on.
CREATE TABLE IF NOT EXISTS fh.service_record (
  id             text PRIMARY KEY,
  person_id      text REFERENCES fh.person (id),
  via_person_id  text REFERENCES fh.person (id),
  via_name       text,
  name           text NOT NULL,
  -- for a relative without a profile only: their years and relationship as the research wrote them
  years_text     text,
  relation_text  text,
  era_id         text NOT NULL REFERENCES fh.service_era (id),
  -- further eras the same service covered (a list of era ids)
  also_eras      jsonb,
  era_label      text,
  detail         text,
  -- the side served on, as written ("Union"), and its group (union | confederate | both)
  side           text,
  side_group     text,
  -- the branch of service ("U.S. Army"), not a branch of the family
  branch         text,
  unit           text,
  rank           text,
  -- as written, and the years read from them (the era's own years when nothing is written)
  from_text      text,
  to_text        text,
  from_year      integer,
  to_year        integer,
  engagements    jsonb,
  fate           text,
  -- the record files known to exist (a list of descriptions), read or not
  files          jsonb,
  grade          text NOT NULL DEFAULT 'lead',
  -- why this record is, or may be, this person
  ties           text,
  is_unproven    boolean NOT NULL DEFAULT false,
  -- anything else the research wrote on the entry
  extra          jsonb,
  position       integer NOT NULL DEFAULT 0,
  hidden_at      timestamptz,
  hidden_by      text,
  import_hash    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (person_id IS NOT NULL OR via_person_id IS NOT NULL)
);

CREATE INDEX ASYNC IF NOT EXISTS service_record_person_idx ON fh.service_record (person_id);

CREATE INDEX ASYNC IF NOT EXISTS service_record_via_idx ON fh.service_record (via_person_id);

-- The sources a service record cites, in order.
CREATE TABLE IF NOT EXISTS fh.service_record_source (
  service_record_id  text NOT NULL REFERENCES fh.service_record (id),
  source_id          text NOT NULL REFERENCES fh.source (id),
  position           integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_record_id, source_id)
);

CREATE INDEX ASYNC IF NOT EXISTS service_record_source_source_idx ON fh.service_record_source (source_id);

-- The shared timeline: general history, nothing about the family. Seeded from
-- db/seed/historical-events.json (scripts/db-seed.ts); `origin` says where a row came from.
CREATE TABLE IF NOT EXISTS fh.historical_event (
  id           text PRIMARY KEY,
  title        text NOT NULL,
  kind         text NOT NULL DEFAULT 'other' CHECK (kind IN ('war', 'migration', 'settlement', 'epidemic', 'law', 'disaster', 'politics', 'religion', 'economy', 'other')),
  from_year    integer NOT NULL,
  to_year      integer,
  -- modern country (ISO alpha-2) and region code, as places use them; both null for world-wide,
  -- region null for a whole country
  country      text,
  region       text,
  summary      text,
  source_url   text,
  importance   integer NOT NULL DEFAULT 2 CHECK (importance BETWEEN 1 AND 3),
  origin       text NOT NULL DEFAULT 'seed',
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS historical_event_years_idx ON fh.historical_event (from_year, to_year);

-- Somewhere to go and see: a grave, a building, a museum object, a manuscript. `media_id` is a
-- picture id (not a foreign key: pictures come and go; a missing one is simply not shown).
CREATE TABLE IF NOT EXISTS fh.place_to_visit (
  id            text PRIMARY KEY,
  title         text NOT NULL,
  institution   text,
  town          text,
  region        text,
  country       text,
  -- the region group the list is shown under ("US-PA", "BM")
  region_group  text,
  place_id      text REFERENCES fh.place (id),
  kind          text,
  -- names: it names a relative. unit: it is about their unit, ship or employer. context: background.
  relevance     text,
  what          text,
  catalogue     text,
  url           text,
  visit_note    text,
  media_id      text,
  near_home     boolean NOT NULL DEFAULT false,
  position      integer NOT NULL DEFAULT 0,
  hidden_at     timestamptz,
  hidden_by     text,
  import_hash   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fh.place_to_visit_person (
  place_to_visit_id  text NOT NULL REFERENCES fh.place_to_visit (id),
  person_id          text NOT NULL REFERENCES fh.person (id),
  position           integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (place_to_visit_id, person_id)
);

CREATE INDEX ASYNC IF NOT EXISTS place_to_visit_person_person_idx ON fh.place_to_visit_person (person_id);

-- The places a chapter points at: a place to visit (a `place` block) or a place on one of its maps
-- (a `map` block). `target` is whichever id is set. Rewritten whenever the chapter's blocks are.
CREATE TABLE IF NOT EXISTS fh.story_place (
  story_slug         text NOT NULL REFERENCES fh.story (slug),
  target             text NOT NULL,
  place_to_visit_id  text REFERENCES fh.place_to_visit (id),
  place_id           text REFERENCES fh.place (id),
  position           integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (story_slug, target),
  CHECK ((place_to_visit_id IS NULL) <> (place_id IS NULL))
);

CREATE INDEX ASYNC IF NOT EXISTS story_place_visit_idx ON fh.story_place (place_to_visit_id);

-- A chapter written on the site: who drafted it and the suggestion it was published from
-- (both null for a chapter that came from the research).
ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS contributed_by text;

ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS suggestion_id text;

-- false: the person is only named in the chapter's text or cards, not in its own list of people
-- (null and true: in the list).
ALTER TABLE fh.story_person ADD COLUMN IF NOT EXISTS in_list boolean;

-- A tag by selection: where in the picture the person is, as fractions of its width and height
-- (all four set, or none), what is written there (a name on a headstone), and their place in the
-- row from left to right (1 = leftmost; null = nobody has said).
ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS region_x double precision;

ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS region_y double precision;

ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS region_w double precision;

ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS region_h double precision;

ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS label text;

ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS tag_order integer;

-- the account that added or last changed the tag on the site (null: as the research has it)
ALTER TABLE fh.media_person ADD COLUMN IF NOT EXISTS tagged_by text;

-- The person a member chose to see the family from (null: their own person), and their recent
-- choices, newest first (a list of person ids).
ALTER TABLE fh.account ADD COLUMN IF NOT EXISTS start_person_id text;

ALTER TABLE fh.account ADD COLUMN IF NOT EXISTS recent_starts jsonb;
