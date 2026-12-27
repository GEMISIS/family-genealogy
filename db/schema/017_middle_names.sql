-- Middle names: those a person goes by now, and those they had at birth when they were others.
--
-- Two plain nullable columns, each in a statement of its own, as Aurora DSQL takes it. Nothing here
-- changes a row that is there, and nothing has to be backfilled: the API reads first and middle names
-- from the display name (services/api/src/core/name-parts.ts), and a column counts only where the part
-- was set on the site (its mark in fh.person.site_fields: `part.middle`, `part.birthMiddle`). Both are
-- null everywhere else. given_names keeps what it held: the first name where `part.given` is marked,
-- otherwise all the given names together, as the display name says them.

-- The middle name or names in use now, a surname at birth kept as a middle name included ("Ann Sedge").
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS middle_names text;

-- The middle name or names at birth ("Ann"), beside birth_surname.
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS birth_middle_names text;
