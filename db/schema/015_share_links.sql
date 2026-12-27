-- Share links: a link a member sends to a relative, whose preview (title, line, picture) anyone holding
-- the link can see for a few hours. What the link points at always needs a sign-in.
--
-- A new table and an index built in the background, each in a statement of its own, as Aurora DSQL
-- takes them. Nothing here changes a row that is there.

-- The link's token is never stored, only its SHA-256 (token_hash); `id` is what the pages use to name
-- a link and is not a secret. target_id is a person's id, a story's slug or a place to visit's id: not a
-- foreign key, because a link outlives what it points at (it then leads nowhere), and neither is
-- created_by (an account may be removed). preview_until is when the preview ends; stopping one early
-- moves it to that moment and says who did.
CREATE TABLE IF NOT EXISTS fh.share_link (
  id             text PRIMARY KEY,
  token_hash     text NOT NULL UNIQUE,
  kind           text NOT NULL CHECK (kind IN ('person', 'story', 'place')),
  target_id      text NOT NULL,
  created_by     text NOT NULL,
  preview_until  timestamptz NOT NULL,
  stopped_at     timestamptz,
  stopped_by     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS share_link_maker_idx ON fh.share_link (created_by, preview_until);
