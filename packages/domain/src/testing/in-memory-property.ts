import type { AuditLogRepository, Clock } from "../identity/ports";
import {
  ABANDONED_UPLOAD_REASONS,
  abandonedUploadAudit,
  isAbandonedUploadState,
  type AssetServiceLog,
} from "../property/asset-service";
import type {
  AbandonedUpload,
  MediaAssetRepository,
  PropertyAssignment,
  PropertyChangeAudit,
  PropertyCreation,
  PropertyDetailsChange,
  PropertyReassignment,
  PropertyRepository,
} from "../property/ports";
import { STORAGE_FULL } from "../property/ports";
import { reaches, type Reach } from "../property/reach";
import type { MediaAsset, MediaAssetStatus, Property } from "../property/types";
import { admitsUpload, countedPhotoBytes } from "../storage-quota/quota";
import type { StorageUsageReader } from "../storage-quota/ports";
import type { TestRepositories } from "./in-memory";

const ACTIVE_STATUSES: readonly MediaAsset["status"][] = [
  "PENDING_UPLOAD",
  "UPLOADED",
  "SCANNING",
  "PROCESSING",
  "READY",
];

/**
 * Properties, with the identity doubles standing in for the database: each
 * change writes its audit entry to their audit log, an assignment must name a
 * member and a group they hold, and a member's removal or a group's deletion
 * there releases what refers to it here. Each change checks and writes with no
 * `await` in between, as a transaction would.
 */
export class InMemoryPropertyRepository implements PropertyRepository {
  private readonly byId = new Map<string, Property>();
  /**
   * `photos`: the photo repository a deletion marks with the Property, as the
   * database's one transaction does (ADR-0202 Decision 5). A test that deletes
   * a Property passes it; deleting without it throws.
   */
  constructor(
    private readonly clock: Clock,
    private readonly repos: Pick<TestRepositories, "auditLogs" | "propertyLinks">,
    private readonly photos?: InMemoryMediaAssetRepository,
  ) {
    repos.propertyLinks.register({
      unassign: (organizationId, userId) =>
        this.release(organizationId, (p) => p.responsibleUserId === userId, { responsibleUserId: null }),
      ungroup: (organizationId, groupId) => this.release(organizationId, (p) => p.groupId === groupId, { groupId: null }),
    });
  }

  async create(input: Omit<Property, "createdAt" | "updatedAt">, audit: PropertyChangeAudit): Promise<PropertyCreation> {
    if (!this.assignable(input.organizationId, input)) return { outcome: "STALE" };
    const now = this.clock.now();
    const property: Property = { ...input, createdAt: now, updatedAt: now };
    this.byId.set(property.id, property);
    await this.repos.auditLogs.append(audit);
    return { outcome: "CREATED", property };
  }

  /** Organization-scoped: a row from another tenant is invisible (null). */
  findById(organizationId: string, id: string): Promise<Property | null> {
    const row = this.byId.get(id);
    return Promise.resolve(row && row.organizationId === organizationId ? row : null);
  }

  listReachable(reach: Reach): Promise<Property[]> {
    return Promise.resolve(
      [...this.byId.values()].filter((p) => p.status !== "DELETED" && reaches(reach, p)),
    );
  }

  updateDetails(organizationId: string, id: string, change: PropertyDetailsChange): Promise<Property | null> {
    const stored = this.byId.get(id);
    if (stored?.organizationId !== organizationId || stored.status === "DELETED") return Promise.resolve(null);
    // The named fields alone, as the database's conditional write.
    const updated: Property = { ...stored, ...definedOnly(change), updatedAt: this.clock.now() };
    this.byId.set(id, updated);
    return Promise.resolve(updated);
  }

