-- The sources a chapter draws on as a whole: those no sentence of its text marks.
--
-- One plain nullable column, as Aurora DSQL takes it. Nothing here changes a row that is there.

-- Numbers of the record's sources (fh.source.number), in the order they are shown. Empty: none. The
-- sources the text marks (`[^12]`) are read from the text and are not repeated here. Written only
-- by publishing from the site (services/api/src/db/story-writer.ts); an import leaves it alone.
ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS general_sources jsonb;
