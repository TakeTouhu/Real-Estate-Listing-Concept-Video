import {
  Prisma,
  type MediaAsset as DbMediaAsset,
  type PrismaClient,
  type Property as DbProperty,
} from "@prisma/client";
import type {
  AbandonedUpload,
  AbandonedUploadState,
  MediaAsset,
  MediaAssetRepository,
  Property,
  PropertyRepository,
  Reach,
} from "@app/domain";
import {
  ABANDONED_UPLOAD_REASONS,
  abandonedUploadAudit,
  admitsUpload,
  countedPhotoBytes,
  STORAGE_FULL,
} from "@app/domain";
import { auditLogData } from "./audit-log-data";
import { createStorageUsageReader } from "./storage-usage-reader";

/**
 * The assignment condition a reach adds to the organization's Properties. An
 * empty group list matches nothing, as `GROUP` reaches no ungrouped Property.
 */
function reachFilter(reach: Reach): Prisma.PropertyWhereInput {
  switch (reach.scope) {
    case "ORGANIZATION":
      return {};
    case "GROUP":
      return { groupId: { in: [...reach.groupIds] } };
    case "OWN":
      return { responsibleUserId: reach.userId };
  }
}

/**
 * Whether a thrown value is Prisma's "no record matched the filter".
 *
 * Duck-typed on `code`, matching how `P2002` is already recognized elsewhere in
 * this package: importing Prisma's error class would tie every call site to a
 * runtime import for a check that is one string comparison.
 *
 * For a conditional update this is the **ordinary** outcome — the predicate did
 * not match — so it becomes `null` rather than an exception. Every other error
 * propagates: a connection failure must not be reported as a lost race.
 */
function isRecordNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2025";
}

/** Thrown inside a deletion's transaction to roll it back when the Property is gone or deleted already. */
class PropertyNotDeleted extends Error {}

const ACTIVE_STATUSES = [
  "PENDING_UPLOAD",
  "UPLOADED",
  "SCANNING",
  "PROCESSING",
  "READY",
] as const;

/**
 * A `properties` foreign key refusing the row: its responsible user is not a
 * member of the organization, or its group is gone. (An audit row's own
 * foreign key is the audit log's, and stays an error.)
 */
function isMissingAssignee(error: unknown): boolean {
  const { code, meta } = error as { code?: unknown; meta?: { modelName?: unknown } };
  return code === "P2003" && meta?.modelName === "Property";
}

