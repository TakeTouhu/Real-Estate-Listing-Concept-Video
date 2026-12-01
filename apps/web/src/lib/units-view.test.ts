import { describe, expect, it } from "vitest";
import {
  CHANNEL_NAMES,
  PLAN_NAMES,
  QUALITY_NAMES,
  formatJst,
  formatStorageFigure,
  formatYenExTax,
} from "./units-view";

/** How the Units page words its facts (ADR-0066 Decision 3). */
describe("the Units page's wording", () => {
  it("writes an instant in Japan time, whatever the server's zone", () => {
    expect(formatJst(new Date("2026-10-16T00:00:00.000Z"))).toBe("16 Oct 2026, 09:00 JST");
    expect(formatJst(new Date("2026-12-31T15:00:00.000Z"))).toBe("1 Jan 2027, 00:00 JST");
  });

  it("labels every price as excluding tax", () => {
    expect(formatYenExTax(49_800)).toBe("¥49,800 excluding tax");
    expect(formatYenExTax(298_000)).toBe("¥298,000 excluding tax");
  });

  it("names plans, qualities and channels without any model or provider", () => {
    expect(PLAN_NAMES).toEqual({ standard: "Standard", premium: "Premium", enterprise: "Enterprise" });
    expect(QUALITY_NAMES).toEqual({ NORMAL: "Normal", HIGH_QUALITY: "HQ" });
    expect(CHANNEL_NAMES).toEqual({ SALES_ASSISTED: "Paid by invoice", SELF_SERVICE: "Paid by card" });
  });
});

/** The storage usage figure's text (PT-5a, ADR-0204): GB = 10^9 bytes (Q14), cut, never rounded up. */
const STANDARD = 50_000_000_000;

describe("the storage usage figure", () => {
  it.each([
    [0, STANDARD, "0.0 GB of 50 GB used (0%)"],
    [1, STANDARD, "0.0 GB of 50 GB used (0%)"],
    [99_999_999, STANDARD, "0.0 GB of 50 GB used (0%)"],
    [100_000_000, STANDARD, "0.1 GB of 50 GB used (0%)"],
    [499_999_999, STANDARD, "0.4 GB of 50 GB used (0%)"],
    [500_000_000, STANDARD, "0.5 GB of 50 GB used (1%)"],
    [41_234_567_890, STANDARD, "41.2 GB of 50 GB used (82%)"],
    [41_299_999_999, STANDARD, "41.2 GB of 50 GB used (82%)"],
    [39_999_999_999, STANDARD, "39.9 GB of 50 GB used (79%)"],
    [40_000_000_000, STANDARD, "40.0 GB of 50 GB used (80%)"],
    [49_999_999_999, STANDARD, "49.9 GB of 50 GB used (99%)"],
    [50_000_000_000, STANDARD, "50.0 GB of 50 GB used (100%)"],
    [51_300_000_000, STANDARD, "51.3 GB of 50 GB used (102%)"],
    [0, 200_000_000_000, "0.0 GB of 200 GB used (0%)"],
    [123_456_789_012, 500_000_000_000, "123.4 GB of 500 GB used (24%)"],
  ])("writes %i bytes of %i as %s", (used, cap, text) => {
    expect(formatStorageFigure(used, cap)).toBe(text);
  });

  it("writes a cap that is not whole GB to one decimal, cut", () => {
    expect(formatStorageFigure(0, 1_250_000_000)).toBe("0.0 GB of 1.2 GB used (0%)");
  });
});
