import { AppError, sha256Hex } from "@app/shared";
import type { OrganizationSubscription, SubscriptionRepository } from "../entitlement/subscription";
import { recordAudit } from "../identity/audit";
import { authorizeOrganization, type AuthContext } from "../identity/authorization";
import type { Clock, IdentityServiceDeps, IdGenerator } from "../identity/ports";
import { planStorageCapBytes } from "../storage-quota/quota";
import { PropertyAuditAction } from "./audit";
import {
  buildAssetStorageKey,
  DUPLICATE_HAMMING_THRESHOLD,
  extensionFor,
  hammingDistanceHex,
  organizationIdFromStorageKey,
  sniffMimeType,
} from "./media";
import type {
  AbandonedUpload,
  AbandonedUploadState,
  ImageProcessor,
  MalwareScanner,
  MediaAssetRepository,
  ObjectStorage,
  PropertyChangeAudit,
  PropertyRepository,
  SignedUrl,
} from "./ports";
import { STORAGE_FULL } from "./ports";
import { findReachableProperty } from "./reach";
import { DEFAULT_UPLOAD_LIMITS, type MediaAsset, type UploadLimits } from "./types";

export interface AssetServiceDeps {
  readonly identity: IdentityServiceDeps;
  readonly properties: PropertyRepository;
  readonly assets: MediaAssetRepository;
  readonly storage: ObjectStorage;
  readonly scanner: MalwareScanner;
  readonly images: ImageProcessor;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Whether the organization has a plan: no plan, no upload (ADR-0194). */
  readonly subscriptions: Pick<SubscriptionRepository, "findByOrganization">;
  /** Where a leftover original is logged (ADR-0196). */
  readonly log: AssetServiceLog;
  readonly limits?: UploadLimits;
  /**
   * After how many seconds a photo left unfinished is ended by the next upload request (ADR-0232): the web app passes
   * `UPLOAD_ABANDONED_AFTER_SECONDS`, the owner's 15 minutes by default. Absent, nothing is abandoned.
   */
  readonly abandonAfterSeconds?: number;
}

/** A structured log line: a constant message, a constant code and an asset id, never a key or a URL. */
export interface AssetServiceLog {
  /** An upload's event an alert counts (ADR-0222): a `WARNING` line, whose failure changes nothing stored. */
  warn(message: string, fields: { readonly code: string; readonly assetId: string }): void;
  error(message: string, fields: { readonly code: string; readonly assetId: string }): void;
}

/** The code logged once when an upload's scan answers `INFECTED` and the photo is quarantined (ADR-0222). */
export const MALWARE_FOUND = "MALWARE_FOUND";

/** The code logged once when a photo's image could not be processed; the caught error is dropped (ADR-0222). */
export const IMAGE_NOT_PROCESSED = "IMAGE_NOT_PROCESSED";

/** The code logged when an upload-rejected or quarantined original could not be deleted (ADR-0196). */
export const ORIGINAL_NOT_DELETED = "ORIGINAL_NOT_DELETED";

/** The code logged when a derivative of a photo refused at `READY` for space could not be deleted (ADR-0201). */
export const DERIVATIVE_NOT_DELETED = "DERIVATIVE_NOT_DELETED";

/**
 * The reason a photo is `FAILED` with when its image could not be processed: its original is deleted (ADR-0211).
 * The text is stored on the row and read back by `mustSendAgain`: never reword it without a backfill.
 */
export const IMAGE_NOT_PROCESSED_REASON = "Image could not be processed";

/** The reason a photo is `FAILED` with when the scanner could not answer: its original is kept (ADR-0211). */
export const SCAN_NOT_COMPLETED_REASON = "Malware scan could not be completed";

/** The reason a photo left `PENDING_UPLOAD` past the age is `FAILED` with (ADR-0232, the owner's Q2). */
export const UPLOAD_NOT_FINISHED_REASON = "Upload did not finish";

/** The code logged once per photo an upload request found left unfinished and ended (ADR-0232). */
export const UPLOAD_ABANDONED = "UPLOAD_ABANDONED";

/**
 * The states a photo left unfinished is ended from, each with the reason it is `FAILED` with, its original kept
 * (ADR-0232, the owner's Q2). Not `PROCESSING`: its processed copies would outlive its deletion (C-7).
 */
export const ABANDONED_UPLOAD_REASONS: Readonly<Record<AbandonedUploadState, string>> = Object.freeze({
  PENDING_UPLOAD: UPLOAD_NOT_FINISHED_REASON,
  UPLOADED: SCAN_NOT_COMPLETED_REASON,
  SCANNING: SCAN_NOT_COMPLETED_REASON,
});

/** Whether a photo at `status` is ended once left unfinished past the age (ADR-0232). */
export function isAbandonedUploadState(status: MediaAsset["status"]): status is AbandonedUploadState {
  return Object.hasOwn(ABANDONED_UPLOAD_REASONS, status);
}

/**
 * The entry written with an abandoned photo's `FAILED`, in the same transaction (C-3): a system act, so no actor;
 * the member whose request found it did not fail it, and may not reach its Property.
 */
export function abandonedUploadAudit(organizationId: string, abandoned: AbandonedUpload): PropertyChangeAudit {
  return {
    organizationId,
    actorUserId: null,
    action: PropertyAuditAction.AssetFailed,
    resourceType: "media_asset",
    resourceId: abandoned.assetId,
    metadata: { reason: ABANDONED_UPLOAD_REASONS[abandoned.abandonedFrom], abandonedFrom: abandoned.abandonedFrom },
  };
}

/** Why a photo whose image could not be processed is not completed: its file was not kept (ADR-0211). */
export const SEND_AGAIN_MESSAGE = "This photo's file was not kept, so it must be sent again through a new upload link.";

/**
 * Whether a photo's file must be sent again through a new upload link before it is completed (ADR-0211): a photo
 * `FAILED` because its image could not be processed, whose original is deleted. A retry gives that link.
 */
