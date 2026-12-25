-- Database roles. Nobody but the migration runner signs in as `admin`.
--   fh_api     the API function: reads and writes the rows, cannot change the schema
--   fh_export  the nightly export: reads only
-- On DSQL each is mapped to one Lambda execution role with `AWS IAM GRANT <role> TO '<role arn>'`;
-- the runner does that from the stack outputs, because the ARN holds the account id and does not
-- belong in the repository. On local PostgreSQL the roles exist and nothing signs in as them.
--
-- Lines marked `-- @role` create a role: the runner skips one whose role already exists (CREATE ROLE
-- has no IF NOT EXISTS).

-- @role fh_api
CREATE ROLE fh_api WITH LOGIN;
-- @role fh_export
CREATE ROLE fh_export WITH LOGIN;

GRANT USAGE ON SCHEMA fh TO fh_api;
GRANT USAGE ON SCHEMA fh TO fh_export;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA fh TO fh_api;
GRANT SELECT ON ALL TABLES IN SCHEMA fh TO fh_export;

-- the API never rewrites the migration record
REVOKE INSERT, UPDATE, DELETE ON fh.schema_migration FROM fh_api;
