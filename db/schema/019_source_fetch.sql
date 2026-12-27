-- The site's own copy of a web page cited as a source: what became of fetching it, one row for each source
-- added on the site (services/api/src/core/web-copies.ts). The copy itself is in fh.source_file.
--
-- A new table, a database role and its rights, each in a statement of its own, as Aurora DSQL takes them.
-- Nothing here changes a row that is there, and nothing has to be backfilled: a source with an address and
-- no row here has not been tried yet, and so is fetched by the next run.

-- source_id is not a foreign key: a source whose making is undone goes, and a run may be busy with it.
-- url is the address that was tried: when the source has another by now, it is tried anew.
-- state: 'wanted' (an administrator asked again), 'trying' (a run has it until next_at), 'waiting' (it
-- failed, and is tried again at next_at), 'kept', 'given-up'. next_at is empty when nothing more is to come.
-- reason says why the last try gave nothing, and stays empty for a copy that was kept.
CREATE TABLE IF NOT EXISTS fh.source_fetch (
  source_id    text PRIMARY KEY,
  url          text NOT NULL,
  state        text NOT NULL CONSTRAINT source_fetch_state_known CHECK (state IN ('wanted', 'trying', 'waiting', 'kept', 'given-up')),
  attempts     integer NOT NULL DEFAULT 0,
  reason       text CONSTRAINT source_fetch_reason_known CHECK (reason IN ('bad-address', 'not-public', 'unreachable', 'timeout', 'redirects', 'too-large', 'status', 'not-found', 'blocked', 'consent', 'login', 'empty', 'unsupported', 'storage', 'interrupted')),
  http_status  integer,
  last_at      timestamptz,
  next_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- The function that fetches the pages signs in as a role of its own: it reads sources, writes their files
-- and the rows above, and sees nothing else of the record (no people, no accounts). Mapped to its IAM role
-- by scripts/db-migrate.ts, as those of 003_roles.sql are.
-- @role fh_copier
CREATE ROLE fh_copier WITH LOGIN;
GRANT USAGE ON SCHEMA fh TO fh_copier;
GRANT SELECT, UPDATE ON fh.source TO fh_copier;
GRANT SELECT, INSERT, UPDATE ON fh.source_file TO fh_copier;
GRANT SELECT, INSERT, UPDATE, DELETE ON fh.source_fetch TO fh_copier;
GRANT SELECT, UPDATE ON fh.tree_version TO fh_copier;
