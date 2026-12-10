import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCustomerPlanCatalog } from "../pricing/customer-plan-catalog";
import {
  ENTITLEMENT_PLAN_KEYS,
  isEntitlementPlanKey,
  serviceRetryAllowance,
  type EntitlementPlanKey,
} from "./allowance";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");

function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

describe("the free-retry allowance (ADR-0052 Decision 5)", () => {
  it("is 3, 10 and 30 from the period's plan alone", () => {
    expect(ENTITLEMENT_PLAN_KEYS.map((key) => [key, serviceRetryAllowance(key)])).toEqual([
      ["STANDARD", 3],
      ["PREMIUM", 10],
      ["ENTERPRISE", 30],
    ]);
  });

  it("is the catalog's included users for each plan", () => {
    const users = createCustomerPlanCatalog().all().map((plan) => plan.includedUsers);
    expect(ENTITLEMENT_PLAN_KEYS.map(serviceRetryAllowance)).toEqual(users);
  });

  it("maps every value of the schema's EntitlementPlanKey, in its order", () => {
    const schema = readFileSync(join(REPO_ROOT, "packages", "database", "prisma", "schema.prisma"), "utf8");
    const body = /enum EntitlementPlanKey \{([^}]*)\}/.exec(schema)?.[1] ?? "";
    expect(body.split(/\s+/).filter(Boolean)).toEqual([...ENTITLEMENT_PLAN_KEYS]);
  });

  it("refuses a key it does not map, the catalog's spelling included, rather than defaulting", () => {
    for (const key of ["standard", "Premium", "", "FREE"]) {
      expect(isEntitlementPlanKey(key)).toBe(false);
      expect(() => serviceRetryAllowance(key as EntitlementPlanKey)).toThrow(/names no customer plan/);
    }
    expect(isEntitlementPlanKey(3)).toBe(false);
  });

  it("never reads seats, members, invitations or the subscription", () => {
    const dir = __dirname;
    const sources = readdirSync(dir).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      const text = code(readFileSync(join(dir, name), "utf8"));
      expect(text, name).not.toMatch(/seat|member|invitation|subscription|\.\.\/team|\.\.\/identity/i);
    }
  });
});
