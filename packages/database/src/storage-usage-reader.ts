/**
 * An organization's storage usage in bytes (PT-3a, ADR-0198 Decision 1),
 * summed from the rows in one statement. No counter is kept, as no Unit
 * balance is (`schema.prisma`, the ledger's note).
 *
 * Photos: every row of the organization whose deletion is not requested and
 * whose Property is not deleted (Q6). Joining the Property keeps out a deleted
 * Property's photos even where its delete loop stopped half-way (CTO call C8).
 *
 * - `READY`, and a `REJECTED` row that reached `READY` (a thumbnail key; the
 *   analysis review's rejection, until Owner call 2(a)): original + normalized
 *   + thumbnail (Q4, Q5; Q5 is the last term alone). NULL counts 0 (Q12).
 * - `PENDING_UPLOAD`, `UPLOADED`, `SCANNING`, `PROCESSING`: the declared size
 *   (Q7).
 * - Anything else counts 0: `QUARANTINED`, an upload's `REJECTED`, `FAILED`
 *   (until Owner call 2(b)), `DELETION_PENDING`, `DELETED` (Q6, Q7, Q17).
 *
 * Videos: one per video project of a Property not deleted, the newest job
 * holding a current deliverable (`DISTINCT ON`), counted by its composition's
 * `outputSizeBytes` (Q8). An older version, the Clean Master and scene media
 * have columns of their own that this never reads (ADR-0052 Decision 17).
 *
 * The total is cast to `bigint` (PostgreSQL's SUM of a `bigint` is
 * `numeric`, so no sum overflows before the cast); the domain takes it as a
 * safe integer or fails closed (CTO call C9). `countedPhotoBytes` restates
 * the photo rule for the in-memory reader: a change to one is a change to
 * both. It takes a transaction client, so PT-3b1 can read it under the
 * organization's lock. `storageUsageStatement` is the statement itself, so
 * PT-3a2's measurement explains the very text the reader runs. It is for
 * that measurement only and stays out of the package index: a caller runs
 * the usage read through the reader and its fail-closed conversion.
 *
 * PT-3b2 (ADR-0201): the reader can leave one photo's row out of the photo
 * part, for the admission at `READY` alone. The rule stays in this one
 * statement; asked for no row, the statement's text is unchanged, byte for
 * byte (the fragment is interpolated at the end of a line).
 */

import { Prisma } from "@prisma/client";
import { storageUsageFromSum, type StorageUsageReader } from "@app/domain";
import { AppError } from "@app/shared";

export function storageUsageStatement(organizationId: string, excludingAssetId: string | null = null): Prisma.Sql {
  // One photo's row left out, for the admission at `READY` alone (ADR-0201). With none, `Prisma.empty` sits at the
  // end of a line and adds no character, so the text is byte for byte PT-3a2's measured one.
  const excluded = excludingAssetId === null ? Prisma.empty : Prisma.sql` AND a."id" <> ${excludingAssetId}`;
  return Prisma.sql`
        SELECT (
          COALESCE((
            SELECT SUM(
              CASE
                WHEN a."status" = 'READY' OR (a."status" = 'REJECTED' AND a."thumbnailKey" IS NOT NULL)
                  THEN COALESCE(a."originalSizeBytes", 0)::bigint
                     + COALESCE(a."sizeBytes", 0)::bigint
                     + COALESCE(a."thumbnailSizeBytes", 0)::bigint
                WHEN a."status" IN ('PENDING_UPLOAD', 'UPLOADED', 'SCANNING', 'PROCESSING')
                  THEN COALESCE(a."declaredSizeBytes", 0)::bigint
                ELSE 0::bigint
              END)
              FROM "media_assets" a
              JOIN "properties" p ON p."id" = a."propertyId" AND p."organizationId" = a."organizationId"
             WHERE a."organizationId" = ${organizationId}
               AND a."deletionRequestedAt" IS NULL
               AND p."status" <> 'DELETED'${excluded}
          ), 0)
          + COALESCE((
            SELECT SUM(COALESCE(c."outputSizeBytes", 0))
              FROM (
                SELECT DISTINCT ON (vp."id") j."currentDeliverableVersionId" AS "versionId"
                  FROM "video_projects" vp
                  JOIN "properties" p ON p."id" = vp."propertyId" AND p."organizationId" = vp."organizationId"
                  JOIN "generation_jobs" j ON j."videoProjectId" = vp."id"
                 WHERE vp."organizationId" = ${organizationId}
                   AND p."status" <> 'DELETED'
                   AND j."currentDeliverableVersionId" IS NOT NULL
                 ORDER BY vp."id", j."createdAt" DESC, j."id" DESC
              ) current_video
              JOIN "generation_deliverable_compositions" c ON c."deliverableVersionId" = current_video."versionId"
          ), 0)
        )::bigint AS "usageBytes"
      `;
}

export function createStorageUsageReader(db: Prisma.TransactionClient): StorageUsageReader {
  return {
    async usageOf(organizationId, excludingAssetId) {
      const rows = await db.$queryRaw<{ usageBytes: bigint }[]>(
        storageUsageStatement(organizationId, excludingAssetId ?? null),
      );
      const row = rows[0];
      // One row always: two scalar subqueries. None is a defect, never a zero.
      if (row === undefined) throw new AppError("INTERNAL_ERROR", "The storage usage was not read");
      return storageUsageFromSum(row.usageBytes);
    },
  };
}
