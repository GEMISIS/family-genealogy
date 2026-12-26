-- A person's life story as one markdown document (docs/spec.md, "Life story in one document").
--
-- Plain nullable columns, each in a statement of its own, as Aurora DSQL takes them. Nothing here
-- changes a row that is there. `narrative` is empty until the import or a change on the site fills
-- it; the API composes the document from `summary` and `biography` until then, so nothing has to be
-- backfilled. Those two columns stay, as the document's older form, for everything that reads them.
-- That a story was changed on the site is marked in `site_fields` (`narrative`), as for any field.
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS narrative text;

-- What the research says, for a story changed on the site, once it says something new.
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS narrative_research text;
