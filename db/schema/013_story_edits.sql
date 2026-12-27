-- A chapter as one markdown document, and a research chapter that was then changed on the site.
--
-- Plain nullable columns, each in a statement of its own, as Aurora DSQL takes them. Nothing here
-- changes a row that is there.

-- The chapter's text (services/api/src/core/story-md.ts). `body`, the typed blocks, stays as the
-- older form: while this is empty the API composes the document from it, so nothing has to be
-- backfilled. The import fills it; publishing from the site writes it and empties `body`.
ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS body_md text;

-- When a chapter's text was last replaced on the site. An import never writes over such a chapter
-- (nor over one with `contributed_by` set, which is every chapter changed before this column).
ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS site_edited_at timestamptz;

-- What the research says for such a chapter, once it says something else than the site, waiting for
-- an administrator. Empty: nothing is waiting.
ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS body_md_research text;
