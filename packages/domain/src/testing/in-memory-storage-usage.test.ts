import { describe, expect, it } from "vitest";
import type { MediaAsset, Property, PropertyStatus } from "../property/types";
import { TestClock } from "./in-memory";
import { InMemoryMediaAssetRepository } from "./in-memory-property";
import { InMemoryStorageUsageReader } from "./in-memory-storage-usage";

const statuses = new Map<string, PropertyStatus>([
  ["prp_a", "ACTIVE"],
  ["prp_gone", "DELETED"],
  ["prp_b", "ACTIVE"],
]);
const properties = {
  findById: (organizationId: string, id: string): Promise<Property | null> => {
    const status = statuses.get(id);
    const owner = id === "prp_b" ? "org_b" : "org_a";
    if (status === undefined || owner !== organizationId) return Promise.resolve(null);
    const at = new Date(0);
    return Promise.resolve({
      id,
      organizationId,
      name: id,
      propertyType: "OTHER",
      addressMasked: null,
      description: null,
      status,
      createdBy: "usr",
      responsibleUserId: null,
      groupId: null,
      createdAt: at,
      updatedAt: at,
    });
  },
};

function ready(id: string, organizationId: string, propertyId: string): Omit<MediaAsset, "createdAt" | "updatedAt"> {
  return {
    id,
    organizationId,
    propertyId,
    storageKey: `k/${id}`,
    originalFilename: "a.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 300,
    declaredSizeBytes: 1_000,
    originalSizeBytes: 900,
    thumbnailSizeBytes: 20,
    width: 1,
    height: 1,
    sha256: null,
    perceptualHash: null,
    status: "READY",
    failureReason: null,
    thumbnailKey: `t/${id}`,
    createdBy: "usr",
    deletionRequestedAt: null,
    retentionExpiresAt: null,
  };
}

describe("the in-memory storage usage reader", () => {
  it("sums one organization's photos and current videos, skipping a deleted Property's", async () => {
    const assets = new InMemoryMediaAssetRepository(new TestClock());
    await assets.create(ready("ast_1", "org_a", "prp_a"));
    await assets.create(ready("ast_gone", "org_a", "prp_gone"));
    await assets.create(ready("ast_b", "org_b", "prp_b"));
    const reader = new InMemoryStorageUsageReader(assets, properties);
    reader.currentVideos.set("vpr_a", { organizationId: "org_a", propertyId: "prp_a", sizeBytes: 5_000 });
    reader.currentVideos.set("vpr_gone", { organizationId: "org_a", propertyId: "prp_gone", sizeBytes: 7_000 });
    reader.currentVideos.set("vpr_b", { organizationId: "org_b", propertyId: "prp_b", sizeBytes: 11_000 });

    expect(await reader.usageOf("org_a")).toBe(1_220 + 5_000);
    expect(await reader.usageOf("org_b")).toBe(1_220 + 11_000);
    expect(await reader.usageOf("org_none")).toBe(0);
  });

  it("counts a row filed under another organization than its Property's for neither organization", async () => {
    const assets = new InMemoryMediaAssetRepository(new TestClock());
    await assets.create(ready("ast_misfiled", "org_b", "prp_a"));
    const reader = new InMemoryStorageUsageReader(assets, properties);
    reader.currentVideos.set("vpr_misfiled", { organizationId: "org_b", propertyId: "prp_a", sizeBytes: 5_000 });

    expect(await reader.usageOf("org_a")).toBe(0);
    expect(await reader.usageOf("org_b")).toBe(0);
  });
});
