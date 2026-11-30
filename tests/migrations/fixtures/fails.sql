-- A rehearsal fixture, never a migration (tests/migrations/rehearse.sh, PT-8f): SQL that is wrong. The table and its
-- row would stay only if the file finished; the division fails it, so the whole file rolls back.
CREATE TABLE "rehearsal_fixed_forward" ("id" INTEGER PRIMARY KEY, "note" TEXT NOT NULL);
INSERT INTO "rehearsal_fixed_forward" ("id", "note") VALUES (1, 'kept once the file finishes');
SELECT 1/0;