  /**
   * The Property, its photos and the audit entry: an audit entry that cannot
   * be appended takes the other two back out, as the transaction's rollback.
   * Unlike the database, both are visible while it is appended.
   */
  async markDeletedWithPhotos(
    organizationId: string,
    id: string,
    requestedAt: Date,
    audit: PropertyChangeAudit,
  ): Promise<boolean> {
    if (!this.photos) throw new Error("InMemoryPropertyRepository: no photo repository to delete a Property's photos");
    const stored = this.byId.get(id);
    if (stored?.organizationId !== organizationId || stored.status === "DELETED") return false;
    const photosBefore = this.photos.requestDeletionOfProperty(organizationId, id, requestedAt);
    this.byId.set(id, { ...stored, status: "DELETED", updatedAt: this.clock.now() });
    try {
      await this.repos.auditLogs.append(audit);
    } catch (error) {
      this.byId.set(id, stored);
      this.photos.putBack(photosBefore);
      throw error;
    }
    return true;
  }

  async assign(
    organizationId: string,
    propertyId: string,
    expected: PropertyAssignment,
    next: PropertyAssignment,
    audit: PropertyChangeAudit,
  ): Promise<PropertyReassignment> {
    const stored = this.byId.get(propertyId);
    if (
      stored?.organizationId !== organizationId ||
      stored.status === "DELETED" ||
      stored.responsibleUserId !== expected.responsibleUserId ||
      stored.groupId !== expected.groupId ||
      !this.assignable(organizationId, next)
    ) {
      return { outcome: "STALE" };
    }
    const property: Property = { ...stored, ...next, updatedAt: this.clock.now() };
    this.byId.set(propertyId, property);
    await this.repos.auditLogs.append(audit);
    return { outcome: "ASSIGNED", property };
  }

  /** Mirrors the foreign keys: a member of the organization, and a group of it. */
  private assignable(organizationId: string, assignment: PropertyAssignment): boolean {
    const links = this.repos.propertyLinks;
    return (
      (assignment.responsibleUserId === null || links.isMember(organizationId, assignment.responsibleUserId)) &&
      (assignment.groupId === null || links.isGroup(organizationId, assignment.groupId))
    );
  }

  private release(organizationId: string, matches: (p: Property) => boolean, released: Partial<PropertyAssignment>): number {
    let count = 0;
    for (const [id, property] of this.byId) {
      if (property.organizationId !== organizationId || !matches(property)) continue;
      this.byId.set(id, { ...property, ...released, updatedAt: this.clock.now() });
      count += 1;
    }
    return count;
  }
}

/** The fields a change names, as Prisma leaves an `undefined` one unwritten. */
function definedOnly(change: PropertyDetailsChange): PropertyDetailsChange {
  return Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined));
}

/**
 * Mirrors migration 36's three CHECKs (ADR-0195): a stored size is NULL or
 * above 0. PostgreSQL refuses such a write, so the fake rejects it unstored.
 */
function sizeCheckViolation(
  asset: Pick<MediaAsset, "declaredSizeBytes" | "originalSizeBytes" | "thumbnailSizeBytes">,
): Error | null {
  const sizes = [asset.declaredSizeBytes, asset.originalSizeBytes, asset.thumbnailSizeBytes];
  return sizes.some((size) => size !== null && !(size > 0))
    ? new Error("media_assets size check violated: a stored size must be above 0")
    : null;
}

export class InMemoryMediaAssetRepository implements MediaAssetRepository {
  private readonly byId = new Map<string, MediaAsset>();
  constructor(private readonly clock: Clock) {}

  /** Test-only: capture state so a transaction double can roll back. */
  snapshot(): Map<string, MediaAsset> {
    return new Map(this.byId);
  }

  /** Test-only: discard writes made since {@link snapshot}. */
  restore(state: Map<string, MediaAsset>): void {
    this.byId.clear();
    for (const [id, row] of state) this.byId.set(id, row);
  }

  /** Test-only: every row of one organization, for the storage usage reader (ADR-0198). */
  rowsOf(organizationId: string): MediaAsset[] {
    return [...this.byId.values()].filter((a) => a.organizationId === organizationId);
  }

  /**
   * What the capped writes sum (ADR-0200): by default this repository's own photos, each Property taken as live;
   * a test that needs Properties or videos counted hands in an `InMemoryStorageUsageReader`.
   */
  private usage: StorageUsageReader = {
    usageOf: (organizationId, excludingAssetId) =>
      Promise.resolve(
        this.rowsOf(organizationId)
          .filter((a) => a.id !== excludingAssetId)
          .reduce((sum, a) => sum + countedPhotoBytes(a, "ACTIVE"), 0),
      ),
  };
  /** The organization lock's stand-in: capped writes run one at a time, each seeing the one before. */
  private admissions: Promise<unknown> = Promise.resolve();

