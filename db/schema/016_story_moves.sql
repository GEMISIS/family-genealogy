-- A story's address follows its title, and every address it had before keeps working.
--
-- One plain nullable column, as Aurora DSQL takes it. Nothing here changes a row that is there.

-- Set on a former address: the slug the story is at now (services/api/src/db/story-moves.ts). Such a
-- row is only a marker: hidden, without text or links, its title the one the story had when it left.
-- Whenever the story moves again every marker is pointed at the new address, so one step is always
-- enough. Empty: a story.
ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS moved_to text;
