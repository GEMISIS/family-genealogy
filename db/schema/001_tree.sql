-- The family record: people, the links between them, places, events, sources and pictures.
--
-- Dialect: the subset PostgreSQL and Aurora DSQL share. One statement per ';' at the end of a line;
-- the runner (scripts/db-migrate.ts) sends each statement on its own, because DSQL allows one DDL
-- statement per transaction. Every statement can be run twice (IF NOT EXISTS). Secondary indexes are
-- written CREATE INDEX ASYNC, the only form DSQL accepts; the runner drops the word ASYNC for local
-- PostgreSQL and PGlite. Everything lives in the schema `fh`: on DSQL only the admin role manages
-- `public`, and the API signs in with a role of its own (003_roles.sql).

CREATE SCHEMA IF NOT EXISTS fh;

CREATE TABLE IF NOT EXISTS fh.schema_migration (
  version     text PRIMARY KEY,
  name        text NOT NULL,
  checksum    text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- One row, bumped in the same transaction as every write to the tables the API keeps in memory.
CREATE TABLE IF NOT EXISTS fh.tree_version (
  id          integer PRIMARY KEY CHECK (id = 1),
  version     bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO fh.tree_version (id, version) SELECT 1, 1 WHERE NOT EXISTS (SELECT 1 FROM fh.tree_version);

CREATE TABLE IF NOT EXISTS fh.branch (
  id              text PRIMARY KEY,
  label           text NOT NULL,
  side            text,
  summary         text,
  open_questions  jsonb,
  rejected_claims jsonb,
  position        integer NOT NULL DEFAULT 0,
  -- false: a branch id that people carry but the overview does not list
  listed          boolean NOT NULL DEFAULT true,
  import_hash     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text
);

CREATE TABLE IF NOT EXISTS fh.place (
  id               text PRIMARY KEY,
  name             text NOT NULL,
  normalised_name  text NOT NULL UNIQUE,
  kind             text,
  country          text,
  region           text,
  latitude         double precision,
  longitude        double precision,
  names_then       jsonb,
  parent_place_id  text REFERENCES fh.place (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text
);

CREATE TABLE IF NOT EXISTS fh.person (
  id                    text PRIMARY KEY,
  display_name          text NOT NULL,
  given_names           text,
  surname               text,
  birth_surname         text,
  also_known_as         jsonb,
  sex                   text NOT NULL DEFAULT 'U' CHECK (sex IN ('M', 'F', 'U')),
  birth_date            text,
  birth_year            integer,
  birth_place           text,
  birth_place_id        text REFERENCES fh.place (id),
  birth_country         text,
  birth_region          text,
  birth_place_then      text,
  birth_place_quality   text,
  death_date            text,
  death_year            integer,
  death_place           text,
  death_place_id        text REFERENCES fh.place (id),
  burial_place          text,
  -- the grave's page on a memorial site
  memorial_url          text,
  burial_place_id       text REFERENCES fh.place (id),
  lived                 text,
  is_living             boolean NOT NULL DEFAULT false,
  is_minor              boolean NOT NULL DEFAULT false,
  grade                 text NOT NULL DEFAULT 'unknown' CHECK (grade IN ('confirmed', 'probable', 'lead', 'rejected', 'unknown')),
  evidence              text,
  summary               text,
  biography             jsonb,
  research_note         text,
  change_note           text,
  branch_id             text REFERENCES fh.branch (id),
  -- As the research build worked them out for the people at the root of this family's tree.
  -- (Labels between any two people are still computed in memory: core/tree.ts `relationship`.)
  side                  text,
  years_text            text,
  relation_label        text,
  relation_via_id       text,
  generation            integer,
  possible_generation   integer,
  step_generation       integer,
  is_new                boolean NOT NULL DEFAULT false,
  -- the order lists are served in before any sorting (the order of the research build)
  position              integer NOT NULL DEFAULT 0,
  hidden_at             timestamptz,
  hidden_by             text,
  import_hash           text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            text
);

CREATE INDEX ASYNC IF NOT EXISTS person_surname_idx ON fh.person (surname);
CREATE INDEX ASYNC IF NOT EXISTS person_birth_year_idx ON fh.person (birth_year);
CREATE INDEX ASYNC IF NOT EXISTS person_branch_idx ON fh.person (branch_id);

-- One field of one person that an administrator has hidden (the value stays in the person row).
CREATE TABLE IF NOT EXISTS fh.hidden_field (
  person_id   text NOT NULL REFERENCES fh.person (id),
  field       text NOT NULL,
  hidden_at   timestamptz NOT NULL,
  hidden_by   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, field)
);

-- One row per child-and-parent pair. is_possible: kept beside the child as a possible parent (a lead,
-- or a rival claim) and never drawn as an ancestor. When the pair is (also) a step relation,
-- step_position is set (its place among the child's step relations) and via_parent_id is the parent
-- this person is or was married to; step_timing says whether that marriage came after the child's
-- birth ('after-birth': a step-parent), before it ('before-birth') or is undated ('unknown'). A link graded 'rejected' stays in the table
-- as a claim that was looked at and is left out of the tree.
CREATE TABLE IF NOT EXISTS fh.parent_link (
  child_id       text NOT NULL REFERENCES fh.person (id),
  parent_id      text NOT NULL REFERENCES fh.person (id),
  kind           text NOT NULL DEFAULT 'birth' CHECK (kind IN ('birth', 'adoptive', 'step', 'foster')),
  grade          text NOT NULL DEFAULT 'confirmed' CHECK (grade IN ('confirmed', 'probable', 'lead', 'rejected', 'alternative', 'unknown')),
  evidence       text,
  is_possible    boolean NOT NULL DEFAULT false,
  step_timing    text CHECK (step_timing IN ('after-birth', 'before-birth', 'unknown')),
  via_parent_id  text,
  position       integer NOT NULL DEFAULT 0,
  step_position  integer,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text,
  PRIMARY KEY (child_id, parent_id),
  CHECK (child_id <> parent_id)
);

CREATE INDEX ASYNC IF NOT EXISTS parent_link_parent_idx ON fh.parent_link (parent_id);

-- A marriage or partnership. person_a_id sorts before person_b_id, so a couple has one row.
-- text_a / text_b: the marriage as each person's own record words it.
CREATE TABLE IF NOT EXISTS fh.partnership (
  id           text PRIMARY KEY,
  person_a_id  text NOT NULL REFERENCES fh.person (id),
  person_b_id  text NOT NULL REFERENCES fh.person (id),
  kind         text NOT NULL DEFAULT 'marriage',
  start_date   text,
  start_year   integer,
  start_place  text,
  end_date     text,
  end_reason   text,
  grade        text NOT NULL DEFAULT 'confirmed' CHECK (grade IN ('confirmed', 'probable', 'lead', 'rejected', 'alternative', 'unknown')),
  evidence     text,
  text_a       text,
  text_b       text,
  position_a   integer NOT NULL DEFAULT 0,
  position_b   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text,
  UNIQUE (person_a_id, person_b_id),
  CHECK (person_a_id < person_b_id)
);

CREATE INDEX ASYNC IF NOT EXISTS partnership_b_idx ON fh.partnership (person_b_id);

-- Everything dated in a life, including where they lived (kind 'residence', with year and end_year).
CREATE TABLE IF NOT EXISTS fh.event (
  id          text PRIMARY KEY,
  person_id   text NOT NULL REFERENCES fh.person (id),
  -- named, so that a later migration can replace it (006 adds the life milestones)
  kind        text NOT NULL DEFAULT 'other' CONSTRAINT event_kind_known CHECK (kind IN ('birth', 'baptism', 'residence', 'work', 'military', 'migration', 'marriage', 'death', 'burial', 'other')),
  date_text   text,
  year        integer,
  end_year    integer,
  place_id    text REFERENCES fh.place (id),
  place_text  text,
  text        text,
  -- 'timeline': a line of the person's timeline. 'lived': a home read from the "lived" summary.
  -- 'self': added by the person themselves from their account (contributed_by).
  origin      text NOT NULL DEFAULT 'timeline',
  position    integer NOT NULL DEFAULT 0,
  contributed_by   text,
  contribution_id  text,
  -- 'pending': the member's own entry, shown to them and to administrators only, until approved
  review      text NOT NULL DEFAULT 'approved' CHECK (review IN ('pending', 'approved')),
  hidden_at   timestamptz,
  hidden_by   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text
);

CREATE INDEX ASYNC IF NOT EXISTS event_person_year_idx ON fh.event (person_id, year);

CREATE TABLE IF NOT EXISTS fh.source (
  id           text PRIMARY KEY,
  -- the number the site cites it by
  number       integer NOT NULL UNIQUE,
  title        text NOT NULL,
  kind         text,
  url          text,
  says         text,
  quote        text,
  checked      text,
  held_by      text,
  reference    text,
  branch_id    text REFERENCES fh.branch (id),
  -- where the research noted it (a branch id, or wording such as "earlier tree")
  origin       text,
  dead_link    boolean NOT NULL DEFAULT false,
  wayback_url  text,
  copy_kept    boolean NOT NULL DEFAULT false,
  position     integer NOT NULL DEFAULT 0,
  hidden_at    timestamptz,
  hidden_by    text,
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text
);

-- The scans and saved copies of a source, in page order. bucket: 'archive' (saved copies, scans)
-- or 'data'. role: scan | saved-page | page-text | printed-pdf | archive-capture.
CREATE TABLE IF NOT EXISTS fh.source_file (
  id             text PRIMARY KEY,
  source_id      text NOT NULL REFERENCES fh.source (id),
  bucket         text NOT NULL DEFAULT 'archive' CHECK (bucket IN ('archive', 'data')),
  s3_key         text NOT NULL,
  role           text NOT NULL CHECK (role IN ('scan', 'saved-page', 'page-text', 'printed-pdf', 'archive-capture')),
  page_number    integer NOT NULL DEFAULT 1,
  content_type   text,
  bytes          bigint,
  sha256         text,
  original_name  text,
  added_by       text,
  added_at       timestamptz NOT NULL DEFAULT now(),
  hidden_at      timestamptz,
  hidden_by      text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS source_file_source_idx ON fh.source_file (source_id, page_number);

-- What a source proves: exactly one of a person, an event, a partnership, or a parent link.
CREATE TABLE IF NOT EXISTS fh.citation (
  id              text PRIMARY KEY,
  source_id       text NOT NULL REFERENCES fh.source (id),
  person_id       text REFERENCES fh.person (id),
  event_id        text REFERENCES fh.event (id),
  partnership_id  text REFERENCES fh.partnership (id),
  child_id        text,
  parent_id       text,
  note            text,
  position        integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text,
  FOREIGN KEY (child_id, parent_id) REFERENCES fh.parent_link (child_id, parent_id),
  CHECK ((child_id IS NULL) = (parent_id IS NULL)),
  -- named, so that a later migration can replace it (005 adds journeys as a fifth target)
  CONSTRAINT citation_one_target CHECK (
    (CASE WHEN person_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN event_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN partnership_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN child_id IS NULL THEN 0 ELSE 1 END) = 1
  )
);

CREATE INDEX ASYNC IF NOT EXISTS citation_source_idx ON fh.citation (source_id);
CREATE INDEX ASYNC IF NOT EXISTS citation_person_idx ON fh.citation (person_id);
CREATE INDEX ASYNC IF NOT EXISTS citation_event_idx ON fh.citation (event_id);
CREATE INDEX ASYNC IF NOT EXISTS citation_partnership_idx ON fh.citation (partnership_id);
CREATE INDEX ASYNC IF NOT EXISTS citation_link_idx ON fh.citation (child_id, parent_id);

-- A picture. The file is in the data bucket (s3_key); gallery_hidden keeps a picture that is only
-- someone's portrait crop out of the gallery, which is not the administrator's hide (hidden_at).
CREATE TABLE IF NOT EXISTS fh.media (
  id                   text PRIMARY KEY,
  s3_key               text NOT NULL,
  avatar_s3_key        text,
  kind                 text,
  caption              text,
  year                 text,
  taken_date           text,
  taken_year           integer,
  credit               text,
  page_url             text,
  rights               text,
  width                integer,
  height               integer,
  identity_confidence  text,
  place_id             text REFERENCES fh.place (id),
  -- where it was taken, as written (town level for the living: no street addresses)
  place_text           text,
  gallery_hidden       boolean NOT NULL DEFAULT false,
  position             integer NOT NULL DEFAULT 0,
  -- 'import' (the research), 'self' (a member's own picture, contributed_by), 'admin'
  origin               text NOT NULL DEFAULT 'import',
  contributed_by       text,
  contribution_id      text,
  review               text NOT NULL DEFAULT 'approved' CHECK (review IN ('pending', 'approved')),
  -- the square portrait crop the member chose, in the picture's own pixels: {x, y, size}
  avatar_crop          jsonb,
  hidden_at            timestamptz,
  hidden_by            text,
  import_hash          text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           text
);

-- Who is in a picture. position orders the people of a picture, person_position the pictures of a person.
CREATE TABLE IF NOT EXISTS fh.media_person (
  media_id            text NOT NULL REFERENCES fh.media (id),
  person_id           text NOT NULL REFERENCES fh.person (id),
  is_profile_picture  boolean NOT NULL DEFAULT false,
  position            integer NOT NULL DEFAULT 0,
  person_position     integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (media_id, person_id)
);

CREATE INDEX ASYNC IF NOT EXISTS media_person_person_idx ON fh.media_person (person_id);

CREATE TABLE IF NOT EXISTS fh.story (
  slug         text PRIMARY KEY,
  position     integer NOT NULL DEFAULT 0,
  branch_id    text,
  side         text,
  kicker       text,
  title        text NOT NULL,
  dek          text,
  hero         text,
  body         jsonb,
  hidden_at    timestamptz,
  hidden_by    text,
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text
);

CREATE TABLE IF NOT EXISTS fh.story_person (
  story_slug  text NOT NULL REFERENCES fh.story (slug),
  person_id   text NOT NULL REFERENCES fh.person (id),
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (story_slug, person_id)
);

CREATE INDEX ASYNC IF NOT EXISTS story_person_person_idx ON fh.story_person (person_id);

-- The research notebooks (service records, places to see, tasks, ends of line), the site's own
-- headline figures, and the live state of the task list: JSON documents for this first cut.
CREATE TABLE IF NOT EXISTS fh.document (
  kind         text NOT NULL,
  id           text NOT NULL,
  body         jsonb NOT NULL,
  import_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
