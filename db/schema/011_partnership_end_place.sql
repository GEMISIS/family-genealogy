-- Where a marriage or partnership ended (a divorce's court town), beside end_date and end_reason
-- (001). One plain nullable column, in a statement of its own, as Aurora DSQL takes it. Nothing here
-- changes a row that is there: empty means "not said".
ALTER TABLE fh.partnership ADD COLUMN IF NOT EXISTS end_place text;
