import { describe, expect, it } from "vitest";
import {
  createCustomerPlanCatalog,
  type CustomerPlanCatalog,
  type CustomerPlanKey,
} from "../pricing/customer-plan-catalog";
import { yen, type Yen } from "../pricing/units";
import { billingCycleRevenueYen, createUnavailableBillingCycleRevenueReader } from "./revenue";

const bought = (price: number, cancelled = false) => ({ priceYenExTax: yen(price), cancelled });

/** A cycle's facts; no agreed monthly amount unless one is given. */
const cycle = (
  planKey: CustomerPlanKey,
  purchases: readonly ReturnType<typeof bought>[] = [],
  agreedMonthlyAmountYenExTax: Yen | null = null,
) => ({ planKey, agreedMonthlyAmountYenExTax, purchases });

describe("a billing cycle's revenue (ADR-0091)", () => {
  it("is the plan's monthly price, tax-exclusive, when nothing was bought", () => {
    expect(billingCycleRevenueYen(cycle("standard"))).toBe(49_800);
    expect(billingCycleRevenueYen(cycle("premium"))).toBe(119_800);
  });

  it("adds every Unit purchase approved on the period", () => {
    expect(billingCycleRevenueYen(cycle("standard", [bought(19_900), bought(19_900)]))).toBe(
      49_800 + 19_900 * 2,
    );
    expect(billingCycleRevenueYen(cycle("premium", [bought(35_900), bought(9_000)]))).toBe(
      119_800 + 35_900 + 9_000,
    );
  });

  it("counts a cancelled purchase as nothing, whatever its price", () => {
    expect(
      billingCycleRevenueYen(cycle("standard", [bought(19_900, true), bought(19_900)])),
    ).toBe(49_800 + 19_900);
    expect(billingCycleRevenueYen(cycle("premium", [bought(35_900, true)]))).toBe(119_800);
  });

  it("is the agreed monthly amount for Enterprise, plus its purchases (ADR-0093 Decision 2)", () => {
    expect(billingCycleRevenueYen(cycle("enterprise", [], yen(298_000)))).toBe(298_000);
    expect(
      billingCycleRevenueYen(cycle("enterprise", [bought(89_400), bought(89_400, true)], yen(250_000))),
    ).toBe(250_000 + 89_400);
    // The catalog's Enterprise price is a list price and is never read.
    const production = createCustomerPlanCatalog();
    const withoutEnterprise: CustomerPlanCatalog = {
      find: (key) => (key === "enterprise" ? undefined : production.find(key)),
      all: () => production.all().filter((plan) => plan.key !== "enterprise"),
    };
    expect(billingCycleRevenueYen(cycle("enterprise", [], yen(1)), withoutEnterprise)).toBe(1);
  });

  it("is unknown for Enterprise with no recorded amount, with or without purchases", () => {
    expect(billingCycleRevenueYen(cycle("enterprise"))).toBeNull();
    expect(billingCycleRevenueYen(cycle("enterprise", [bought(89_400)]))).toBeNull();
  });

  it("reads no agreed amount for Standard or Premium", () => {
    // The database refuses to store this (organization_subscriptions_agreed_amount_plan_check);
    // it is tested so the rule does not rely on that CHECK.
    expect(billingCycleRevenueYen(cycle("standard", [bought(19_900)], yen(1_000_000)))).toBe(49_800 + 19_900);
    expect(billingCycleRevenueYen(cycle("premium", [], yen(1_000_000)))).toBe(119_800);
  });

  it("is unknown for a plan the catalog does not hold", () => {
    const production = createCustomerPlanCatalog();
    const withoutPremium: CustomerPlanCatalog = {
      find: (key) => (key === "premium" ? undefined : production.find(key)),
      all: () => production.all().filter((plan) => plan.key !== "premium"),
    };
    expect(billingCycleRevenueYen(cycle("premium"), withoutPremium)).toBeNull();
    expect(billingCycleRevenueYen(cycle("standard"), withoutPremium)).toBe(49_800);
  });

  it("refuses a total past a safe integer rather than rounding it", () => {
    expect(() =>
      billingCycleRevenueYen(cycle("standard", [bought(Number.MAX_SAFE_INTEGER)])),
    ).toThrow();
    expect(() =>
      billingCycleRevenueYen(cycle("enterprise", [bought(1)], yen(Number.MAX_SAFE_INTEGER))),
    ).toThrow();
    expect(billingCycleRevenueYen(cycle("enterprise", [], yen(Number.MAX_SAFE_INTEGER)))).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });
});

describe("the reader that knows no revenue", () => {
  it("answers unknown for every cycle", async () => {
    const reader = createUnavailableBillingCycleRevenueReader();
    expect(await reader.revenueYen({ organizationId: "org_a", billingCycleKey: "2026-09" })).toBeNull();
  });
});