export function mustSendAgain(asset: Pick<MediaAsset, "status" | "failureReason">): boolean {
  return asset.status === "FAILED" && asset.failureReason === IMAGE_NOT_PROCESSED_REASON;
}

export interface RequestUploadInput {
  readonly organizationId: string;
  readonly propertyId: string;
  readonly originalFilename: string;
  readonly declaredSizeBytes: number;
}

export interface RequestUploadResult {
  readonly asset: MediaAsset;
  readonly upload: SignedUrl;
}

export interface CompleteUploadResult {
  readonly asset: MediaAsset;
  /**
   * Assets whose perceptual hash is within the near-duplicate threshold.
   * Internal only (ADR-0052 Decision 14): the upload audit entry records the
   * count, and no customer-facing response carries it.
   */
  readonly duplicateOf: readonly string[];
}

/**
 * The text an upload is refused with when its organization has no plan
 * (ADR-0194); the `VALIDATION_FAILED` carries `details.reason` `NO_PLAN`.
 */
export const NO_PLAN_UPLOAD_MESSAGE =
  "This organization has no plan yet, so photos cannot be uploaded. VTaVision sets it up when your contract starts.";

/**
 * The text an upload is refused with when it would take its organization past its storage cap (ADR-0200); the
 * `VALIDATION_FAILED` carries `details.reason` `STORAGE_FULL` and no usage figure, which a member who uploads may not
 * see (Q10).
 */
export const STORAGE_FULL_UPLOAD_MESSAGE =
  "This photo would take the organization past its storage limit, so it was not uploaded.";

/**
 * The reason a photo is `REJECTED` with when its processed files would take its organization past its storage cap
 * at `READY` (ADR-0201, the CTO's decision 3 and call C17). No usage figure, as in {@link STORAGE_FULL_UPLOAD_MESSAGE}.
 */
export const STORAGE_FULL_READY_REASON =
  "The processed photo would take the organization past its storage limit, so it was not kept.";

/** The reason a photo is `REJECTED` with when its stored bytes are more than it declared (CTO call C6, ADR-0201). */
export const LARGER_THAN_DECLARED_REASON = "The file is larger than the size declared when its upload started";

/**
 * What the signed storage `PUT` did with a body (ADR-0197). `STORED`: the bytes are the photo's original.
 * `NOT_WAITING`: no photo waits for this key, so the `PUT` answers as for an expired link. `LARGER_THAN_DECLARED`:
 * the body is larger than the size the link was asked for. `ALREADY_STORED`: an object is stored at the key, and it
 * is kept unchanged. Nothing is stored in the last three.
 */
export interface UploadReceipt {
  readonly kind: "STORED" | "NOT_WAITING" | "LARGER_THAN_DECLARED" | "ALREADY_STORED";
}

/** TTLs for single-purpose signed URLs (short-lived by policy). */
export const UPLOAD_URL_TTL_SECONDS = 600;
export const DOWNLOAD_URL_TTL_SECONDS = 300;

/**
 * A size as a photo's row keeps it: above 0, or NULL, which its CHECK allows (ADR-0195). Only an empty object,
 * which the storage `PUT` refuses, has no size; NULL stands for its 0 bytes.
 */
const storedSize = (bytes: number): number | null => (bytes > 0 ? bytes : null);

/** Statuses that occupy a slot against the per-property file-count limit. */
const ACTIVE_STATUSES = new Set<MediaAsset["status"]>([
  "PENDING_UPLOAD",
  "UPLOADED",
  "SCANNING",
  "PROCESSING",
  "READY",
]);

export class AssetService {
  private readonly limits: UploadLimits;

  constructor(private readonly deps: AssetServiceDeps) {
    this.limits = deps.limits ?? DEFAULT_UPLOAD_LIMITS;
  }

  /**
   * Step 1 — reserve an asset row in PENDING_UPLOAD and issue a short-lived,
   * single-purpose signed upload URL for a tenant-scoped storage key.
   */
  async requestUpload(actorUserId: string, input: RequestUploadInput): Promise<RequestUploadResult> {
    const actor = await authorizeOrganization(
      this.deps.identity,
      actorUserId,
      input.organizationId,
      "asset.upload",
    );
    await this.abandonStale(input.organizationId);
    const property = await findReachableProperty(this.deps.identity, this.deps.properties, actor, input.propertyId);
    if (!property || property.status === "DELETED") {
      throw new AppError("NOT_FOUND", "Property not found");
    }
    const plan = await this.assertPlan(actorUserId, input.organizationId, input.propertyId, {
      operation: "request",
      resourceType: "property",
      resourceId: input.propertyId,
    });
    // A safe positive integer (CTO call C13): it is stored, and a later milestone counts it (ADR-0195).
    if (!Number.isSafeInteger(input.declaredSizeBytes) || input.declaredSizeBytes <= 0) {
      throw new AppError("VALIDATION_FAILED", "The file's size must be a whole number of bytes above 0");
    }
    if (input.declaredSizeBytes > this.limits.maxFileSizeBytes) {
      throw new AppError(
        "VALIDATION_FAILED",
        `File exceeds the maximum size of ${this.limits.maxFileSizeBytes} bytes`,
      );
    }
    await this.assertPlaceLeft(input.organizationId, input.propertyId);

    const assetId = this.deps.ids.generate("ast");
    const storageKey = buildAssetStorageKey({
      organizationId: input.organizationId,
      propertyId: input.propertyId,
      assetId,
      variant: "original",
      extension: "bin",
    });
    // Admitted against the cap under the organization's lock, which only the sum and the write hold (ADR-0200).
    const asset = await this.deps.assets.createWithinCap({
      id: assetId,
      organizationId: input.organizationId,
      propertyId: input.propertyId,
      storageKey,
      originalFilename: sanitizeFilename(input.originalFilename),
      mimeType: null,
      sizeBytes: null,
      declaredSizeBytes: input.declaredSizeBytes,
      originalSizeBytes: null,
      thumbnailSizeBytes: null,
      width: null,
      height: null,
      sha256: null,
      perceptualHash: null,
      status: "PENDING_UPLOAD",
      failureReason: null,
      thumbnailKey: null,
      createdBy: actorUserId,
      deletionRequestedAt: null,
      retentionExpiresAt: null,
    }, capBytes(plan));
    if (asset === STORAGE_FULL) {
      return this.refuseStorageFull(actorUserId, input.organizationId, input.propertyId, input.declaredSizeBytes, {
        resourceType: "property",
        resourceId: input.propertyId,
      });
    }
    const upload = await this.deps.storage.createSignedUploadUrl(storageKey, UPLOAD_URL_TTL_SECONDS);
    await recordAudit(this.deps.identity, {
      organizationId: input.organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetUploadRequested,
      resourceType: "media_asset",
      resourceId: assetId,
      metadata: { propertyId: input.propertyId },
    });
    return { asset, upload };
  }

