import { AppError } from "@app/shared";
import { createCustomerPlanCatalog, type CustomerPlanKey } from "../pricing/customer-plan-catalog";
import type { MediaAsset, PropertyStatus } from "../property/types";

/**
 * The storage cap's arithmetic (PT-3a, ADR-0198). Pure, and integers only
 * (CTO call C4): every comparison is made in `bigint`, so no product of a
 * percentage and a byte count is ever rounded.
 *
 * ```text
 * FULL     usage >= cap                       (ADR-0053 Decision 4, 100%)
 * WARN_90  usage * 100 >= cap * 90, below cap (90%)
 * WARN_80  usage * 100 >= cap * 80, below 90% (80%)
 * UNDER    below 80%
 * ```
 *
 * "At 80%" means at or above it. An upload is admitted while usage plus its
 * declared size stays at or below the cap (Q3). Nothing enforces either yet:
 * PT-3b1, PT-3b2 and PT-4 refuse, PT-5a and PT-5c show.
 */

/**
 * The plan's storage cap in bytes (ADR-0198 Decision 2): the uploads' cap and the video start's (ADR-0203). A plan
 * the catalog does not hold is a defect.
 */
export function planStorageCapBytes(planKey: CustomerPlanKey): number {
  const plan = createCustomerPlanCatalog().find(planKey);
  if (plan === undefined) throw new AppError("INTERNAL_ERROR", "The organization's plan is not in the catalog");
  return plan.includedStorageBytes;
}

export type StorageStanding = "UNDER" | "WARN_80" | "WARN_90" | "FULL";

/** A byte count a caller may hand in: a safe integer, at least `min`. Anything else is a defect and fails closed. */
function bytes(value: number, min: number, what: string): bigint {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new AppError("INTERNAL_ERROR", `The storage ${what} is not a valid byte count`);
  }
  return BigInt(value);
}

export function storageStanding(usageBytes: number, capBytes: number): StorageStanding {
  const usage = bytes(usageBytes, 0, "usage");
  const cap = bytes(capBytes, 1, "cap");
  if (usage >= cap) return "FULL";
  if (usage * 100n >= cap * 90n) return "WARN_90";
  if (usage * 100n >= cap * 80n) return "WARN_80";
  return "UNDER";
}

/** Whether a photo of `declaredBytes` fits: refused only when usage plus it exceeds the cap (Q3). */
export function admitsUpload(usageBytes: number, declaredBytes: number, capBytes: number): boolean {
  return bytes(usageBytes, 0, "usage") + bytes(declaredBytes, 1, "declared size") <= bytes(capBytes, 1, "cap");
}

/**
 * The usage the database summed, as a domain number (CTO call C9). 500 GB is
 * far below 2^53, so a larger sum is a defect, never rounded: it fails closed.
 */
export function storageUsageFromSum(sum: bigint): number {
  if (sum < 0n || sum > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AppError("INTERNAL_ERROR", "The storage usage is not a safe byte count");
  }
  return Number(sum);
}

const IN_PROGRESS: readonly MediaAsset["status"][] = ["PENDING_UPLOAD", "UPLOADED", "SCANNING", "PROCESSING"];

/**
 * What one photo adds to its organization's usage (ADR-0198 Decision 1). The
 * Prisma reader states the same rule in SQL; this is the in-memory reader's.
 *
 * - Nothing once its deletion is requested, or its Property deleted (Q6).
 * - `READY`: original + normalized + thumbnail (Q4, Q5), NULL as 0 (Q12).
 * - `REJECTED` that once reached `READY` (a thumbnail key): the same, until
 *   Owner call 2(a) is answered (the CTO's decision 4). An upload's refusal
 *   writes no thumbnail key, so it counts nothing (Q7, Q17).
 * - In progress: its declared size, NULL as 0 (Q7).
 * - Anything else, `FAILED` included until Owner call 2(b): nothing (Q7).
 */
export function countedPhotoBytes(
  asset: Pick<
    MediaAsset,
    | "status"
    | "deletionRequestedAt"
    | "thumbnailKey"
    | "declaredSizeBytes"
    | "originalSizeBytes"
    | "sizeBytes"
    | "thumbnailSizeBytes"
  >,
  propertyStatus: PropertyStatus,
): number {
  if (asset.deletionRequestedAt !== null || propertyStatus === "DELETED") return 0;
  if (asset.status === "READY" || (asset.status === "REJECTED" && asset.thumbnailKey !== null)) {
    return (asset.originalSizeBytes ?? 0) + (asset.sizeBytes ?? 0) + (asset.thumbnailSizeBytes ?? 0);
  }
  if (IN_PROGRESS.includes(asset.status)) return asset.declaredSizeBytes ?? 0;
  return 0;
}
