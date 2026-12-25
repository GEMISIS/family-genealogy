-- Editing a person's page on the site ("Edit profile"), and an import that leaves what was edited
-- on the site alone.
--
-- Every statement is a plain nullable column added to a table that exists (the only form Aurora
-- DSQL takes), each in a statement of its own, or an index built in the background. Nothing here
-- changes a row that is there: every new column starts empty, and empty means "as before".

-- A change to a person's page is a suggestion of kind 'profile' (no new table, so no new grants).
-- The second person of a change that joins two people (a parent, a partner); who besides an
-- administrator must agree, as [{personId, by?, at?}] (null or empty: an administrator only, as for
-- every earlier kind); and in what role it was decided: self (the person's own change, applied at
-- once), subject (the person it is about agreed), admin, or sender (withdrawn).
ALTER TABLE fh.suggestion ADD COLUMN IF NOT EXISTS other_person_id text;

ALTER TABLE fh.suggestion ADD COLUMN IF NOT EXISTS approvals jsonb;

ALTER TABLE fh.suggestion ADD COLUMN IF NOT EXISTS decided_role text;

-- a person's page finds the changes about them, waiting or decided
CREATE INDEX ASYNC IF NOT EXISTS suggestion_person_idx ON fh.suggestion (person_id, status);

CREATE INDEX ASYNC IF NOT EXISTS suggestion_other_person_idx ON fh.suggestion (other_person_id, status);

-- "About": a short text in the person's or the family's own words, and the account that wrote it.
-- Not part of the research's record: the import never writes either column.
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS about text;

ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS about_by text;

-- Fields of the person's record changed on the site, with what the record held before:
-- {"born.d": {"at": "…", "by": "<account>", "was": "1950"}, "name": {…}, …}. The import keeps the
-- site's value of every field marked here; a change that puts the earlier value back removes the mark.
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS site_fields jsonb;

-- 'site': the link or partnership was made or last changed on the site, and the import leaves it
-- alone. Null: it is the research's, as every row was until now.
ALTER TABLE fh.parent_link ADD COLUMN IF NOT EXISTS origin text;

ALTER TABLE fh.partnership ADD COLUMN IF NOT EXISTS origin text;

-- The fact of the person a citation is for, when it is one of their own fields (born, died,
-- buried, name, sex). Null: the person as a whole, as every citation was until now.
ALTER TABLE fh.citation ADD COLUMN IF NOT EXISTS field text;

-- A picture in the record used as a source (a photograph of a certificate). Not a foreign key, as
-- fh.place_to_visit.media_id is not: a picture and a source are removed by their own routes.
ALTER TABLE fh.source ADD COLUMN IF NOT EXISTS media_id text;
