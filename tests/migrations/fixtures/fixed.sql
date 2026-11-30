-- A rehearsal fixture, never a migration (tests/migrations/rehearse.sh, PT-8f): fails.sql with its bug removed, as an
-- allow-listed replacement would be (ADR-0193 Decision 6).
CREATE TABLE "rehearsal_fixed_forward" ("id" INTEGER PRIMARY KEY, "note" TEXT NOT NULL);
INSERT INTO "rehearsal_fixed_forward" ("id", "note") VALUES (1, 'kept once the file finishes');
