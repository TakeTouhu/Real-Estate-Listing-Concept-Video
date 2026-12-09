import type { AuditLog } from "../identity/types";
import type { Reach } from "./reach";
import type { MediaAsset, MediaAssetStatus, Property } from "./types";

// --- Repositories -----------------------------------------------------------

/** The audit entry a Property change commits together with the change itself. */
export type PropertyChangeAudit = Omit<AuditLog, "id" | "createdAt">;

/** The Property fields a change writes; a field left out keeps its stored value. */
export type PropertyDetailsChange = Partial<Pick<Property, "name" | "propertyType" | "addressMasked" | "description">>;

/** A Property's two assignments (ADR-0052 Decision 10, ADR-0062); null is unset. */
export interface PropertyAssignment {
  readonly responsibleUserId: string | null;
  readonly groupId: string | null;
}

/**
 * How a creation ended. `STALE`: its responsible user is no longer a member of
 * the organization, or its group is gone; nothing was written.
 */
export type PropertyCreation =
  | { readonly outcome: "CREATED"; readonly property: Property }
  | { readonly outcome: "STALE" };

/**
 * How a reassignment ended. `STALE`: the Property is gone or deleted, no longer
 * has the assignments the change was checked against, or the new responsible
 * user or group is gone; nothing was written.
 */
export type PropertyReassignment =
  | { readonly outcome: "ASSIGNED"; readonly property: Property }
  | { readonly outcome: "STALE" };

export interface PropertyRepository {
  /**
   * Record a Property, with its initial assignments, and its audit entry
   * atomically. The foreign keys refuse a responsible user who is not a member
   * of the organization and a group of another organization.
   */
  create(input: Omit<Property, "createdAt" | "updatedAt">, audit: PropertyChangeAudit): Promise<PropertyCreation>;
  /** Find by id WITHIN an organization scope — never across tenants. */
  findById(organizationId: string, id: string): Promise<Property | null>;
  /**
   * The organization's Properties that `reach` reaches, deleted ones excluded.
   * Filtered in the query, never after loading (Phase 6I).
   */
  listReachable(reach: Reach): Promise<Property[]>;
  /**
   * Write the fields `change` names, only while the Property is in the
   * organization and not deleted (ADR-0101). Never its status, which only
   * {@link markDeletedWithPhotos} changes, nor its assignments, which only
   * {@link assign} changes.
   *
   * Replaces an unconditional whole-row `update`. That method addressed the row
   * by id alone and wrote every field from the caller's snapshot, status
   * included, so a rename that read the Property before its deletion saved
   * wrote `ACTIVE` back after it, and a deletion that read it before a rename
   * saved wrote the old name back.
   *
   * `null`: no such Property in the organization, or it is deleted; nothing was
   * written.
   */
  updateDetails(organizationId: string, id: string, change: PropertyDetailsChange): Promise<Property | null>;
  /**
   * Delete a Property in one transaction (ADR-0202 Decision 5): mark it
   * deleted, writing its status alone, only while it is in the organization
   * and not deleted already (ADR-0101); ask for the deletion of each of its
   * photos not yet asked, as {@link MediaAssetRepository.requestDeletion}
   * does, at `requestedAt`; and record `audit`. A photo another writer already
   * moved that way is left as it is. `false`: no such Property in the
   * organization, or another deletion saved first; nothing was written. A
   * failure in any write writes nothing.
   */
  markDeletedWithPhotos(
    organizationId: string,
    id: string,
    requestedAt: Date,
    audit: PropertyChangeAudit,
  ): Promise<boolean>;
  /**
   * Change a Property's assignments from `expected` to `next` and record
   * `audit`, atomically, only while the Property is not deleted and still has
   * `expected`.
   */
  assign(
    organizationId: string,
    propertyId: string,
    expected: PropertyAssignment,
    next: PropertyAssignment,
    audit: PropertyChangeAudit,
  ): Promise<PropertyReassignment>;
}

/** A write refused because the organization's photos would pass its storage cap (ADR-0200). Nothing was written. */
export const STORAGE_FULL = "STORAGE_FULL";

