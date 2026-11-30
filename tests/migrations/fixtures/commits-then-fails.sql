-- A rehearsal fixture, never a migration (tests/migrations/rehearse.sh, PT-8f): a COMMIT, which the rules refuse in a
-- new migration, then a failure. What came before the COMMIT stays; the rest rolls back.
CREATE TABLE "rehearsal_before_commit" ("id" INTEGER);
COMMIT;
CREATE TABLE "rehearsal_after_commit" ("id" INTEGER);
SELECT 1/0;
