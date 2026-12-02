/**
 * A billing cycle's revenue, read from its entitlement period (GS-5b,
 * ADR-0091).
 *
 * The rule is the domain's `billingCycleRevenueYen`: the plan the period was
 * opened on, its monthly price, and the period's Unit purchases with whether
 * each was cancelled. For an Enterprise period, the agreed monthly amount
 * recorded on its organization's subscription (ADR-0208, PT-9d2), or none.
 * This reads those facts and nothing else: no seat, no storage block, no
 * invoice.
 *
 * One statement, so the period, its purchases and their cancellations are one
 * snapshot. The paid-submission gate runs it on its own transaction while
 * holding the cycle's cost-admission lock, which a purchase's block grant and a
 * cancellation also take, so neither can commit between this read and the
 * decision it feeds.
 */

import type { Prisma } from "@prisma/client";
import { billingCycleRevenueYen, yen, type CustomerPlanKey, type Yen } from "@app/domain";

const PLAN_KEY_FROM_ROW: Readonly<Record<string, CustomerPlanKey>> = {
  STANDARD: "standard",
  PREMIUM: "premium",
  ENTERPRISE: "enterprise",
};

interface RevenueRow {
  readonly planKey: string;
  /** `null` when the organization has no subscription, or its subscription records none. */
  readonly agreedMonthlyAmountYenExTax: number | null;
  /** `null` on the one row of a period with no purchase. */
  readonly priceYenExTax: number | null;
  readonly cancelled: boolean;
}

/** `null` when the organization has no period for the cycle, or its plan's revenue is unknown. */
export async function readBillingCycleRevenueWithin(
  db: Prisma.TransactionClient,
  input: { readonly organizationId: string; readonly billingCycleKey: string },
): Promise<Yen | null> {
  const rows = await db.$queryRaw<RevenueRow[]>`
    SELECT p."planKey"::text AS "planKey",
           s."agreedMonthlyAmountYenExTax" AS "agreedMonthlyAmountYenExTax",
           u."priceYenExTax" AS "priceYenExTax",
           (c."purchaseId" IS NOT NULL) AS "cancelled"
      FROM "unit_entitlement_periods" p
      -- At most one subscription per organization, so the rows stay one per purchase.
      LEFT JOIN "organization_subscriptions" s
        ON s."organizationId" = p."organizationId"
      LEFT JOIN "unit_purchases" u
        ON u."entitlementPeriodId" = p."id" AND u."organizationId" = p."organizationId"
      LEFT JOIN "unit_purchase_cancellations" c
        ON c."purchaseId" = u."id" AND c."organizationId" = u."organizationId"
     WHERE p."organizationId" = ${input.organizationId}
       AND p."billingCycleKey" = ${input.billingCycleKey}
  `;
  const first = rows[0];
  // No period for this organization and cycle: nothing is known.
  if (first === undefined) return null;
  const planKey = PLAN_KEY_FROM_ROW[first.planKey];
  if (planKey === undefined) return null;
  const purchases = rows.flatMap((row) =>
    row.priceYenExTax === null ? [] : [{ priceYenExTax: yen(row.priceYenExTax), cancelled: row.cancelled }],
  );
  const amount = first.agreedMonthlyAmountYenExTax;
  return billingCycleRevenueYen({
    planKey,
    agreedMonthlyAmountYenExTax: amount === null ? null : yen(amount),
    purchases,
  });
}
