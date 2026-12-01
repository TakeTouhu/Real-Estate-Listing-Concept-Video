import { authorizeOrganization } from "../identity/authorization";
import type { IdentityServiceDeps } from "../identity/ports";
import type { Permission, Role } from "../identity/roles";
import type { SubscriptionRepository } from "../entitlement/subscription";
import type { StorageUsageReader } from "./ports";
import { planStorageCapBytes, storageStanding, type StorageStanding } from "./quota";

/**
 * The organization's storage usage figure, for the Units page (PT-5a,
 * ADR-0204), and its notices, for the dashboard and the Property page
 * (PT-5c). Read only: it writes nothing and audits nothing (Q13).
 */

/**
 * Who sees the figure: an organization's `OWNER`s, `ADMIN`s and `BILLING`
 * members, by role (Q10; CTO call C15), as `mayChangeMfaRequirement` decides.
 * Not `billing.view`, which any member can be granted.
 */
export function maySeeStorageFigure(role: Role): boolean {
  return role === "OWNER" || role === "ADMIN" || role === "BILLING";
}

export type StorageStandingView =
  /** The member's role does not see the figure. Nothing was read. */
  | { readonly kind: "HIDDEN" }
  /** No subscription row: no plan, so no cap (CTO call C1). */
  | { readonly kind: "NO_PLAN" }
  | {
      readonly kind: "STANDING";
      readonly standing: StorageStanding;
      /** The uploads' and the start's own usage, in bytes. */
      readonly usedBytes: number;
      /** The plan's cap, from the catalog. */
      readonly capBytes: number;
    };

/** The notice a member is shown (PT-5c, ADR-0204 Decision 5): the level reached, never a figure. */
export type StorageNotice = Exclude<StorageStanding, "UNDER">;

/** Why the upload panel is blocked: the refusals the server makes on its own (ADR-0194, ADR-0200). */
export type UploadBlocked = "NO_PLAN" | "STORAGE_FULL";

export interface StorageNoticeView {
  readonly notice: StorageNotice | null;
  /** Only for a member who holds `asset.upload`. */
  readonly uploadBlocked: UploadBlocked | null;
}

/**
 * Who is shown a level: an `OWNER` or `ADMIN`, by role, every level (ADR-0053 Decision 4; CTO call C16); a holder of
 * `asset.upload` 90% (Q10) and Full (CTO call C14). Anyone else, nothing.
 */
export function storageNoticeFor(
  standing: StorageStanding,
  role: Role,
  permissions: readonly Permission[],
): StorageNotice | null {
  const warned = warnedByRole(role);
  if (standing === "UNDER" || (standing === "WARN_80" && !warned)) return null;
  return warned || permissions.includes("asset.upload") ? standing : null;
}

/** By role, as `mayChangeMfaRequirement` decides: no grant makes a member an `OWNER` or `ADMIN`. */
function warnedByRole(role: Role): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export interface StorageStandingDeps {
  readonly identity: IdentityServiceDeps;
  readonly subscriptions: Pick<SubscriptionRepository, "findByOrganization">;
  /** Read without the organization's lock, as the video start reads it (CTO call C3). */
  readonly usage: StorageUsageReader;
}

export class StorageStandingService {
  constructor(private readonly deps: StorageStandingDeps) {}

  /**
   * The figure, for a member whose role sees it. A plan counts from its row,
   * started or not, as it does for uploads (Q1, CTO call C1).
   *
   * @throws AppError FORBIDDEN for a user who is not a member.
   */
  async standing(actorUserId: string, organizationId: string): Promise<StorageStandingView> {
    const auth = await authorizeOrganization(this.deps.identity, actorUserId, organizationId);
    if (!maySeeStorageFigure(auth.role)) return { kind: "HIDDEN" };
    const subscription = await this.deps.subscriptions.findByOrganization(organizationId);
    if (subscription === null) return { kind: "NO_PLAN" };
    const capBytes = planStorageCapBytes(subscription.planKey);
    const usedBytes = await this.deps.usage.usageOf(organizationId);
    return { kind: "STANDING", standing: storageStanding(usedBytes, capBytes), usedBytes, capBytes };
  }

  /**
   * The member's storage notice, and whether its uploads would be refused, computed on each call (Q9). Usage is read
   * only for a member some notice reaches, and only with a plan. `STORAGE_FULL` means any file is refused: usage at
   * or above the cap, where the server admits nothing (Q3).
   *
   * @throws AppError FORBIDDEN for a user who is not a member.
   */
  async notice(actorUserId: string, organizationId: string): Promise<StorageNoticeView> {
    const auth = await authorizeOrganization(this.deps.identity, actorUserId, organizationId);
    const uploads = auth.permissions.includes("asset.upload");
    if (!warnedByRole(auth.role) && !uploads) return { notice: null, uploadBlocked: null };
    const subscription = await this.deps.subscriptions.findByOrganization(organizationId);
    if (subscription === null) return { notice: null, uploadBlocked: uploads ? "NO_PLAN" : null };
    const capBytes = planStorageCapBytes(subscription.planKey);
    const standing = storageStanding(await this.deps.usage.usageOf(organizationId), capBytes);
    return {
      notice: storageNoticeFor(standing, auth.role, auth.permissions),
      uploadBlocked: uploads && standing === "FULL" ? "STORAGE_FULL" : null,
    };
  }
}
