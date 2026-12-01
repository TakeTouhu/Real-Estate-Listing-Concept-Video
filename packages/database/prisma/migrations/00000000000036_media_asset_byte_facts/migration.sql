-- PT-2a — the sizes a photo keeps (ADR-0195).
--
--   media_assets.declaredSizeBytes   the size the upload link was asked for;
--                                    written once, when the row is made
--   media_assets.originalSizeBytes   the uploaded original's size, from the
--                                    completion's first step on
--   media_assets.thumbnailSizeBytes  the thumbnail's size, from READY on
--
-- "sizeBytes" keeps its meaning: the original's size at UPLOADED, the
-- normalized copy's from READY on. Nothing counts any of these yet (PT-3a).
--
-- Additive only, and nullable: every existing row keeps NULL in all three,
-- so a photo from before counts its normalized size only (Q12). No existing
-- row is read, updated or deleted, and migrations 0 through 35 are not
-- touched. No explicit transaction (ADR-0193).
--
-- The CHECKs cannot be expressed in Prisma, so the schema drift check does
-- not see them. They bound nothing above: the 25 MiB limit stays in the
-- service.

-- AlterTable
ALTER TABLE "media_assets" ADD COLUMN     "declaredSizeBytes" INTEGER,
ADD COLUMN     "originalSizeBytes" INTEGER,
ADD COLUMN     "thumbnailSizeBytes" INTEGER;

-- One statement, so the new columns are checked in one pass.
ALTER TABLE "media_assets"
  ADD CONSTRAINT "media_assets_declared_size_check" CHECK ("declaredSizeBytes" > 0),
  ADD CONSTRAINT "media_assets_original_size_check" CHECK ("originalSizeBytes" > 0),
  ADD CONSTRAINT "media_assets_thumbnail_size_check" CHECK ("thumbnailSizeBytes" > 0);