/** The states a photo left unfinished is ended from (ADR-0232, the owner's Q2); `ABANDONED_UPLOAD_REASONS` keys. */
export type AbandonedUploadState = Extract<MediaAssetStatus, "PENDING_UPLOAD" | "UPLOADED" | "SCANNING">;

/** A photo an upload request found left unfinished and ended `FAILED` (ADR-0232): its id and the state it left. */
export interface AbandonedUpload {
  readonly assetId: string;
  readonly abandonedFrom: AbandonedUploadState;
}

export interface MediaAssetRepository {
  create(input: Omit<MediaAsset, "createdAt" | "updatedAt">): Promise<MediaAsset>;
  /**
   * {@link create}, admitted against the storage cap (ADR-0200): in one READ COMMITTED transaction, the
   * organization's row is locked `FOR NO KEY UPDATE`, its usage is summed (ADR-0198), and the row is written only
   * while usage plus its declared size stays at or below `capBytes` (`admitsUpload`, Q3). So two links asked at once
   * near the cap are decided one after the other, the second counting the first.
   */
  createWithinCap(
    input: Omit<MediaAsset, "createdAt" | "updatedAt">,
    capBytes: number,
  ): Promise<MediaAsset | typeof STORAGE_FULL>;
  /**
   * {@link updateIfCurrent}, admitted as {@link createWithinCap} is: under the same lock, only while usage plus
   * `admittedBytes` stays at or below `capBytes`. For a write that makes a row counted that counted 0. A row no longer
   * at `expectedStatus`, or whose `updatedAt` is no longer `expectedUpdatedAt` (ADR-0231), once the lock is held is
   * `null`, the lost race, before any sum (ADR-0200).
   */
  updateIfCurrentWithinCap(
    asset: MediaAsset,
    expectedStatus: MediaAssetStatus,
    expectedUpdatedAt: Date,
    admittedBytes: number,
    capBytes: number,
  ): Promise<MediaAsset | null | typeof STORAGE_FULL>;
  /**
   * The `PROCESSING` to `READY` write of `ready`, admitted at the photo's final size (ADR-0201, the CTO's decision 3):
   * under the lock of {@link createWithinCap}, only while usage without this photo's row plus what `ready` counts as
   * `READY` (original + normalized + thumbnail, `countedPhotoBytes`) stays at or below `capBytes`. The row is left out
   * of the sum by its id, so its own declared size is not counted beside its final size. A row no longer
   * `PROCESSING`, or whose deletion is requested, or whose `updatedAt` is no longer `expectedUpdatedAt` (ADR-0231),
   * once the lock is held is `null`, before any sum.
   */
  readyWithinCap(
    ready: MediaAsset,
    expectedUpdatedAt: Date,
    capBytes: number,
  ): Promise<MediaAsset | null | typeof STORAGE_FULL>;
  findById(organizationId: string, id: string): Promise<MediaAsset | null>;
  /** The row whose `storageKey` is `storageKey` (unique), WITHIN an organization scope (ADR-0197). */
  findByStorageKey(organizationId: string, storageKey: string): Promise<MediaAsset | null>;
  listByProperty(organizationId: string, propertyId: string): Promise<MediaAsset[]>;