  /** Where {@link abandonStale} writes its audit entries and reads its Properties; unset, it throws. */
  private abandonment?: {
    readonly auditLogs: AuditLogRepository;
    readonly properties: Pick<PropertyRepository, "findById">;
  };

  /** Test-only: link {@link abandonStale} to the identity doubles' audit log and to the Properties (ADR-0232). */
  abandonWith(link: NonNullable<InMemoryMediaAssetRepository["abandonment"]>): void {
    this.abandonment = link;
  }

  /**
   * Mirrors the statement of ADR-0232 against this repository's clock: the Properties are read first, then the rows
   * are checked and written with no `await` in between, in id order. An audit entry that cannot be written puts every
   * row back, as the database's one transaction would take its update back (C-3).
   */
  async abandonStale(organizationId: string, ageSeconds: number): Promise<readonly AbandonedUpload[]> {
    const link = this.abandonment;
    if (link === undefined) throw new Error("abandonStale needs abandonWith(...) first");
    const live = new Set<string>();
    for (const propertyId of new Set(this.rowsOf(organizationId).map((a) => a.propertyId))) {
      const property = await link.properties.findById(organizationId, propertyId);
      if (property !== null && property.status !== "DELETED") live.add(propertyId);
    }
    const before = this.snapshot();
    const cutoff = this.clock.now().getTime() - ageSeconds * 1000;
    const ended: AbandonedUpload[] = [];
    for (const asset of this.rowsOf(organizationId).sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const { status } = asset;
      if (!isAbandonedUploadState(status) || asset.deletionRequestedAt !== null) continue;
      if (!live.has(asset.propertyId)) continue;
      if (asset.updatedAt.getTime() >= cutoff) continue;
      const failureReason = ABANDONED_UPLOAD_REASONS[status];
      this.byId.set(asset.id, { ...asset, status: "FAILED", failureReason, updatedAt: this.clock.now() });
      ended.push({ assetId: asset.id, abandonedFrom: status });
    }
    try {
      for (const row of ended) await link.auditLogs.append(abandonedUploadAudit(organizationId, row));
    } catch (error) {
      this.restore(before);
      throw error;
    }
    return ended;
  }

  /** Test-only: sum usage with `reader` from now on. */
  measureUsageWith(reader: StorageUsageReader): void {
    this.usage = reader;
  }

  create(input: Omit<MediaAsset, "createdAt" | "updatedAt">): Promise<MediaAsset> {
    const violation = sizeCheckViolation(input);
    if (violation) return Promise.reject(violation);
    const now = this.clock.now();
    const asset: MediaAsset = { ...input, createdAt: now, updatedAt: now };
    this.byId.set(asset.id, asset);
    return Promise.resolve(asset);
  }

  findById(organizationId: string, id: string): Promise<MediaAsset | null> {
    const row = this.byId.get(id);
    return Promise.resolve(row && row.organizationId === organizationId ? row : null);
  }

  findByStorageKey(organizationId: string, storageKey: string): Promise<MediaAsset | null> {
    const row = [...this.byId.values()].find((a) => a.storageKey === storageKey);
    return Promise.resolve(row && row.organizationId === organizationId ? row : null);
  }

  listByProperty(organizationId: string, propertyId: string): Promise<MediaAsset[]> {
    return Promise.resolve(
      [...this.byId.values()].filter(
        (a) => a.organizationId === organizationId && a.propertyId === propertyId,
      ),
    );
  }