function toProperty(r: DbProperty): Property {
  return {
    id: r.id,
    organizationId: r.organizationId,
    name: r.name,
    propertyType: r.propertyType,
    addressMasked: r.addressMasked,
    description: r.description,
    status: r.status,
    createdBy: r.createdBy,
    responsibleUserId: r.responsibleUserId,
    groupId: r.groupId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toAsset(r: DbMediaAsset): MediaAsset {
  return {
    id: r.id,
    organizationId: r.organizationId,
    propertyId: r.propertyId,
    storageKey: r.storageKey,
    originalFilename: r.originalFilename,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    declaredSizeBytes: r.declaredSizeBytes,
    originalSizeBytes: r.originalSizeBytes,
    thumbnailSizeBytes: r.thumbnailSizeBytes,
    width: r.width,
    height: r.height,
    sha256: r.sha256,
    perceptualHash: r.perceptualHash,
    status: r.status,
    failureReason: r.failureReason,
    thumbnailKey: r.thumbnailKey,
    createdBy: r.createdBy,
    deletionRequestedAt: r.deletionRequestedAt,
    retentionExpiresAt: r.retentionExpiresAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/**
 * A photo write admitted against the storage cap (ADR-0200, the CTO's call C2, option A): one READ COMMITTED
 * transaction locks the organization's row `FOR NO KEY UPDATE`, sums its usage (ADR-0198) and writes only while
 * usage plus `admittedBytes` stays at or below `capBytes`. A second admission waits on the lock and, at READ
 * COMMITTED, sums with the first one's row committed. NO KEY UPDATE, as the invitations' lock (ADR-0135): an audit
 * entry or a Property, which only refers to the organization, is written without waiting. The plan and the cap are
 * read before, so the lock covers only the sum and the write. No advisory lock is taken, so the cost admission's
 * lock order is untouched. No transaction limit is set: a bound is the owner's (`TODO.md`).
 */
function withinCap<T>(
  prisma: PrismaClient,
  organizationId: string,
  admittedBytes: number,
  capBytes: number,
  write: (assets: MediaAssetRepository) => Promise<T>,
  race?: { stillCurrent: (tx: Prisma.TransactionClient) => Promise<boolean>; lost: T },
  excludingAssetId?: string,
): Promise<T | typeof STORAGE_FULL> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${organizationId} FOR NO KEY UPDATE`;
      // A row another admission moved on while this one waited is a lost race, answered before the sum: that
      // admission's bytes are in the sum now, and would otherwise refuse this one as full.
      if (race && !(await race.stillCurrent(tx))) return race.lost;
      // At `READY`, the photo's own row is left out by its id (ADR-0201): it is admitted at its final size instead.
      const usage = await createStorageUsageReader(tx).usageOf(organizationId, excludingAssetId);
      if (!admitsUpload(usage, admittedBytes, capBytes)) return STORAGE_FULL;
      // The repository's own write on the transaction's client, as the review transaction builds it.
      return write(createPrismaPropertyRepositories(tx as unknown as PrismaClient).assets);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/**
 * Whether the photo's row is still at `status` and `updatedAt`, its deletion not requested: read under the lock
 * (ADR-0200, ADR-0231).
 */
function stillAt(asset: MediaAsset, status: MediaAsset["status"], updatedAt: Date) {
  return async (tx: Prisma.TransactionClient): Promise<boolean> =>
    (await tx.mediaAsset.count({
      where: { id: asset.id, organizationId: asset.organizationId, status, updatedAt, deletionRequestedAt: null },
    })) === 1;
}

/**
 * Prisma-backed property/asset repositories. Every lookup is filtered by
 * organizationId, so a row belonging to another tenant is simply not found —
 * tenant isolation is enforced in the data-access layer.
 */
export function createPrismaPropertyRepositories(prisma: PrismaClient): {
  properties: PropertyRepository;
  assets: MediaAssetRepository;
} {
  const properties: PropertyRepository = {
    async create(input, audit) {
      try {
        return await prisma.$transaction(async (tx) => {
          // The foreign keys share-lock the responsible user's membership and
          // the group: a removal or deletion commits first and refuses this
          // row, or waits for it and then releases it.
          const row = await tx.property.create({
            data: {
              id: input.id,
              organizationId: input.organizationId,
              name: input.name,
              propertyType: input.propertyType,
              addressMasked: input.addressMasked,
              description: input.description,
              status: input.status,
              createdBy: input.createdBy,
              responsibleUserId: input.responsibleUserId,
              groupId: input.groupId,
            },
          });
          await tx.auditLog.create({ data: auditLogData(audit) });
          return { outcome: "CREATED", property: toProperty(row) } as const;
        });
      } catch (error) {
        if (isMissingAssignee(error)) return { outcome: "STALE" };
        throw error;
      }
    },
    async findById(organizationId, id) {
      const row = await prisma.property.findFirst({ where: { id, organizationId } });
      return row ? toProperty(row) : null;
    },
    async listReachable(reach) {
      return (
        await prisma.property.findMany({
          where: { organizationId: reach.organizationId, status: { not: "DELETED" }, ...reachFilter(reach) },
          orderBy: { createdAt: "desc" },
        })
      ).map(toProperty);
    },
    async updateDetails(organizationId, id, change) {
      // One conditional UPDATE, as `updateIfCurrent` below: Prisma 5.22
      // compiles the extra filters beside the id into its WHERE. Only the named
      // fields (Prisma leaves an `undefined` one unwritten, and `@updatedAt`
      // follows), and only while the row stands: never its status or
      // assignments. A change naming no field is a read under the same
      // condition. `P2025` is the lost race: gone, another tenant's, or deleted.
      try {
        return toProperty(
          await prisma.property.update({
            where: { id, organizationId, status: { not: "DELETED" } },
            data: {
              name: change.name,
              propertyType: change.propertyType,
              addressMasked: change.addressMasked,
              description: change.description,
            },
          }),
        );
      } catch (error) {
        if (isRecordNotFound(error)) return null;
        throw error;
      }
    },
    async markDeletedWithPhotos(organizationId, id, requestedAt, audit) {
      // One READ COMMITTED transaction (ADR-0202 Decision 5), its photos before
      // the Property: the order the paid-submission gate locks an asset and
      // then its Property in (ADR-0096), so neither waits on the other in a
      // cycle. No organization row lock: the audit row's foreign key takes
      // only `FOR KEY SHARE`, which a storage admission's `FOR NO KEY UPDATE`
      // (ADR-0200) does not block. A photo row a completion holds is waited
      // for, then written only if still not asked to be deleted, as
      // `requestDeletion`'s predicate; a completion waiting on this one finds
      // it asked and loses its race. Only the two deletion-owned columns.
      try {
        await prisma.$transaction(
          async (tx) => {
            await tx.mediaAsset.updateMany({
              where: {
                organizationId,
                propertyId: id,
                deletionRequestedAt: null,
                status: { notIn: ["DELETED", "DELETION_PENDING"] },
              },
              data: { status: "DELETION_PENDING", deletionRequestedAt: requestedAt },
            });
            // Its status alone, and once: a deletion that saved first leaves
            // nothing to write, and the photos' writes are taken back.
            const { count } = await tx.property.updateMany({
              where: { id, organizationId, status: { not: "DELETED" } },
              data: { status: "DELETED" },
            });
            if (count === 0) throw new PropertyNotDeleted();
            await tx.auditLog.create({ data: auditLogData(audit) });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
        );
        return true;
      } catch (error) {
        if (error instanceof PropertyNotDeleted) return false;
        throw error;
      }
    },
    async assign(organizationId, propertyId, expected, next, audit) {
      try {
        return await prisma.$transaction(async (tx) => {
          // Applies only while the Property still has the assignments it was
          // checked against. Changing either one share-locks the new member's
          // membership or the new group through its foreign key, as `create`.
          const { count } = await tx.property.updateMany({
            where: {
              id: propertyId,
              organizationId,
              status: { not: "DELETED" },
              responsibleUserId: expected.responsibleUserId,
              groupId: expected.groupId,
            },
            data: { responsibleUserId: next.responsibleUserId, groupId: next.groupId },
          });
          if (count === 0) return { outcome: "STALE" } as const;
          await tx.auditLog.create({ data: auditLogData(audit) });
          const row = await tx.property.findUniqueOrThrow({ where: { id: propertyId } });
          return { outcome: "ASSIGNED", property: toProperty(row) } as const;
        });
      } catch (error) {
        if (isMissingAssignee(error)) return { outcome: "STALE" };
        throw error;
      }
    },
  };

  const assets: MediaAssetRepository = {
    async create(input) {
      return toAsset(
        await prisma.mediaAsset.create({
          data: {
            id: input.id,
            organizationId: input.organizationId,
            propertyId: input.propertyId,
            storageKey: input.storageKey,
            originalFilename: input.originalFilename,
            mimeType: input.mimeType,
            sizeBytes: input.sizeBytes,
            declaredSizeBytes: input.declaredSizeBytes,
            originalSizeBytes: input.originalSizeBytes,
            thumbnailSizeBytes: input.thumbnailSizeBytes,
            width: input.width,
            height: input.height,
            sha256: input.sha256,
            perceptualHash: input.perceptualHash,
            status: input.status,
            failureReason: input.failureReason,
            thumbnailKey: input.thumbnailKey,
            createdBy: input.createdBy,
            deletionRequestedAt: input.deletionRequestedAt,
            retentionExpiresAt: input.retentionExpiresAt,
          },
        }),
      );
    },
    createWithinCap(input, capBytes) {
      return withinCap(prisma, input.organizationId, input.declaredSizeBytes ?? 0, capBytes, (scoped) =>
        scoped.create(input),
      );
    },
    updateIfCurrentWithinCap(asset, expectedStatus, expectedUpdatedAt, admittedBytes, capBytes) {
      // A lost race is `null`: the row checked under the lock, then `updateIfCurrent`'s own conditional write.
      return withinCap<MediaAsset | null>(
        prisma,
        asset.organizationId,
        admittedBytes,
        capBytes,
        (scoped) => scoped.updateIfCurrent(asset, expectedStatus, expectedUpdatedAt),
        { stillCurrent: stillAt(asset, expectedStatus, expectedUpdatedAt), lost: null },
      );
    },
    readyWithinCap(ready, expectedUpdatedAt, capBytes) {
      return withinCap<MediaAsset | null>(
        prisma,
        ready.organizationId,
        countedPhotoBytes(ready, "ACTIVE"),
        capBytes,
        (scoped) => scoped.updateIfCurrent(ready, "PROCESSING", expectedUpdatedAt),
        { stillCurrent: stillAt(ready, "PROCESSING", expectedUpdatedAt), lost: null },
        ready.id,
      );
    },
    async findById(organizationId, id) {
      const row = await prisma.mediaAsset.findFirst({ where: { id, organizationId } });
      return row ? toAsset(row) : null;
    },
    async findByStorageKey(organizationId, storageKey) {
      const row = await prisma.mediaAsset.findFirst({ where: { storageKey, organizationId } });
      return row ? toAsset(row) : null;
    },
    async listByProperty(organizationId, propertyId) {
      return (
        await prisma.mediaAsset.findMany({
          where: { organizationId, propertyId },
          orderBy: { createdAt: "asc" },
        })
      ).map(toAsset);
    },
    async updateIfCurrent(asset, expectedStatus, expectedUpdatedAt) {
      // One conditional UPDATE decides the winner and returns the row.
      //
      // Prisma 5.22 accepts non-unique filters beside the unique one in
      // `where`, and compiles this to a single
      // `UPDATE ... WHERE id AND organizationId AND status [AND updatedAt]
      // AND deletionRequestedAt IS NULL` — verified against PostgreSQL rather
      // than assumed. `updatedAt` is there when `expectedUpdatedAt` is passed
      // (ADR-0231): the stamp of the row as the caller last read or won it, so
      // an old attempt loses to a newer one at the same status. A
      // read-then-write, or `updateMany` followed by a re-read outside the
      // statement, would reopen the TOCTOU window this method exists to close:
      // the losing writer could still observe a row it had already failed to
      // claim.
      //
      // `deletionRequestedAt` is absent from `data` deliberately. The predicate
      // rejects a stale writer, and the omission means that even a future edit
      // that weakened the predicate could not clear deletion intent by
      // accident. `declaredSizeBytes` is absent too: it is written once, when
      // the row is made (ADR-0195).
      //
      // `P2025` is Prisma's "no record matched" — the ordinary lost-race
      // outcome here, not an error. Anything else is a real failure and
      // propagates.
      try {
        return toAsset(
          await prisma.mediaAsset.update({
            where: {
              id: asset.id,
              organizationId: asset.organizationId,
              status: expectedStatus,
              ...(expectedUpdatedAt === undefined ? {} : { updatedAt: expectedUpdatedAt }),
              deletionRequestedAt: null,
            },
            data: {
              storageKey: asset.storageKey,
              mimeType: asset.mimeType,
              sizeBytes: asset.sizeBytes,
              originalSizeBytes: asset.originalSizeBytes,
              thumbnailSizeBytes: asset.thumbnailSizeBytes,
              width: asset.width,
              height: asset.height,
              sha256: asset.sha256,
              perceptualHash: asset.perceptualHash,
              status: asset.status,
              failureReason: asset.failureReason,
              thumbnailKey: asset.thumbnailKey,
              retentionExpiresAt: asset.retentionExpiresAt,
            },
          }),
        );
      } catch (error) {
        if (isRecordNotFound(error)) return null;
        throw error;
      }
    },
    async requestDeletion(organizationId, assetId, requestedAt) {
      // Same single-statement compare-and-swap, with the predicate that makes
      // deletion intent establishable exactly once: `deletionRequestedAt` must
      // still be null, and a `DELETED` row cannot be revived into
      // `DELETION_PENDING`.
      //
      // Only the two deletion-owned columns are written. A deletion request
      // must not disturb the storage key, hashes or dimensions that an
      // in-flight lifecycle writer may still be reading.
      try {
        return toAsset(
          await prisma.mediaAsset.update({
            where: {
              id: assetId,
              organizationId,
              deletionRequestedAt: null,
              status: { not: "DELETED" },
            },
            data: { status: "DELETION_PENDING", deletionRequestedAt: requestedAt },
          }),
        );
      } catch (error) {
        if (isRecordNotFound(error)) return null;
        throw error;
      }
    },
    abandonStale(organizationId, ageSeconds) {
      // One READ COMMITTED transaction (C-3): the statement, then one audit entry per row it ended. The statement
      // (C-4) is tagged, each state and text bound from `ABANDONED_UPLOAD_REASONS`; the age is compared with the
      // database's clock as UTC, the column's own zone, never with a `Date` sent from this host, so the session's time
      // zone changes nothing. A deleted Property's rows are left, as the usage read leaves them (ADR-0198), by an
      // anti-join: with an inner join PostgreSQL moved the prepared statement to a generic plan that probes every
      // Property (ADR-0232, measured). The rows are locked in id order; one a running request holds is waited for and
      // checked again once it commits, so a row that request moved on, or another abandonment ended, is not one. Its
      // stamp is the same clock's.
      const states = Object.entries(ABANDONED_UPLOAD_REASONS) as [AbandonedUploadState, string][];
      const covered = Prisma.join(states.map(([state]) => Prisma.sql`${state}::"MediaAssetStatus"`));
      const reasons = Prisma.join(
        states.map(([state, reason]) => Prisma.sql`WHEN ${state}::"MediaAssetStatus" THEN ${reason}`),
        " ",
      );
      return prisma.$transaction(
        async (tx) => {
          const ended = await tx.$queryRaw<AbandonedUpload[]>`
            UPDATE "media_assets" m
               SET "status" = ${"FAILED"}::"MediaAssetStatus",
                   "failureReason" = CASE s."status" ${reasons} END,
                   "updatedAt" = (now() AT TIME ZONE 'UTC')
              FROM (
                SELECT a."id", a."status"
                  FROM "media_assets" a
                 WHERE a."organizationId" = ${organizationId}
                   AND a."status" IN (${covered})
                   AND a."deletionRequestedAt" IS NULL
                   AND a."updatedAt" < (now() AT TIME ZONE 'UTC') - make_interval(secs => ${ageSeconds}::integer)
                   AND NOT EXISTS (SELECT 1 FROM "properties" p
                                    WHERE p."id" = a."propertyId" AND p."status" = ${"DELETED"}::"PropertyStatus")
                 ORDER BY a."id"
                   FOR UPDATE OF a
              ) s
             WHERE m."id" = s."id" AND m."organizationId" = ${organizationId} AND m."status" = s."status"
            RETURNING m."id" AS "assetId", s."status"::text AS "abandonedFrom"
          `;
          const rows = [...ended].sort((a, b) => (a.assetId < b.assetId ? -1 : 1));
          if (rows.length > 0) {
            const data = rows.map((row) => auditLogData(abandonedUploadAudit(organizationId, row)));
            await tx.auditLog.createMany({ data });
          }
          return rows;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    },
    async countActiveByProperty(organizationId, propertyId) {
      return prisma.mediaAsset.count({
        where: { organizationId, propertyId, status: { in: [...ACTIVE_STATUSES] } },
      });
    },
    async findBySha256(organizationId, sha256) {
      return (await prisma.mediaAsset.findMany({ where: { organizationId, sha256 } })).map(toAsset);
    },
    async listWithPerceptualHash(organizationId) {
      return (
        await prisma.mediaAsset.findMany({
          where: { organizationId, perceptualHash: { not: null } },
        })
      ).map(toAsset);
    },
  };

  return { properties, assets };
}