  /**
   * Step 1b — the signed storage `PUT` (the CTO's decision 1, ADR-0197): one link, one write. The verified link's
   * key is the only authority, as no session comes with the `PUT`. The body is stored only for a photo that waits
   * for it: its row has this key, is `PENDING_UPLOAD` with no deletion requested, and its Property is not deleted.
   * It is never larger than the size the link was asked for (a row from before PT-2a has none; the route's cap
   * stays), and never replaces an object stored at the key. Not audited: the link and the completion are.
   */
  async receiveUpload(storageKey: string, data: Uint8Array): Promise<UploadReceipt> {
    const organizationId = organizationIdFromStorageKey(storageKey);
    const asset = organizationId === null ? null : await this.deps.assets.findByStorageKey(organizationId, storageKey);
    if (asset === null || asset.status !== "PENDING_UPLOAD" || asset.deletionRequestedAt !== null) {
      return { kind: "NOT_WAITING" };
    }
    const property = await this.deps.properties.findById(asset.organizationId, asset.propertyId);
    if (property === null || property.status === "DELETED") return { kind: "NOT_WAITING" };
    if (asset.declaredSizeBytes !== null && data.byteLength > asset.declaredSizeBytes) {
      return { kind: "LARGER_THAN_DECLARED" };
    }
    const written = await this.deps.storage.putObjectIfAbsent(storageKey, data);
    return { kind: written.kind === "CREATED" ? "STORED" : "ALREADY_STORED" };
  }