  /**
   * Mirrors the production predicate, and mirrors what it refuses to write.
   *
   * The durable row decides — not the caller's snapshot. `deletionRequestedAt`
   * is carried over from the stored row rather than the argument, which is the
   * in-memory equivalent of leaving that column out of the SQL `data`: a stale
   * caller cannot clear deletion intent even by passing `null`. The declared
   * size is carried over the same way: it is written once (ADR-0195). An `expectedUpdatedAt` is compared with the
   * stored row's stamp (ADR-0231), so a test that races two attempts advances the clock between their writes.
   */
  updateIfCurrent(
    asset: MediaAsset,
    expectedStatus: MediaAssetStatus,
    expectedUpdatedAt?: Date,
  ): Promise<MediaAsset | null> {
    const current = this.byId.get(asset.id);
    if (!current) return Promise.resolve(null);
    if (current.organizationId !== asset.organizationId) return Promise.resolve(null);
    if (current.status !== expectedStatus) return Promise.resolve(null);
    if (expectedUpdatedAt !== undefined && !sameStamp(current, expectedUpdatedAt)) return Promise.resolve(null);
    if (current.deletionRequestedAt !== null) return Promise.resolve(null);

    const updated: MediaAsset = {
      ...asset,
      deletionRequestedAt: current.deletionRequestedAt,
      declaredSizeBytes: current.declaredSizeBytes,
      updatedAt: this.clock.now(),
    };
    const violation = sizeCheckViolation(updated);
    if (violation) return Promise.reject(violation);
    this.byId.set(updated.id, updated);
    return Promise.resolve(updated);
  }

  createWithinCap(
    input: Omit<MediaAsset, "createdAt" | "updatedAt">,
    capBytes: number,
  ): Promise<MediaAsset | typeof STORAGE_FULL> {
    return this.withinCap(input.organizationId, input.declaredSizeBytes ?? 0, capBytes, () => this.create(input));
  }

  updateIfCurrentWithinCap(
    asset: MediaAsset,
    expectedStatus: MediaAssetStatus,
    expectedUpdatedAt: Date,
    admittedBytes: number,
    capBytes: number,
  ): Promise<MediaAsset | null | typeof STORAGE_FULL> {
    // A row another admission moved on is a lost race, answered before the sum, as the PostgreSQL repository does.
    return this.withinCap<MediaAsset | null>(
      asset.organizationId,
      admittedBytes,
      capBytes,
      () => this.updateIfCurrent(asset, expectedStatus, expectedUpdatedAt),
      { stillCurrent: () => this.stillAt(asset, expectedStatus, expectedUpdatedAt), lost: null },
    );
  }

  readyWithinCap(
    ready: MediaAsset,
    expectedUpdatedAt: Date,
    capBytes: number,
  ): Promise<MediaAsset | null | typeof STORAGE_FULL> {
    // Summed without the photo's own row, which is admitted at its final size instead (ADR-0201).
    return this.withinCap<MediaAsset | null>(
      ready.organizationId,
      countedPhotoBytes(ready, "ACTIVE"),
      capBytes,
      () => this.updateIfCurrent(ready, "PROCESSING", expectedUpdatedAt),
      { stillCurrent: () => this.stillAt(ready, "PROCESSING", expectedUpdatedAt), lost: null },
      ready.id,
    );
  }

  private stillAt(asset: MediaAsset, status: MediaAssetStatus, updatedAt: Date): boolean {
    const row = this.byId.get(asset.id);
    return (
      row?.organizationId === asset.organizationId &&
      row.status === status &&
      sameStamp(row, updatedAt) &&
      row.deletionRequestedAt === null
    );
  }

  private withinCap<T>(
    organizationId: string,
    admittedBytes: number,
    capBytes: number,
    write: () => Promise<T>,
    race?: { stillCurrent: () => boolean; lost: T },
    excludingAssetId?: string,
  ): Promise<T | typeof STORAGE_FULL> {
    const admitted = this.admissions.then(async () => {
      if (race && !race.stillCurrent()) return race.lost;
      const usage = await this.usage.usageOf(organizationId, excludingAssetId);
      return admitsUpload(usage, admittedBytes, capBytes) ? write() : STORAGE_FULL;
    });
    this.admissions = admitted.catch(() => undefined);
    return admitted;
  }

