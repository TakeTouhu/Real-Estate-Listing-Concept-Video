import { authorizeOrganization } from "../identity/authorization";
import type { IdentityServiceDeps } from "../identity/ports";
import type { Role } from "../identity/roles";
import type { SubscriptionRepository } from "../entitlement/subscription";
import type { StorageUsageReader } from "./ports";
import { planStorageCapBytes, storageStanding, type StorageStanding } from "./quota";

/**
 * The organization's storage usage figure, for the Units page (PT-5a,
 * ADR-0204). Read only: it writes nothing and audits nothing (Q13).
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
}
