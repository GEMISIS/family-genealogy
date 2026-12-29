-- "Searched before": where somebody looked for a person and found nothing, or nothing the record lacks, so that
-- nobody makes the same search again (services/api/src/core/searches.ts).
--
-- One new table, the one statement Aurora DSQL takes in a transaction; its index is 023. Nothing here changes a row that
-- is there. Until it is applied the site reads no searches and answers that it is being updated to whoever reports one.
--
-- person_id is not a foreign key: these rows never hold a person back. They go with the person, and follow a merge
-- (services/api/src/db/searches.ts).
-- same_key: a hash of the place and the terms, whatever their spelling: the same search reported again is this row.
-- place, url, terms: where, its address when it has one (never fetched), and the names, years and places tried.
-- result: 'nothing', or 'nothing new' (only what the record has already). A search that found something is a finding,
-- and is sent as one, with its source.
-- coverage, questions, note: how thorough it was, what it was to answer, what it could not cover.
-- searched_on: the last day, yyyy-mm-dd. times: how often it was reported.
-- runs: each report, [{on, at, by: "<account>", via: "web" | "mcp"}]: who made it is read from the account while there is one.
CREATE TABLE IF NOT EXISTS fh.record_search (
  id           text PRIMARY KEY,
  person_id    text NOT NULL,
  same_key     text NOT NULL,
  place        text NOT NULL,
  url          text,
  terms        text NOT NULL,
  result       text NOT NULL CONSTRAINT record_search_result_known CHECK (result IN ('nothing', 'nothing new')),
  coverage     text CONSTRAINT record_search_coverage_known CHECK (coverage IN ('first page', 'every result', 'gap in the collection')),
  questions    jsonb,
  note         text,
  searched_on  text NOT NULL,
  times        integer NOT NULL DEFAULT 1,
  runs         jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
