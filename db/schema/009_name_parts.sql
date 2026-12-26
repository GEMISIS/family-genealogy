-- Names in parts: given names, surname, suffix and nickname of each person.
--
-- given_names, surname, name_suffix and birth_surname are columns of fh.person since 001 (and
-- surname is indexed there), so only the nickname is new: a plain nullable column, in a statement of
-- its own, as Aurora DSQL takes it. Nothing here changes a row that is there. A column is empty until
-- the import or a change on the site fills it; the API reads the parts from the display name until
-- then, so nothing has to be backfilled. Surnames are matched in memory, never in SQL (DSQL has no
-- index on an expression such as lower(surname)), so there is no new index.
ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS nickname text;