  /**
   * Ordinary lifecycle mutation, conditional on the row still being where the
   * caller thinks it is.
   *
   * Replaces an unconditional whole-entity `update`. That method addressed rows
   * by id alone and wrote **every** column from the caller's snapshot,
   * `deletionRequestedAt` included — so any writer holding a pre-deletion copy
   * silently erased a deletion request, and the longest of them
   * (`completeUpload`, which reads once and then scans and reprocesses an image
   * before its final write) could restore a deleted asset to `READY` with a
   * fresh storage key.
   *
   * Two predicates prevent that, and both are enforced by the database rather
   * than by any caller remembering to check:
   *
   * - **`deletionRequestedAt` must still be null.** Deletion intent is
   *   monotonic; once established, ordinary lifecycle work can never clear it.
   * - **The durable status must equal `expectedStatus`.** A caller names the
   *   state it believes it is replacing, so a stale snapshot cannot overwrite a
   *   row another writer already moved.
   *
   * A third, where `expectedUpdatedAt` is passed (ADR-0231): the durable
   * `updatedAt` must still equal it. A status alone cannot tell two attempts
   * apart, since a photo can leave a state and come back to it, and an old
   * attempt's write must then lose. The stamp is the row's as the caller last
   * read or won it, passed on its own because the caller has already replaced
   * the entity's `updatedAt`. Every write of the upload path passes it;
   * analysis review's `READY` to `REJECTED`, which no second attempt reaches,
   * does not.
   *
   * `deletionRequestedAt` is **not** in the written columns at all, so a stale
   * `null` on the passed entity is not merely rejected — it is unwritable.
   * Nor is `declaredSizeBytes`: it is written once, by {@link create}
   * (ADR-0195).
   *
   * This is **not** the deletion API. It cannot legitimately be used to reach
   * `DELETION_PENDING` or `DELETED`; {@link requestDeletion} owns that, or,
   * for a whole Property, {@link PropertyRepository.markDeletedWithPhotos}.
   *
   * `null` means: the durable row no longer satisfies the predicate this
   * mutation expected — deletion won, another writer moved the status, the
   * organization does not own it, or it does not exist. The caller's next
   * action is the same in every case: stop.
   */
  updateIfCurrent(
    asset: MediaAsset,
    expectedStatus: MediaAssetStatus,
    expectedUpdatedAt?: Date,
  ): Promise<MediaAsset | null>;

  /**
   * Establish deletion intent, exactly once.
   *
   * The only method of this repository that may set `deletionRequestedAt`;
   * {@link PropertyRepository.markDeletedWithPhotos} sets it too, for every
   * photo of a Property being deleted, with the same predicate and the same
   * two columns (ADR-0202 Decision 5). Conditional on the
   * intent not already existing and on the row not being `DELETED`, so two
   * concurrent requests produce one winner and one `null` — decided by the
   * database, not by anything a caller observed beforehand.
   *
   * Writes only the two deletion-owned fields. Nothing else on the row is
   * touched, so a deletion request cannot disturb the storage key, hashes, or
   * dimensions that an in-flight lifecycle writer may still be depending on.
   */
  requestDeletion(
    organizationId: string,
    assetId: string,
    requestedAt: Date,
  ): Promise<MediaAsset | null>;

  /**
   * Ends the organization's photos left unfinished (ADR-0232, C-3, C-4): each row at a state of
   * `ABANDONED_UPLOAD_REASONS`, its deletion not requested and its Property not deleted, whose `updatedAt` is more than
   * `ageSeconds` before the database's clock, becomes `FAILED` with that state's reason, its original kept, and its
   * `abandonedUploadAudit` entry is written in the same transaction. Rows are locked in id order. Answers the rows
   * it ended, in id order; a row another writer moved on first is not one.
   */
  abandonStale(organizationId: string, ageSeconds: number): Promise<readonly AbandonedUpload[]>;

  countActiveByProperty(organizationId: string, propertyId: string): Promise<number>;
  findBySha256(organizationId: string, sha256: string): Promise<MediaAsset[]>;
  /** Assets in the organization that already carry a perceptual hash. */
  listWithPerceptualHash(organizationId: string): Promise<MediaAsset[]>;
}

// --- Object storage ---------------------------------------------------------

export interface SignedUrl {
  readonly url: string;
  readonly expiresAt: Date;
}

/**
 * Which bytes of an object to read (ADR-0115): from `start` to `end`, both
 * included, or to its last byte when `end` is `null`; or its last `length`
 * bytes. Offsets are whole, non-negative numbers, and `end` is never before
 * `start`.
 */
export type ObjectByteRange =
  | { readonly kind: "FROM"; readonly start: number; readonly end: number | null }
  | { readonly kind: "LAST"; readonly length: number };

/** What a read of an object found. */
export type ObjectRead =
  /** Nothing is stored at the key. */
  | { readonly kind: "ABSENT" }
  /** The object is there, but holds none of the bytes asked for. */
  | { readonly kind: "UNSATISFIABLE"; readonly size: number }
  | {
      readonly kind: "READ";
      /** The whole object's size in bytes. */
      readonly size: number;
      /** The first byte read, and how many: the whole object when no range was asked for. */
      readonly start: number;
      readonly length: number;
      /**
       * Those bytes, as a stream. The caller reads it to its end or cancels it:
       * a store may hold the object open until then.
       */
      readonly body: ReadableStream<Uint8Array>;
    };

