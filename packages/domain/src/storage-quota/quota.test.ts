import { AppError } from "@app/shared";
import { describe, expect, it } from "vitest";
import type { MediaAsset } from "../property/types";
import { admitsUpload, countedPhotoBytes, planStorageCapBytes, storageStanding, storageUsageFromSum } from "./quota";

/** ADR-0198 against Standard's cap: 50 GB, 1 GB = 10^9 bytes (Q14). */
const CAP = 50_000_000_000;

describe("an organization's storage standing", () => {
  it.each([
    [0, "UNDER"],
    [39_995_000_000, "UNDER"], // 79.99%
    [39_999_999_999, "UNDER"], // one byte below 80%
    [40_000_000_000, "WARN_80"], // 80%: at or above (CTO call C4)
    [44_995_000_000, "WARN_80"], // 89.99%
    [44_999_999_999, "WARN_80"],
    [45_000_000_000, "WARN_90"], // 90%
    [49_995_000_000, "WARN_90"], // 99.99%
    [49_999_999_999, "WARN_90"],
    [50_000_000_000, "FULL"], // 100%
    [50_000_000_001, "FULL"], // past the cap, by work already admitted (Q16)
  ] as const)("%i bytes of 50 GB is %s", (usage, standing) => {
    expect(storageStanding(usage, CAP)).toBe(standing);
  });

  it("compares in integers where a percentage of a small cap is not one", () => {
    // 80% of 7 bytes is 5.6: 5 is below it, 6 at or above.
    expect([5, 6].map((usage) => storageStanding(usage, 7))).toEqual(["UNDER", "WARN_80"]);
  });

  it.each([
    [-1, CAP],
    [1.5, CAP],
    [Number.MAX_SAFE_INTEGER + 1, CAP],
    [Number.NaN, CAP],
    [0, 0],
    [0, -1],
    [0, 2.5],
  ])("fails closed on usage %s or cap %s", (usage, cap) => {
    expect(() => storageStanding(usage, cap)).toThrow(AppError);
  });
});

describe("a plan's cap", () => {
  it("is the catalog's, which the uploads and the video start share (ADR-0203)", () => {
    expect(planStorageCapBytes("standard")).toBe(CAP);
    expect(planStorageCapBytes("premium")).toBe(200_000_000_000);
    expect(planStorageCapBytes("enterprise")).toBe(500_000_000_000);
  });
});

describe("whether an upload fits", () => {
  it.each([
    [49_000_000_000, 1_000_000_000, true], // exactly to the cap
    [49_000_000_001, 1_000_000_000, false], // one byte over (Q3)
    [0, 1, true],
    [CAP, 1, false],
  ] as const)("usage %i plus %i bytes: %s", (usage, declared, fits) => {
    expect(admitsUpload(usage, declared, CAP)).toBe(fits);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("fails closed on a declared size of %s", (declared) => {
    expect(() => admitsUpload(0, declared, CAP)).toThrow(AppError);
  });
});

describe("the database's sum as a domain number", () => {
  it("keeps every safe integer and fails closed on anything else", () => {
    expect(storageUsageFromSum(0n)).toBe(0);
    expect(storageUsageFromSum(500_000_000_000n)).toBe(500_000_000_000);
    expect(storageUsageFromSum(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => storageUsageFromSum(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow(AppError);
    expect(() => storageUsageFromSum(-1n)).toThrow(AppError);
  });
});

describe("what one photo counts", () => {
  const photo = (status: MediaAsset["status"], thumbnailKey: string | null = null) => ({
    status,
    thumbnailKey,
    deletionRequestedAt: null,
    declaredSizeBytes: 1_000,
    originalSizeBytes: 900,
    sizeBytes: 300,
    thumbnailSizeBytes: 20,
  });

  it.each([
    ["READY", "t", 1_220],
    ["REJECTED", "t", 1_220], // rejected in analysis review, until Owner call 2(a)
    ["REJECTED", null, 0], // refused at upload (Q7, Q17)
    ["PENDING_UPLOAD", null, 1_000],
    ["UPLOADED", null, 1_000],
    ["SCANNING", null, 1_000],
    ["PROCESSING", null, 1_000],
    ["QUARANTINED", null, 0],
    ["FAILED", null, 0], // until Owner call 2(b)
    ["DELETION_PENDING", "t", 0],
    ["DELETED", "t", 0],
  ] as const)("%s (thumbnail key %s) counts %i", (status, key, counted) => {
    expect(countedPhotoBytes(photo(status, key), "ACTIVE")).toBe(counted);
    expect(countedPhotoBytes(photo(status, key), "ARCHIVED")).toBe(counted);
  });

  it("counts nothing once deletion is asked or the Property is deleted (Q6), and NULL as 0 (Q12)", () => {
    expect(countedPhotoBytes({ ...photo("READY", "t"), deletionRequestedAt: new Date(0) }, "ACTIVE")).toBe(0);
    expect(countedPhotoBytes(photo("READY", "t"), "DELETED")).toBe(0);
    const before = { ...photo("READY", "t"), originalSizeBytes: null, thumbnailSizeBytes: null };
    expect(countedPhotoBytes(before, "ACTIVE")).toBe(300);
    expect(countedPhotoBytes({ ...photo("PENDING_UPLOAD"), declaredSizeBytes: null }, "ACTIVE")).toBe(0);
  });
});
