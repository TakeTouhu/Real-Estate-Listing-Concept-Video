/**
 * The free-retry allowance (ADR-0052 Decision 5, ADR-0250).
 *
 * VTaVision absorbs a bounded number of its own failures per organization and
 * Unit period: the base plan's included users, Standard 3, Premium 10,
 * Enterprise 30. It is read from the plan the period froze, alone (ADR-0055;
 * ADR-0056 Decision 3), and never from bought seats, members or Units. It is
 * internal: no customer surface reads it.
 */

import { AppError } from "@app/shared";
import { createCustomerPlanCatalog, type CustomerPlanKey } from "../pricing/customer-plan-catalog";

/** The plan a Unit period froze, spelled as the schema's `EntitlementPlanKey`. */
export type EntitlementPlanKey = "STANDARD" | "PREMIUM" | "ENTERPRISE";

/** The schema's values, in its order; a test holds the two together. */
export const ENTITLEMENT_PLAN_KEYS: readonly EntitlementPlanKey[] = ["STANDARD", "PREMIUM", "ENTERPRISE"];

/** Total by its type, so a new plan key does not build until it is mapped. */
const CATALOG_PLAN: Readonly<Record<EntitlementPlanKey, CustomerPlanKey>> = {
  STANDARD: "standard",
  PREMIUM: "premium",
  ENTERPRISE: "enterprise",
};

export function isEntitlementPlanKey(value: unknown): value is EntitlementPlanKey {
  return typeof value === "string" && (ENTITLEMENT_PLAN_KEYS as readonly string[]).includes(value);
}

/**
 * The free retries an organization's Unit period allows: the catalog's
 * `includedUsers` for the period's plan. Anything else is refused, never
 * defaulted.
 */
export function serviceRetryAllowance(planKey: EntitlementPlanKey): number {
  const plan = isEntitlementPlanKey(planKey) ? createCustomerPlanCatalog().find(CATALOG_PLAN[planKey]) : undefined;
  if (plan === undefined) throw new AppError("INTERNAL_ERROR", "A Unit period's plan names no customer plan");
  return plan.includedUsers;
}
