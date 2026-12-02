import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Whether this process sells additional Units (PT-9e, ADR-0210): closed in
 * production, given or ambient, and the purchase service the web app builds
 * is handed that answer.
 */
const env = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const built = vi.hoisted(() => ({ sales: [] as unknown[] }));

vi.mock("./env", () => ({ getServerEnv: () => env.value }));
vi.mock("./identity", () => ({ getIdentityServices: () => ({ deps: {} }) }));
vi.mock("@app/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@app/database")>()),
  getPrismaClient: () => ({}),
}));
vi.mock("@app/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@app/domain")>();
  class RecordedPurchases extends actual.UnitPurchaseService {
    constructor(deps: ConstructorParameters<typeof actual.UnitPurchaseService>[0]) {
      super(deps);
      built.sales.push(deps.sales);
    }
  }
  return { ...actual, UnitPurchaseService: RecordedPurchases };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("whether additional Units are sold", () => {
  it("is open outside production", async () => {
    const { unitPurchaseSales } = await import("./unit-purchase-sales");
    vi.stubEnv("NODE_ENV", "test");
    for (const NODE_ENV of ["development", "test"] as const) expect(unitPurchaseSales({ NODE_ENV })).toBe("OPEN");
  });

  it("is closed in production, configured or ambient: neither vouches for the other", async () => {
    const { unitPurchaseSales } = await import("./unit-purchase-sales");
    vi.stubEnv("NODE_ENV", "test");
    expect(unitPurchaseSales({ NODE_ENV: "production" })).toBe("CLOSED");
    vi.stubEnv("NODE_ENV", "production");
    expect(unitPurchaseSales({ NODE_ENV: "development" })).toBe("CLOSED");
  });

  it("is what the web app's purchase service is built with", async () => {
    for (const NODE_ENV of ["production", "development"] as const) {
      vi.resetModules();
      env.value = { NODE_ENV };
      const { getUnitPurchaseService } = await import("./unit-purchases");
      getUnitPurchaseService();
    }
    expect(built.sales).toEqual(["CLOSED", "OPEN"]);
  });
});
