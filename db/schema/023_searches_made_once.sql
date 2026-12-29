-- One row for each search of a person (022): two reports of the same one at the same moment are one row, and a
-- person's page finds its own. Built in the background, as Aurora DSQL takes an index.
CREATE UNIQUE INDEX ASYNC IF NOT EXISTS record_search_once_idx ON fh.record_search (person_id, same_key);
