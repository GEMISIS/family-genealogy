-- An invitation the site sends by email: the address it went to, and when it was last sent.
--
-- Two plain nullable columns, each in a statement of its own, as Aurora DSQL takes it. Nothing here changes a
-- row that is there, and nothing has to be backfilled: an invite without an address is one whose link an
-- administrator sent by hand, as every invite was before.
--
-- email is the only address that can register with the invite (services/api/src/core/invitations.ts), in the one
-- form addresses are kept in (lower case). It is kept as it is and not as a hash: the invitation is sent to it
-- again when an administrator asks, and the administrators' list says where it went. The code stays a hash.
ALTER TABLE fh.invite ADD COLUMN IF NOT EXISTS email text;

ALTER TABLE fh.invite ADD COLUMN IF NOT EXISTS sent_at timestamptz;
