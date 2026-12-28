-- A contribution outlives the account it came from.
--
-- What a member added about themselves is part of the record once an administrator has approved it, and an
-- administrator's to decide until then: neither ends with their account. So account_id is no foreign key any more,
-- like the author of a suggestion (fh.suggestion.author_id) and the member of an invite (fh.invite_use.account_id):
-- while it was one, an account that had ever used "My story" could not be removed.
--
-- One statement, as Aurora DSQL takes it, dropped by the name the database gave it. No row changes, and code from
-- before this migration works with it as it did.
ALTER TABLE fh.contribution DROP CONSTRAINT IF EXISTS contribution_account_id_fkey;