  requestDeletion(
    organizationId: string,
    assetId: string,
    requestedAt: Date,
  ): Promise<MediaAsset | null> {
    const current = this.byId.get(assetId);
    if (!current) return Promise.resolve(null);
    if (current.organizationId !== organizationId) return Promise.resolve(null);
    if (current.deletionRequestedAt !== null) return Promise.resolve(null);
    if (current.status === "DELETED") return Promise.resolve(null);

    const updated: MediaAsset = {
      ...current,
      status: "DELETION_PENDING",
      deletionRequestedAt: requestedAt,
      updatedAt: this.clock.now(),
    };
    this.byId.set(updated.id, updated);
    return Promise.resolve(updated);
  }

  /**
   * Test-only, for a Property's deletion: {@link requestDeletion} of each of
   * its photos not yet asked to be deleted, with no `await` in between.
   * Answers the rows it changed as they were, for {@link putBack}.
   */
  requestDeletionOfProperty(organizationId: string, propertyId: string, requestedAt: Date): MediaAsset[] {
    const before: MediaAsset[] = [];
    for (const asset of this.byId.values()) {
      if (asset.organizationId !== organizationId || asset.propertyId !== propertyId) continue;
      if (asset.deletionRequestedAt !== null || asset.status === "DELETED" || asset.status === "DELETION_PENDING") {
        continue;
      }
      before.push(asset);
      this.byId.set(asset.id, {
        ...asset,
        status: "DELETION_PENDING",
        deletionRequestedAt: requestedAt,
        updatedAt: this.clock.now(),
      });
    }
    return before;
  }

  /** Test-only: a rollback of just these rows, as the database takes back only its transaction's writes. */
  putBack(rows: readonly MediaAsset[]): void {
    for (const row of rows) this.byId.set(row.id, row);
  }

  countActiveByProperty(organizationId: string, propertyId: string): Promise<number> {
    return Promise.resolve(
      [...this.byId.values()].filter(
        (a) =>
          a.organizationId === organizationId &&
          a.propertyId === propertyId &&
          ACTIVE_STATUSES.includes(a.status),
      ).length,
    );
  }

  findBySha256(organizationId: string, sha256: string): Promise<MediaAsset[]> {
    return Promise.resolve(
      [...this.byId.values()].filter(
        (a) => a.organizationId === organizationId && a.sha256 === sha256,
      ),
    );
  }

  listWithPerceptualHash(organizationId: string): Promise<MediaAsset[]> {
    return Promise.resolve(
      [...this.byId.values()].filter(
        (a) => a.organizationId === organizationId && a.perceptualHash !== null,
      ),
    );
  }
}

/**
 * Properties for suites whose subject is not reach (ADR-0064). Every id asked
 * is a live Property of the organization asked, so photos and projects may name
 * a Property no test created. It is unassigned until a test assigns it: an
 * `OWNER` or `ADMIN` reaches it either way, a `MANAGER` through the group it is
 * given, a `CREATOR` or `VIEWER` once made its responsible user.
 */
export class StandInProperties implements Pick<PropertyRepository, "findById"> {
  private readonly assignments = new Map<string, PropertyAssignment>();

  assign(propertyId: string, assignment: Partial<PropertyAssignment>): void {
    this.assignments.set(propertyId, { responsibleUserId: null, groupId: null, ...assignment });
  }

  findById(organizationId: string, id: string): Promise<Property | null> {
    const at = new Date(0);
    return Promise.resolve({
      id,
      organizationId,
      name: id,
      propertyType: "OTHER",
      addressMasked: null,
      description: null,
      status: "ACTIVE",
      createdBy: "usr_stand_in",
      responsibleUserId: null,
      groupId: null,
      ...this.assignments.get(id),
      createdAt: at,
      updatedAt: at,
    });
  }
}

/**
 * An `AssetService` log for a test whose storage never fails a delete: an error line fails the call (ADR-0196). A
 * warning an alert counts (ADR-0222) is not this log's concern and is dropped.
 */
export const noLeftoverOriginal: AssetServiceLog = {
  warn() {
    // Dropped: a quarantine or an image not processed is what some of these tests do.
  },
  error(message) {
    throw new Error(`Unexpected log line: ${message}`);
  },
};

/** Whether the stored row's `updatedAt` is `stamp`, to the millisecond, as the database column keeps it. */
function sameStamp(row: MediaAsset, stamp: Date): boolean {
  return row.updatedAt.getTime() === stamp.getTime();
}
