-- Journeys: travelling from one place to another. A family crossing an ocean on a named ship, one
-- person moving across a country, a regiment's march. One journey can carry a whole family or a
-- ship's company; a person can have many. Documents and objects hang off a journey the way they
-- hang off a person: a citation may point at it (a passenger list, a manifest, a land-entry
-- record), and so may pictures, places to visit and chapters.

CREATE TABLE IF NOT EXISTS fh.journey (
  id                   text PRIMARY KEY,
  title                text NOT NULL,
  -- emigration: to another country. migration: within a country, to settle. relocation: a move of
  -- home for work or family. voyage: a passage by sea that is the point of the record. military: a
  -- movement under orders. return: going back.
  kind                 text NOT NULL DEFAULT 'other' CHECK (kind IN ('emigration', 'migration', 'relocation', 'voyage', 'military', 'return', 'other')),
  -- where from and where to: the shared place rows (their coordinates, when they have any, are what
  -- a map draws the journey with) and the places as the record wrote them
  from_place_id        text REFERENCES fh.place (id),
  to_place_id          text REFERENCES fh.place (id),
  from_text            text,
  to_text              text,
  depart_date_text     text,
  depart_year          integer,
  arrive_date_text     text,
  arrive_year          integer,
  means                text NOT NULL DEFAULT 'unknown' CHECK (means IN ('ship', 'wagon', 'rail', 'road', 'air', 'foot', 'river', 'unknown')),
  -- the name of the ship or the train
  vessel               text,
  route                text,
  summary              text,
  grade                text NOT NULL DEFAULT 'unknown' CHECK (grade IN ('confirmed', 'probable', 'lead', 'rejected', 'unknown')),
  evidence             text,
  -- a wider movement the journey was part of: an id of fh.historical_event (not a foreign key:
  -- the shared timeline is re-seeded from its file; an id that is gone is simply not shown)
  historical_event_id  text,
  position             integer NOT NULL DEFAULT 0,
  -- import: from the research. site: made on the site (by an administrator, or from a suggestion)
  origin               text NOT NULL DEFAULT 'import',
  contributed_by       text,
  suggestion_id        text,
  hidden_at            timestamptz,
  hidden_by            text,
  import_hash          text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           text
);

CREATE INDEX ASYNC IF NOT EXISTS journey_depart_idx ON fh.journey (depart_year);

CREATE INDEX ASYNC IF NOT EXISTS journey_from_idx ON fh.journey (from_place_id);

CREATE INDEX ASYNC IF NOT EXISTS journey_to_idx ON fh.journey (to_place_id);

-- Who travelled, in the order the record lists them.
CREATE TABLE IF NOT EXISTS fh.journey_person (
  journey_id  text NOT NULL REFERENCES fh.journey (id),
  person_id   text NOT NULL REFERENCES fh.person (id),
  role        text NOT NULL DEFAULT 'traveller' CHECK (role IN ('traveller', 'head', 'born-on-the-way', 'died-on-the-way', 'crew')),
  -- the age as the document gives it ("34", "infant", "9 months")
  age_text    text,
  note        text,
  -- how sure it is that this person made the journey, when that differs from the journey's own grade
  grade       text,
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (journey_id, person_id)
);

CREATE INDEX ASYNC IF NOT EXISTS journey_person_person_idx ON fh.journey_person (person_id);

-- Ports and waypoints between the start and the end, in order (seq 1 is the first after leaving).
CREATE TABLE IF NOT EXISTS fh.journey_stop (
  journey_id  text NOT NULL REFERENCES fh.journey (id),
  seq         integer NOT NULL,
  place_id    text REFERENCES fh.place (id),
  place_text  text,
  date_text   text,
  year        integer,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (journey_id, seq)
);

-- A picture of the ship, a page of the manifest.
CREATE TABLE IF NOT EXISTS fh.media_journey (
  media_id    text NOT NULL REFERENCES fh.media (id),
  journey_id  text NOT NULL REFERENCES fh.journey (id),
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (media_id, journey_id)
);

CREATE INDEX ASYNC IF NOT EXISTS media_journey_journey_idx ON fh.media_journey (journey_id);

-- A museum object, a memorial or a replica connected with the journey.
CREATE TABLE IF NOT EXISTS fh.journey_place_to_visit (
  journey_id         text NOT NULL REFERENCES fh.journey (id),
  place_to_visit_id  text NOT NULL REFERENCES fh.place_to_visit (id),
  position           integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (journey_id, place_to_visit_id)
);

CREATE INDEX ASYNC IF NOT EXISTS journey_place_to_visit_visit_idx ON fh.journey_place_to_visit (place_to_visit_id);

-- The chapters that tell the journey.
CREATE TABLE IF NOT EXISTS fh.story_journey (
  story_slug  text NOT NULL REFERENCES fh.story (slug),
  journey_id  text NOT NULL REFERENCES fh.journey (id),
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (story_slug, journey_id)
);

CREATE INDEX ASYNC IF NOT EXISTS story_journey_journey_idx ON fh.story_journey (journey_id);

-- A citation may point at a journey. The rule "exactly one target" is replaced by one that counts
-- the journey too. Constraints added to a table that exists are added NOT VALID (Aurora DSQL takes
-- no other form): they hold for every row written from now on, and every earlier row satisfies
-- the new rule because it satisfied the old one.
ALTER TABLE fh.citation ADD COLUMN IF NOT EXISTS journey_id text;

ALTER TABLE fh.citation DROP CONSTRAINT IF EXISTS citation_one_target;

ALTER TABLE fh.citation DROP CONSTRAINT IF EXISTS citation_check1;

ALTER TABLE fh.citation DROP CONSTRAINT IF EXISTS citation_target;

ALTER TABLE fh.citation ADD CONSTRAINT citation_target CHECK (
    (CASE WHEN person_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN event_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN partnership_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN child_id IS NULL THEN 0 ELSE 1 END)
    + (CASE WHEN journey_id IS NULL THEN 0 ELSE 1 END) = 1
  ) NOT VALID;

ALTER TABLE fh.citation DROP CONSTRAINT IF EXISTS citation_journey_fk;

ALTER TABLE fh.citation ADD CONSTRAINT citation_journey_fk FOREIGN KEY (journey_id) REFERENCES fh.journey (id) NOT VALID;

CREATE INDEX ASYNC IF NOT EXISTS citation_journey_idx ON fh.citation (journey_id);
