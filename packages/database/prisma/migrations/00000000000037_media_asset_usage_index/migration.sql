-- PT-3a2 — the storage usage read's index (ADR-0199).
--
-- Every column the usage read (ADR-0198 Decision 1) takes from a photo, so
-- it reads this index alone, with no table page, wherever the visibility map
-- allows. Measured on a large organization before and after
-- (`docs/migration-notes.md`, "PT-3a2").
--
-- An index only: no row, column or constraint changes, and migrations 0
-- through 36 are not touched. Built CONCURRENTLY, so writes to media_assets
-- go on while it builds; CONCURRENTLY is alone in this file and there is no
-- explicit transaction (ADR-0193). If the build fails, it leaves an INVALID
-- index of this name: drop it (DROP INDEX CONCURRENTLY
-- "media_assets_usage_idx") before the migration is run again.
--
-- Prisma expresses it as a plain @@index, so the schema drift check sees it.
CREATE INDEX CONCURRENTLY "media_assets_usage_idx" ON "media_assets"(
  "organizationId", "propertyId", "status", "deletionRequestedAt", "thumbnailKey",
  "declaredSizeBytes", "originalSizeBytes", "sizeBytes", "thumbnailSizeBytes"
);