  /**
   * Step 2 — after the client PUTs the bytes, validate and process them:
   * content-based MIME check, dimension limits, malware scan (quarantine on
   * detection), EXIF/orientation normalization, thumbnail, and perceptual hash.
   */
  async completeUpload(
    actorUserId: string,
    organizationId: string,
    assetId: string,
  ): Promise<CompleteUploadResult> {
    const actor = await authorizeOrganization(this.deps.identity, actorUserId, organizationId, "asset.upload");
    await this.abandonStale(organizationId);
    const asset = await this.requireReachableAsset(actor, assetId);
    if (asset.status !== "PENDING_UPLOAD" && asset.status !== "FAILED") {
      throw new AppError("VALIDATION_FAILED", `Asset is not awaiting upload (status ${asset.status})`);
    }
    // Its original is deleted (ADR-0211): never read again, even where the delete failed; a retry's link sends it.
    if (mustSendAgain(asset)) throw new AppError("VALIDATION_FAILED", SEND_AGAIN_MESSAGE);
    // A backstop, before the bytes are read: a link the previous build signed, and a `FAILED` row tried again.
    const plan = await this.assertPlan(actorUserId, organizationId, asset.propertyId, {
      operation: "complete",
      resourceType: "media_asset",
      resourceId: asset.id,
    });
    const cap = capBytes(plan);
    // A failed photo holds no place; tried again, it takes one, so only where one is left (ADR-0165).
    if (asset.status === "FAILED") await this.assertPlaceLeft(organizationId, asset.propertyId);

    const data = await this.deps.storage.getObject(asset.storageKey);
    if (!data) {
      throw new AppError("VALIDATION_FAILED", "Uploaded object was not found in storage");
    }
    const stored: MediaAsset = {
      ...asset,
      sizeBytes: data.byteLength,
      originalSizeBytes: storedSize(data.byteLength),
      updatedAt: this.deps.clock.now(),
    };
    // The backstop for bytes past the declared size (CTO call C6, ADR-0201), before the first write: the photo is
    // rejected from where it stands, so no row is admitted or counted at a size larger than it declared.
    if (asset.declaredSizeBytes !== null && data.byteLength > asset.declaredSizeBytes) {
      // The stamp is the row's as read: `stored` already carries a new one.
      const rejected = await this.reject(actorUserId, stored, asset.updatedAt, LARGER_THAN_DECLARED_REASON);
      return { asset: rejected, duplicateOf: [] };
    }
    // A failed photo counts nothing, and goes on counted, so it is admitted under the lock first (CTO call C7,
    // ADR-0201) by the larger of its declared size and its bytes: its declared size after the backstop above, its
    // bytes where a row from before PT-2a has none. A pending photo already counts its declared size.
    const uploaded: MediaAsset = { ...stored, status: "UPLOADED" };
    const admitted =
      asset.status === "FAILED"
        ? await this.deps.assets.updateIfCurrentWithinCap(
            uploaded,
            "FAILED",
            asset.updatedAt,
            Math.max(asset.declaredSizeBytes ?? 0, data.byteLength),
            cap,
          )
        : await this.deps.assets.updateIfCurrent(uploaded, asset.status, asset.updatedAt);
    if (admitted === STORAGE_FULL) {
      return this.refuseStorageFull(actorUserId, organizationId, asset.propertyId, asset.declaredSizeBytes, {
        resourceType: "media_asset",
        resourceId: asset.id,
      });
    }
    let current: MediaAsset = this.mustOwnLifecycle(admitted);

    // Size limit re-checked against the actual bytes, not the client's claim.
    if (data.byteLength > this.limits.maxFileSizeBytes) {
      const rejected = await this.reject(actorUserId, current, current.updatedAt, "File exceeds the maximum size");
      return { asset: rejected, duplicateOf: [] };
    }

    // Content-based MIME validation.
    const sniffed = sniffMimeType(data);
    if (!sniffed || !this.limits.allowedMimeTypes.includes(sniffed)) {
      return {
        asset: await this.reject(actorUserId, current, current.updatedAt, "Unsupported or mismatched file type"),
        duplicateOf: [],
      };
    }

    // Malware scan hook → quarantine on detection.
    current = this.mustOwnLifecycle(
      await this.deps.assets.updateIfCurrent(
        { ...current, status: "SCANNING", mimeType: sniffed, updatedAt: this.deps.clock.now() },
        "UPLOADED",
        current.updatedAt,
      ),
    );
    // Only CLEAN goes on: a scanner that throws, or answers anything else, fails the photo, so it is never
    // left SCANNING and never processed unscanned (ADR-0163).
    let verdict: string | undefined;
    try {
      verdict = (await this.deps.scanner.scan(data)).verdict;
    } catch {
      verdict = undefined;
    }
    if (verdict === "INFECTED") {
      // The code and the id alone (ADR-0222): never the signature's name, a key, the organization or the file name.
      this.warnFor(() =>
        this.deps.log.warn("The malware scan found an upload infected", {
          code: MALWARE_FOUND,
          assetId: current.id,
        }),
      );
      return { asset: await this.quarantine(actorUserId, current, current.updatedAt), duplicateOf: [] };
    }
    if (verdict !== "CLEAN") {
      return {
        asset: await this.fail(actorUserId, current, current.updatedAt, SCAN_NOT_COMPLETED_REASON, false),
        duplicateOf: [],
      };
    }

    // Normalize: strip EXIF/GPS, correct orientation, build thumbnail + pHash.
    current = this.mustOwnLifecycle(
      await this.deps.assets.updateIfCurrent(
        { ...current, status: "PROCESSING", updatedAt: this.deps.clock.now() },
        "SCANNING",
        current.updatedAt,
      ),
    );
    let processed;
    try {
      processed = await this.deps.images.process(data);
    } catch {
      // The caught error stays dropped (ADR-0222): its text is the image library's, never a constant.
      this.warnFor(() =>
        this.deps.log.warn("A photo could not be processed", { code: IMAGE_NOT_PROCESSED, assetId: current.id }),
      );
      return {
        asset: await this.fail(actorUserId, current, current.updatedAt, IMAGE_NOT_PROCESSED_REASON, true),
        duplicateOf: [],
      };
    }

    const smallestSide = Math.min(processed.width, processed.height);
    const largestSide = Math.max(processed.width, processed.height);
    if (smallestSide < this.limits.minImageDimensionPx) {
      return {
        asset: await this.reject(
          actorUserId,
          current,
          current.updatedAt,
          `Image is too small (minimum ${this.limits.minImageDimensionPx}px on the shorter side)`,
        ),
        duplicateOf: [],
      };
    }
    if (largestSide > this.limits.maxImageDimensionPx) {
      return {
        asset: await this.reject(actorUserId, current, current.updatedAt, "Image dimensions are too large"),
        duplicateOf: [],
      };
    }

    // Store processed derivatives under tenant-scoped keys.
    const normalizedKey = buildAssetStorageKey({
      organizationId,
      propertyId: current.propertyId,
      assetId: current.id,
      variant: "normalized",
      extension: extensionFor(processed.normalizedMimeType),
    });
    const thumbnailKey = buildAssetStorageKey({
      organizationId,
      propertyId: current.propertyId,
      assetId: current.id,
      variant: "thumbnail",
      extension: extensionFor(processed.thumbnailMimeType),
    });
    await this.deps.storage.putObject(normalizedKey, processed.normalized);
    await this.deps.storage.putObject(thumbnailKey, processed.thumbnail);

    const sha256 = sha256Hex(Buffer.from(processed.normalized).toString("base64"));
    const duplicateOf = await this.findDuplicates(organizationId, current.id, processed.perceptualHash);

    // The write this milestone exists for. Everything between the `PROCESSING`
    // claim and here — scanning, image processing, two storage writes — runs on
    // a snapshot taken before any of it. Without the predicate, a deletion
    // committed during that stretch would be erased and the asset resurrected
    // as `READY` under a fresh key. It is admitted at the photo's final size
    // under the organization's lock (the CTO's decision 3, ADR-0201).
    const readyOrLost = await this.deps.assets.readyWithinCap(
      {
        ...current,
        storageKey: normalizedKey,
        thumbnailKey,
        mimeType: processed.normalizedMimeType,
        sizeBytes: processed.normalized.byteLength,
        thumbnailSizeBytes: storedSize(processed.thumbnail.byteLength),
        width: processed.width,
        height: processed.height,
        sha256,
        perceptualHash: processed.perceptualHash,
        status: "READY",
        failureReason: null,
        updatedAt: this.deps.clock.now(),
      },
      current.updatedAt,
      cap,
    );
    if (readyOrLost === STORAGE_FULL) {
      // Past the cap: rejected with no thumbnail key, so never counted (ADR-0198), its files discarded and deleted.
      const rejected = await this.reject(actorUserId, current, current.updatedAt, STORAGE_FULL_READY_REASON, [
        normalizedKey,
        thumbnailKey,
      ]);
      return { asset: rejected, duplicateOf: [] };
    }
    if (readyOrLost === null) {
      // The two derivatives are already in storage, and the write that would
      // have named them is the one that just lost. Nothing in the durable row
      // points at them, so a retention worker walking asset rows could never
      // find them — they would be unreferenced *and* unreachable, and they are
      // derivatives of an asset someone has asked to delete.
      await this.discardUnreferencedDerivatives(organizationId, assetId, [
        normalizedKey,
        thumbnailKey,
      ]);
      // Only then the ordinary lost-lifecycle refusal. Compensating first means
      // the caller's error still describes what happened to *them*, while the
      // storage this operation created does not outlive it.
      this.lostLifecycle();
    }
    const ready = readyOrLost;
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetUploadCompleted,
      resourceType: "media_asset",
      resourceId: current.id,
      metadata: { mimeType: ready.mimeType, width: ready.width, height: ready.height },
    });
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetReady,
      resourceType: "media_asset",
      resourceId: current.id,
      metadata: { duplicateCount: duplicateOf.length },
    });
    return { asset: ready, duplicateOf };
  }

  /**
   * A Property's assets. A Property out of reach lists nothing, exactly as one
   * that does not exist.
   */
  async list(actorUserId: string, organizationId: string, propertyId: string): Promise<MediaAsset[]> {
    const actor = await authorizeOrganization(this.deps.identity, actorUserId, organizationId, "property.view");
    if (!(await findReachableProperty(this.deps.identity, this.deps.properties, actor, propertyId))) return [];
    return this.deps.assets.listByProperty(organizationId, propertyId);
  }

  /**
   * Issue a short-lived signed download/preview URL. Only READY assets are
   * downloadable; quarantined/rejected content is never served.
   */
  async createDownloadUrl(
    actorUserId: string,
    organizationId: string,
    assetId: string,
    variant: "normalized" | "thumbnail" = "normalized",
  ): Promise<SignedUrl> {
    const actor = await authorizeOrganization(this.deps.identity, actorUserId, organizationId, "property.view");
    const asset = await this.requireReachableAsset(actor, assetId);
    if (asset.status !== "READY") {
      throw new AppError("VALIDATION_FAILED", "Asset is not available for download");
    }
    const key = variant === "thumbnail" ? asset.thumbnailKey : asset.storageKey;
    if (!key) throw new AppError("NOT_FOUND", "Requested asset variant is not available");
    const url = await this.deps.storage.createSignedDownloadUrl(key, DOWNLOAD_URL_TTL_SECONDS);
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetDownloaded,
      resourceType: "media_asset",
      resourceId: assetId,
      metadata: { variant },
    });
    return url;
  }

  /**
   * Failed-upload recovery: re-issue a signed upload URL for an asset that is
   * still pending or previously failed, without creating a duplicate row.
   */
  async retryUpload(
    actorUserId: string,
    organizationId: string,
    assetId: string,
  ): Promise<RequestUploadResult> {
    const actor = await authorizeOrganization(this.deps.identity, actorUserId, organizationId, "asset.upload");
    await this.abandonStale(organizationId);
    const asset = await this.requireReachableAsset(actor, assetId);
    if (asset.status !== "PENDING_UPLOAD" && asset.status !== "FAILED") {
      throw new AppError("VALIDATION_FAILED", "Only pending or failed uploads can be retried");
    }
    const plan = await this.assertPlan(actorUserId, organizationId, asset.propertyId, {
      operation: "retry",
      resourceType: "media_asset",
      resourceId: asset.id,
    });
    // Back to PENDING_UPLOAD, a failed photo takes a place again (ADR-0165).
    if (asset.status === "FAILED") await this.assertPlaceLeft(organizationId, asset.propertyId);
    const originalKey = buildAssetStorageKey({
      organizationId,
      propertyId: asset.propertyId,
      assetId: asset.id,
      variant: "original",
      extension: "bin",
    });
    // Guarded before the upload URL is minted: an upload credential for an
    // asset this call no longer owns is worse than a refusal.
    const pending: MediaAsset = {
      ...asset,
      storageKey: originalKey,
      status: "PENDING_UPLOAD",
      failureReason: null,
      updatedAt: this.deps.clock.now(),
    };
    // A pending photo already counts its declared size, so its retry adds nothing and is never refused for space. A
    // failed one counts nothing, so going back to pending is admitted against the cap like a new link (ADR-0200): by
    // its declared size, or by the largest file accepted where a row from before PT-2a has none.
    const admitted =
      asset.status === "FAILED"
        ? await this.deps.assets.updateIfCurrentWithinCap(
            pending,
            "FAILED",
            asset.updatedAt,
            asset.declaredSizeBytes ?? this.limits.maxFileSizeBytes,
            capBytes(plan),
          )
        : await this.deps.assets.updateIfCurrent(pending, asset.status, asset.updatedAt);
    if (admitted === STORAGE_FULL) {
      return this.refuseStorageFull(actorUserId, organizationId, asset.propertyId, asset.declaredSizeBytes, {
        resourceType: "media_asset",
        resourceId: asset.id,
      });
    }
    const reset = this.mustOwnLifecycle(admitted);
    // A retried link can write (the CTO's decision 1(d), ADR-0197): the storage `PUT` never replaces an object, so
    // an original an earlier link stored goes first. A delete that fails fails the retry, and nothing is signed.
    await this.deps.storage.deleteObject(originalKey);
    const upload = await this.deps.storage.createSignedUploadUrl(originalKey, UPLOAD_URL_TTL_SECONDS);
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetUploadRequested,
      resourceType: "media_asset",
      resourceId: asset.id,
      metadata: { retry: true },
    });
    return { asset: reset, upload };
  }

  /** Request deletion; physical removal happens after the recovery window. */
  async requestDeletion(
    actorUserId: string,
    organizationId: string,
    assetId: string,
  ): Promise<MediaAsset> {
    const actor = await authorizeOrganization(this.deps.identity, actorUserId, organizationId, "asset.delete");
    const asset = await this.requireReachableAsset(actor, assetId);
    const now = this.deps.clock.now();
    const updated = await this.deps.assets.requestDeletion(organizationId, asset.id, now);
    if (updated === null) {
      // Losing the CAS is not an error here. Deletion is idempotent by nature:
      // a caller asking for something that has already happened has got what it
      // asked for. One authoritative re-read decides which of the two
      // non-winning worlds this is.
      const current = await this.requireAsset(organizationId, assetId);
      if (current.status === "DELETION_PENDING" || current.deletionRequestedAt !== null) {
        // Converged — and this invocation still audits.
        //
        // An earlier revision suppressed the entry here, reasoning that one
        // decision must not be recorded twice. That was wrong in a way review
        // caught: the rule cannot tell "already audited" from "never audited",
        // so a first call whose CAS committed and whose audit then failed left
        // a durable deletion with no record, and every retry silently refused
        // to write one. The gap became unrepairable.
        //
        // `AssetDeletionRequested` is therefore an audit of a **successful
        // request invocation**, not of the first durable state transition. Two
        // API calls legitimately produce two entries: two people asked. That is
        // not duplication — it is what happened.
        await this.recordDeletionRequested(actorUserId, organizationId, assetId);
        return current;
      }
      // The predicate refused, yet the row is an ordinary non-deleting asset.
      // Nothing the service can explain: reporting it as success would claim a
      // deletion that did not happen, and retrying would loop against a
      // condition that has already disagreed with itself once.
      throw new AppError(
        "INTERNAL_ERROR",
        "Asset deletion request did not converge to a deletion-pending state",
      );
    }
    await this.recordDeletionRequested(actorUserId, organizationId, assetId);
    return updated;
  }

  /**
   * Audit one deletion-request invocation, before it may report success.
   *
   * Both paths that return success go through here, and both `await` it: the
   * guarantee this milestone can honestly make is **"no
   * `requestDeletion` invocation returns success unless its own audit write
   * succeeded"**, and nothing stronger.
   *
   * It is deliberately *not* "every durable deletion has an audit row". The
   * mutation commits before this runs and they share no transaction, so an
   * audit failure leaves deletion intent durable and unrecorded — and the call
   * fails, which is the point. The intent is not rolled back, because it is
   * true: the deletion *was* requested. What a later retry gets is the chance
   * to converge on that intent and write the entry that is missing.
   *
   * No outbox, no audit uniqueness constraint, no idempotency key. Repairability
   * comes from the retry path, not from infrastructure.
   */
  private async recordDeletionRequested(
    actorUserId: string,
    organizationId: string,
    assetId: string,
  ): Promise<void> {
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetDeletionRequested,
      resourceType: "media_asset",
      resourceId: assetId,
    });
  }

  /** Count assets occupying a per-property slot (used by the UI and limits). */
  countsTowardLimit(asset: MediaAsset): boolean {
    return ACTIVE_STATUSES.has(asset.status);
  }

  private async findDuplicates(
    organizationId: string,
    selfId: string,
    perceptualHash: string,
  ): Promise<string[]> {
    const candidates = await this.deps.assets.listWithPerceptualHash(organizationId);
    return candidates
      .filter(
        (a) =>
          a.id !== selfId &&
          a.perceptualHash !== null &&
          a.perceptualHash.length === perceptualHash.length &&
          hammingDistanceHex(a.perceptualHash, perceptualHash) <= DUPLICATE_HAMMING_THRESHOLD,
      )
      .map((a) => a.id);
  }

  /**
   * Insist that this operation still owns the asset's lifecycle.
   *
   * `updateIfCurrent` returns `null` when the durable row moved on — deletion
   * won, another writer changed the status, or another attempt wrote the row
   * since this one read or won it (ADR-0231). Every customer-facing path here
   * must **stop** at that point rather than continue: the stages that follow
   * (scanning, image processing, storage writes, minting an upload URL) all act
   * on an asset this call no longer controls, and the worst of them would end
   * by resurrecting a deleted asset as `READY`.
   *
   * `VALIDATION_FAILED` rather than `INTERNAL_ERROR`: nothing is broken. The
   * customer asked for something that stopped being possible while it ran, and
   * a 5xx would blame the system for a legitimate concurrent decision. The
   * message is fixed text naming neither the winning writer nor the row's
   * current state — which of the two happened is not the caller's business, and
   * saying would leak another actor's action.
   */
  private mustOwnLifecycle(updated: MediaAsset | null): MediaAsset {
    if (updated === null) this.lostLifecycle();
    return updated;
  }

  /** The refusal itself, callable where a `MediaAsset` is not the return type. */
  private lostLifecycle(): never {
    throw new AppError(
      "VALIDATION_FAILED",
      "This asset changed or deletion was requested while the operation was in progress",
    );
  }

  /**
   * Remove the two derivatives this operation wrote, once they can never be
   * named by the row.
   *
   * Scoped deliberately narrowly, to two callers, both after storage: the
   * final-`READY` write's lost race, and a photo refused at `READY` for space
   * (ADR-0201) once `reject` has written its `REJECTED` status, or lost that
   * write to a deletion. Earlier lifecycle losses happen before anything is
   * written, and a successful transition owns what it wrote.
   *
   * **Authority comes from the row's terminal state, not from the reference
   * check**: durable deletion intent, or an upload's `REJECTED` with no
   * thumbnail key (ADR-0201). See the reasoning inline below: a key that is
   * unreferenced *now* can be legitimately claimed later, because the keys
   * are deterministic.
   *
   * **A key the durable row points at is still never deleted.** That check
   * remains as defence in depth — it stops this path removing an object the
   * terminal row itself names — but it grants nothing.
   *
   * Finding the row referenced, or finding neither authority, is **not**
   * success for a lost write: it lost ownership either way, and the caller
   * still gets the lost-lifecycle refusal.
   *
   * Both keys are attempted even if the first fails, so one storage error
   * cannot strand the other object. A failed delete raises `INTERNAL_ERROR`,
   * except for a photo whose refusal for space was written (`refusedForSpace`):
   * that one is logged with `DERIVATIVE_NOT_DELETED` and the rejection stands.
   */
  private async discardUnreferencedDerivatives(
    organizationId: string,
    assetId: string,
    keys: readonly string[],
    refusedForSpace = false,
  ): Promise<void> {
    const current = await this.deps.assets.findById(organizationId, assetId);

    // **Durable deletion intent is what authorizes deleting anything** (since
    // ADR-0201, so does an upload's REJECTED with no thumbnail key), and an
    // earlier revision got this wrong by treating "unreferenced right now" as
    // sufficient. It is not. `buildAssetStorageKey` is deterministic, so the
    // normalized and thumbnail keys for an asset are the same every time it is
    // processed. On a loss that is *not* a deletion, this could happen:
    //
    //   1. this loser re-reads and sees the key unreferenced
    //   2. a later legitimate lifecycle run writes that same deterministic key
    //   3. this loser deletes it
    //
    // A one-time read cannot order a deletion against a *future* owner, and no
    // second read would fix that — the window reopens after every read.
    //
    // `deletionRequestedAt !== null` closes it, and does so using the invariant
    // this milestone establishes rather than a new mechanism: once intent is
    // durable, `updateIfCurrent` refuses **every** ordinary lifecycle mutation
    // for that asset, permanently. No future writer can legitimately take
    // ownership of these keys, so there is no later owner to steal from.
    //
    // An upload's `REJECTED`, with no thumbnail key, is as durable (ADR-0201):
    // completion and retry start only from `PENDING_UPLOAD` or `FAILED`, so no
    // later writer can take these keys either. A photo refused at `READY` for
    // space is one.
    const refused = current?.status === "REJECTED" && current.thumbnailKey === null;
    if (current === null || (current.deletionRequestedAt === null && !refused)) return;

    const referenced = new Set(
      [current.storageKey, current.thumbnailKey].filter((k) => k !== null),
    );

    let failed = false;
    for (const key of keys) {
      if (referenced.has(key)) continue;
      try {
        await this.deps.storage.deleteObject(key);
      } catch {
        // Swallowed only so the remaining key is still attempted; the failure
        // is not swallowed as an outcome — it is reported below. The caught
        // value is dropped rather than wrapped: a storage error can carry a
        // key or a credential, and this one reaches a customer.
        failed = true;
      }
    }

    if (failed && refusedForSpace) {
      // The photo's refusal stands and is answered, as an original's failed delete is (C12, ADR-0201): a constant
      // code and the asset's id, never a key. The keys follow from the id, so a reconciliation can find them.
      this.deps.log.error("A refused photo's derivative could not be deleted", {
        code: DERIVATIVE_NOT_DELETED,
        assetId,
      });
      return;
    }
    if (failed) {
      // Not reported as the ordinary lost-lifecycle refusal, because something
      // beyond a lost race went wrong and the residue is real: an unreferenced
      // object that the asset row does not name, so no row-walking cleanup can
      // ever discover it. Recovering it needs storage-side reconciliation.
      throw new AppError(
        "INTERNAL_ERROR",
        "Processed image derivatives could not be cleaned up after the asset changed",
      );
    }
  }

  private async requireAsset(organizationId: string, assetId: string): Promise<MediaAsset> {
    const asset = await this.deps.assets.findById(organizationId, assetId);
    if (!asset || asset.status === "DELETED") {
      throw new AppError("NOT_FOUND", "Asset not found");
    }
    return asset;
  }

  /**
   * An asset whose Property the member reaches (Phase 6I, ADR-0064). Checked
   * before any check of the asset's state, so an asset out of reach is answered
   * exactly as one that does not exist.
   */
  private async requireReachableAsset(actor: AuthContext, assetId: string): Promise<MediaAsset> {
    const asset = await this.requireAsset(actor.organizationId, assetId);
    if (!(await findReachableProperty(this.deps.identity, this.deps.properties, actor, asset.propertyId))) {
      throw new AppError("NOT_FOUND", "Asset not found");
    }
    return asset;
  }

  /**
   * An upload's refusal: the status first, then its original deleted (Q17, ADR-0196), then the audit entry. A photo
   * refused at `READY` for space (ADR-0201) names the two derivatives it wrote: they go once the status is written, or
   * once a deletion that won instead is, as the `READY` write's lost race; its entry adds `code` `STORAGE_FULL`.
   */
  private async reject(
    actorUserId: string,
    asset: MediaAsset,
    expectedUpdatedAt: Date,
    reason: string,
    storageFullDerivatives?: readonly string[],
  ): Promise<MediaAsset> {
    const written = await this.deps.assets.updateIfCurrent(
      {
        ...asset,
        status: "REJECTED",
        failureReason: reason,
        updatedAt: this.deps.clock.now(),
      },
      asset.status,
      expectedUpdatedAt,
    );
    const refusedForSpace = storageFullDerivatives !== undefined;
    if (refusedForSpace) {
      const won = written !== null;
      await this.discardUnreferencedDerivatives(asset.organizationId, asset.id, storageFullDerivatives, won);
    }
    const updated = this.mustOwnLifecycle(written);
    const originalDeleted = await this.deleteOriginal(updated);
    await recordAudit(this.deps.identity, {
      organizationId: asset.organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetRejected,
      resourceType: "media_asset",
      resourceId: asset.id,
      metadata: refusedForSpace ? { reason, originalDeleted, code: STORAGE_FULL } : { reason, originalDeleted },
    });
    return updated;
  }

  /**
   * Ends the organization's photos left unfinished past the age (ADR-0232), after the request's authorization and
   * before its first read (C-2): each request admits against the organization's storage, so a stuck photo anywhere
   * in it would refuse it. A system act: the rows and their audit entries commit together (C-3), and nothing ended
   * reaches the response. A failure fails the request. One warning per photo, after the commit, by code and id alone.
   */
  private async abandonStale(organizationId: string): Promise<void> {
    if (this.deps.abandonAfterSeconds === undefined) return;
    const ended = await this.deps.assets.abandonStale(organizationId, this.deps.abandonAfterSeconds);
    for (const { assetId } of ended) {
      const fields = { code: UPLOAD_ABANDONED, assetId };
      this.warnFor(() => this.deps.log.warn("An upload left unfinished was ended", fields));
    }
  }

  /**
   * Writes one warning an alert counts (ADR-0222). A logger that throws is ignored, so the upload answers and stores
   * exactly what it would have: the line is a signal, never a step of the upload.
   */
  private warnFor(write: () => void): void {
    try {
      write();
    } catch {
      // The upload's outcome stands whether or not the line could be written.
    }
  }

  private async quarantine(actorUserId: string, asset: MediaAsset, expectedUpdatedAt: Date): Promise<MediaAsset> {
    const updated = this.mustOwnLifecycle(
      await this.deps.assets.updateIfCurrent(
        {
          ...asset,
          status: "QUARANTINED",
          failureReason: "Malware scan flagged this file",
          updatedAt: this.deps.clock.now(),
        },
        asset.status,
        expectedUpdatedAt,
      ),
    );
    const originalDeleted = await this.deleteOriginal(updated);
    await recordAudit(this.deps.identity, {
      organizationId: asset.organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetQuarantined,
      resourceType: "media_asset",
      resourceId: asset.id,
      metadata: { originalDeleted },
    });
    return updated;
  }

  /**
   * An upload's rejected or quarantined original is not kept (Q17, ADR-0196). Called once the status is written,
   * so the refusal stands whatever storage answers: a failed delete is logged with a constant code and the asset's
   * id, never its key, and the asset is still returned. Only an upload's own refusal calls this; a rejection in
   * analysis review deletes nothing (the CTO's decision 4). A photo whose image could not be processed is deleted
   * the same way, with its own message (ADR-0211). Answers whether the original is gone.
   */
  private async deleteOriginal(asset: MediaAsset, failed = false): Promise<boolean> {
    const key = buildAssetStorageKey({
      organizationId: asset.organizationId,
      propertyId: asset.propertyId,
      assetId: asset.id,
      variant: "original",
      extension: "bin",
    });
    try {
      await this.deps.storage.deleteObject(key);
      return true;
    } catch {
      // The caught value is dropped: a storage error can carry the key or a credential.
      const fields = { code: ORIGINAL_NOT_DELETED, assetId: asset.id };
      if (failed) this.deps.log.error("A failed photo's original could not be deleted", fields);
      else this.deps.log.error("An upload's refused original could not be deleted", fields);
      return false;
    }
  }

  /**
   * No plan, no upload (ADR-0194 Decision 1): refuses, and audits the refusal
   * (Q13), when the organization has no subscription row. A plan whose start
   * is still ahead is a plan (Q1). Called after the permission and the
   * Property's reach, so a member out of reach learns nothing of the plan.
   */
  private async assertPlan(
    actorUserId: string,
    organizationId: string,
    propertyId: string,
    refused: {
      readonly operation: "request" | "retry" | "complete";
      readonly resourceType: "property" | "media_asset";
      readonly resourceId: string;
    },
  ): Promise<OrganizationSubscription> {
    const subscription = await this.deps.subscriptions.findByOrganization(organizationId);
    if (subscription !== null) return subscription;
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetUploadRefused,
      resourceType: refused.resourceType,
      resourceId: refused.resourceId,
      metadata: { reason: "NO_PLAN", propertyId, operation: refused.operation },
    });
    throw new AppError("VALIDATION_FAILED", NO_PLAN_UPLOAD_MESSAGE, { details: { reason: "NO_PLAN" } });
  }

  /**
   * An upload refused for space (ADR-0200): audited once the refused transaction has returned, having written
   * nothing (Q13). The metadata holds no usage or cap figure, since `audit.view` is grantable (the CTO's NIT T11);
   * the declared size is the one the request named, NULL for a row from before PT-2a.
   */
  private async refuseStorageFull(
    actorUserId: string,
    organizationId: string,
    propertyId: string,
    declaredSizeBytes: number | null,
    refused: { readonly resourceType: "property" | "media_asset"; readonly resourceId: string },
  ): Promise<never> {
    await recordAudit(this.deps.identity, {
      organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetUploadRefused,
      resourceType: refused.resourceType,
      resourceId: refused.resourceId,
      metadata: { reason: STORAGE_FULL, propertyId, declaredSizeBytes },
    });
    throw new AppError("VALIDATION_FAILED", STORAGE_FULL_UPLOAD_MESSAGE, { details: { reason: STORAGE_FULL } });
  }

  /**
   * Refuses when the Property's photos already fill every place it has. A
   * photo takes one when its upload is requested, and a `FAILED` photo, which
   * holds none, takes one again when it is tried again (ADR-0165).
   */
  private async assertPlaceLeft(organizationId: string, propertyId: string): Promise<void> {
    const active = await this.deps.assets.countActiveByProperty(organizationId, propertyId);
    if (active >= this.limits.maxAssetsPerProperty) {
      throw new AppError(
        "VALIDATION_FAILED",
        `This property already has the maximum of ${this.limits.maxAssetsPerProperty} photos`,
      );
    }
  }

  /**
   * A photo `FAILED`. Where its image could not be processed, its original is deleted once the status is written,
   * as an upload's refusal deletes one (Owner call 2(b), ADR-0211); after a scanner outage it is kept.
   */
  private async fail(
    actorUserId: string,
    asset: MediaAsset,
    expectedUpdatedAt: Date,
    reason: string,
    deleteOriginal: boolean,
  ): Promise<MediaAsset> {
    const updated = this.mustOwnLifecycle(
      await this.deps.assets.updateIfCurrent(
        {
          ...asset,
          status: "FAILED",
          failureReason: reason,
          updatedAt: this.deps.clock.now(),
        },
        asset.status,
        expectedUpdatedAt,
      ),
    );
    const originalDeleted = deleteOriginal && (await this.deleteOriginal(updated, true));
    await recordAudit(this.deps.identity, {
      organizationId: asset.organizationId,
      actorUserId,
      action: PropertyAuditAction.AssetFailed,
      resourceType: "media_asset",
      resourceId: asset.id,
      metadata: deleteOriginal ? { reason, originalDeleted } : { reason },
    });
    return updated;
  }
}

/** The plan's storage cap in bytes (ADR-0198 Decision 2). */
function capBytes(subscription: OrganizationSubscription): number {
  return planStorageCapBytes(subscription.planKey);
}

/** Strip path components and control characters from a client filename. */
function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "upload";
  // Control characters are stripped deliberately (header/log injection safety).
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, 255) || "upload";
}
