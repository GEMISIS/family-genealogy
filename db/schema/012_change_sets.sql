-- Change sets (several changes to one page sent and reviewed together), how a decision was made, and
-- the account switch that lets an administrator's own assistants act with their rights.
--
-- Plain nullable columns, each in a statement of its own, a new table, and indexes built in the
-- background: the only forms Aurora DSQL takes. Nothing here changes a row that is there. Every new
-- column starts empty, and empty means "as before".

-- "My assistants may act with my administrator rights": true, or empty/false for off (a column added to
-- a table that exists cannot carry a default on DSQL). It counts only while the account really is an
-- administrator at the identity provider. assistant_admin_at: when the switch was last changed.
ALTER TABLE fh.account ADD COLUMN IF NOT EXISTS assistant_admin boolean;

ALTER TABLE fh.account ADD COLUMN IF NOT EXISTS assistant_admin_at timestamptz;

-- The set a suggestion of any kind was sent in (empty: it was sent on its own), and its place in it,
-- counted from 0: the order it is decided in. Not a foreign key: a set never holds a suggestion back.
ALTER TABLE fh.suggestion ADD COLUMN IF NOT EXISTS batch_id text;

ALTER TABLE fh.suggestion ADD COLUMN IF NOT EXISTS batch_seq integer;

-- Where it was decided: 'web' (the site), 'mcp' (through an assistant). Empty: before this was kept, or not decided.
ALTER TABLE fh.suggestion ADD COLUMN IF NOT EXISTS decided_via text;

-- What was sent together, and by whom. target_id is not a foreign key (a person may leave the record, a
-- journey or a chapter may not be made yet); target_name is its name when the set was sent.
CREATE TABLE IF NOT EXISTS fh.change_set (
  id           text PRIMARY KEY,
  author_id    text NOT NULL,
  author_name  text NOT NULL DEFAULT '',
  via          text NOT NULL DEFAULT 'web' CHECK (via IN ('web', 'mcp')),
  target_kind  text NOT NULL CHECK (target_kind IN ('person', 'new-person', 'journey', 'story')),
  target_id    text,
  target_name  text,
  summary      text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ASYNC IF NOT EXISTS suggestion_batch_idx ON fh.suggestion (batch_id, status);

CREATE INDEX ASYNC IF NOT EXISTS change_set_created_idx ON fh.change_set (created_at);