/** How a signed download link serves its object. */
export interface SignedDownloadOptions {
  /**
   * Serve it as an attachment, saved under this name (ADR-0118), rather than
   * shown in the browser. It must pass `isAttachmentFilename`.
   */
  readonly attachmentFilename: string;
}

/** What a create-only write did: stored the bytes, or found an object at the key and changed nothing. */
export interface CreateOnlyWrite {
  readonly kind: "CREATED" | "ALREADY_EXISTS";
}

/**
 * Object-storage abstraction. Keys are opaque, organization-prefixed paths.
 * Signed URLs are short-lived and single-purpose (upload XOR download).
 */
export interface ObjectStorage {
  createSignedUploadUrl(key: string, ttlSeconds: number): Promise<SignedUrl>;
  createSignedDownloadUrl(key: string, ttlSeconds: number, options?: SignedDownloadOptions): Promise<SignedUrl>;
  putObject(key: string, data: Uint8Array): Promise<void>;
  /**
   * A create-only write: the bytes are stored only where no object is stored
   * at the key. An object already there is kept unchanged and answered
   * `ALREADY_EXISTS`, never replaced, so of writers racing for one key exactly
   * one creates it.
   */
  putObjectIfAbsent(key: string, data: Uint8Array): Promise<CreateOnlyWrite>;
  getObject(key: string): Promise<Uint8Array | null>;
  /**
   * The object's bytes, or a range of them, as a stream (ADR-0115): how a
   * video is served, so neither a large object nor a player's seek is read
   * whole into memory. `null` reads the whole object.
   */
  readObject(key: string, range: ObjectByteRange | null): Promise<ObjectRead>;
  deleteObject(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

/**
 * The bytes a range names in an object of `size` bytes, or `null` when it is not
 * satisfiable (RFC 9110, section 14.1.2): a first byte at or past the end, or a
 * suffix of no bytes. A last byte past the end, and a suffix longer than the
 * object, are cut to it, so a suffix of an empty object is all of it: no bytes.
 * No range is the whole object.
 */
export function resolveObjectByteRange(
  range: ObjectByteRange | null,
  size: number,
): { readonly start: number; readonly length: number } | null {
  if (range === null) return { start: 0, length: size };
  if (range.kind === "LAST") {
    if (range.length <= 0) return null;
    const length = Math.min(range.length, size);
    return { start: size - length, length };
  }
  if (range.start >= size || (range.end !== null && range.end < range.start)) return null;
  const end = range.end === null ? size - 1 : Math.min(range.end, size - 1);
  return { start: range.start, length: end - range.start + 1 };
}

// --- Media pipeline ---------------------------------------------------------

export type ScanVerdict = "CLEAN" | "INFECTED" | "SCAN_FAILED";

/** Malware-scanning hook. A verdict of INFECTED quarantines the asset. */
export interface MalwareScanner {
  scan(data: Uint8Array): Promise<{ verdict: ScanVerdict; detail?: string }>;
}

export interface ProcessedImage {
  /** Normalized master image (EXIF/GPS stripped, orientation applied). */
  readonly normalized: Uint8Array;
  readonly normalizedMimeType: string;
  readonly thumbnail: Uint8Array;
  readonly thumbnailMimeType: string;
  readonly width: number;
  readonly height: number;
  /** 64-bit perceptual hash, 16 hex chars. */
  readonly perceptualHash: string;
}

/**
 * Image-processing abstraction: EXIF/sensitive-metadata removal, orientation
 * correction, normalization, thumbnail generation, and perceptual hashing.
 */
export interface ImageProcessor {
  process(data: Uint8Array): Promise<ProcessedImage>;
}

// --- Convenience aggregate --------------------------------------------------

export interface MediaPipeline {
  readonly storage: ObjectStorage;
  readonly scanner: MalwareScanner;
  readonly images: ImageProcessor;
}

export function isTerminalAssetStatus(status: MediaAssetStatus): boolean {
  return (
    status === "READY" ||
    status === "QUARANTINED" ||
    status === "REJECTED" ||
    status === "FAILED" ||
    status === "DELETED"
  );
}
