-- PUBLIC may not create temporary tables in the database this is applied to (CTO call C12, ADR-0216 Decision 7).
-- No application code creates one; they were the one table creation PUBLIC still held. CI's production-mode job
-- applies it before the ops command runs, and G1 applies it to the production database, connected to that database:
--   psql -X -w -q -1 -v ON_ERROR_STOP=1 -d <database> -f infra/database/revoke-public-temporary.sql
-- psql names the connected database in its variable DBNAME. It makes no role and holds no credential. A superuser is
-- not bound by it, nor a role that owns the database.
REVOKE TEMPORARY ON DATABASE :"DBNAME" FROM PUBLIC;
