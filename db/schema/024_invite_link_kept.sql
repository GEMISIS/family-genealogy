-- The link of an invite, kept so that an administrator can copy it again.
--
-- Until now only the SHA-256 of a code was stored (`code_hash`), so a link was shown once, when the invite was
-- made, and could not be given again. `code` is the code itself, for an invite whose link an administrator passes
-- on by hand: a person invite that was not emailed, and a group invite. The Invites page reads it for as long as
-- the invite can still be used (services/api/src/core/invites.ts, `linkOf`); revoking sets it back to NULL, and
-- no assistant is given it.
--
-- Two plain nullable columns, each in a statement of its own, as Aurora DSQL takes it. Nothing is backfilled and
-- nothing can be: an invite made before this has no code to keep, and its link stays the one that was shown then.
-- The code of an invite the site emailed is never written here (it is in that one message).
ALTER TABLE fh.invite ADD COLUMN IF NOT EXISTS code text;

ALTER TABLE fh.group_invite ADD COLUMN IF NOT EXISTS code text;
