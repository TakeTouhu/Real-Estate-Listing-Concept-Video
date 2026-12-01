import { createLogger, type Logger } from "@app/observability";
import { AppError } from "@app/shared";
import { codeOf } from "./page-codes";
import { getPropertyServices } from "./property";
import { pathWithQuery } from "./redirect";

/**
 * Deleting a photo or a Property from the Property page (PT-3c, ADR-0202).
 * The services decide (`asset.delete` or `property.delete`, then the
 * Property's reach) and audit it; the page shows only the fixed sentences
 * below, by the code the route sends it back with.
 */
export const DELETION_NOTICES = {
  "photo-deleted": "The photo was deleted. It no longer counts toward the organization's storage.",
} as const;

export const DELETION_ERRORS = {
  "photo-gone": "That photo no longer exists.",
  "may-not-delete-photo": "Your role cannot delete this Property's photos.",
  "delete-photo-failed": "Something went wrong. Check below whether the photo was deleted.",
  "may-not-delete-property": "Your role cannot delete this Property.",
  "delete-property-failed": "Something went wrong. The Property may not have been deleted.",
} as const;

export type DeletionNotice = keyof typeof DELETION_NOTICES;
export type DeletionError = keyof typeof DELETION_ERRORS;
export type DeletionOutcome = { readonly notice: DeletionNotice } | { readonly error: DeletionError };

/** The notice a `?notice=` code names, or `null` for anything else. */
export function deletionNotice(param: string | readonly string[] | undefined): DeletionNotice | null {
  return codeOf(DELETION_NOTICES, param);
}

/** The error an `?error=` code names, or `null` for anything else. */
export function deletionError(param: string | readonly string[] | undefined): DeletionError | null {
  return codeOf(DELETION_ERRORS, param);
}

/** The longest id the forms or their address may name; one this product makes is 20 characters. */
export const DELETION_ID_MAX_LENGTH = 64;

const isId = (id: string) => id.length > 0 && id.length <= DELETION_ID_MAX_LENGTH;

/** A Property's deletion: deleted, gone already (or never reached), or an error the Property page shows. */
export type PropertyDeletionOutcome = "property-deleted" | "property-gone" | { readonly error: DeletionError };

/**
 * Where a deletion lands: the Property page with its code; the dashboard once
 * the Property is deleted, or with the sentence the Property page itself
 * redirects with when it finds no Property. A photo's deletion whose form names
 * no usable Property lands on the dashboard with no sentence when it succeeded,
 * so a deletion that happened is never reported as an error.
 */
export function deletionLanding(propertyId: string, outcome: DeletionOutcome | PropertyDeletionOutcome): string {
  if (outcome === "property-deleted") return pathWithQuery("/", { deleted: "property" });
  if (outcome !== "property-gone" && "notice" in outcome && !isId(propertyId)) return "/";
  if (outcome === "property-gone" || !isId(propertyId)) return pathWithQuery("/", { error: "Property not found" });
  const path = `/properties/${encodeURIComponent(propertyId)}`;
  return pathWithQuery(path, "notice" in outcome ? { notice: outcome.notice } : { error: outcome.error });
}

let logger: Logger | undefined;

function getDeletionLogger(): Pick<Logger, "error"> {
  logger ??= createLogger({ base: { component: "property-deletion" } });
  return logger;
}

const isCode = (error: unknown, code: string) => error instanceof AppError && error.code === code;
const errorCode = (error: unknown) => (error instanceof AppError ? error.code : "UNEXPECTED");

/**
 * Delete a photo, in any status (CTO call C18): `AssetService.requestDeletion`
 * marks it `DELETION_PENDING` and audits each request, so asking again answers
 * the same. An id longer than any this product makes is answered as gone
 * before the service is asked. A failure that is not a refusal is logged by
 * its error code alone.
 */
export async function deletePhoto(
  actorUserId: string,
  organizationId: string,
  assetId: string,
  log: Pick<Logger, "error"> = getDeletionLogger(),
): Promise<DeletionOutcome> {
  if (!isId(assetId) || !isId(organizationId)) return { error: "photo-gone" };
  try {
    await getPropertyServices().assets.requestDeletion(actorUserId, organizationId, assetId);
    return { notice: "photo-deleted" };
  } catch (error) {
    if (isCode(error, "FORBIDDEN")) return { error: "may-not-delete-photo" };
    if (isCode(error, "NOT_FOUND")) return { error: "photo-gone" };
    log.error("A photo could not be deleted", { code: errorCode(error) });
    return { error: "delete-photo-failed" };
  }
}

/**
 * Delete a Property: `PropertyService.remove` marks it `DELETED`, asks for
 * each of its photos' deletion and audits it once. A Property already deleted,
 * out of reach or another organization's is answered as gone, as the Property
 * page answers it, with no second audit entry. A failure that is not a refusal is logged by its error
 * code alone.
 */
export async function deleteProperty(
  actorUserId: string,
  organizationId: string,
  propertyId: string,
  log: Pick<Logger, "error"> = getDeletionLogger(),
): Promise<PropertyDeletionOutcome> {
  if (!isId(propertyId) || !isId(organizationId)) return "property-gone";
  try {
    await getPropertyServices().properties.remove(actorUserId, organizationId, propertyId);
    return "property-deleted";
  } catch (error) {
    if (isCode(error, "FORBIDDEN")) return { error: "may-not-delete-property" };
    if (isCode(error, "NOT_FOUND")) return "property-gone";
    log.error("A Property could not be deleted", { code: errorCode(error) });
    return { error: "delete-property-failed" };
  }
}
