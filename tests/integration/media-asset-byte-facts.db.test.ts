import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaPropertyRepositories } from "@app/database";
import type { MediaAsset } from "@app/domain";

/**
 * The sizes a photo keeps (PT-2a, ADR-0195, migration 36), against live PostgreSQL: the three columns round-trip
 * through the repository, the declared size is written only when the row is made, and each column's CHECK refuses
 * a size that is not above 0 while accepting NULL, which every row from before keeps (Q12).
 */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const ORG = "org_itest_bytes";
const PROP = "prp_itest_bytes";
const ASSET = "ast_itest_bytes";

const prisma = new PrismaClient();
const { assets } = createPrismaPropertyRepositories(prisma);

const pending = (declaredSizeBytes: number | null): Omit<MediaAsset, "createdAt" | "updatedAt"> => ({
  id: ASSET,
  organizationId: ORG,
  propertyId: PROP,
  storageKey: `org/${ORG}/p/${ASSET}/original.bin`,
  originalFilename: "seed.jpg",
  mimeType: null,
  sizeBytes: null,
  declaredSizeBytes,
  originalSizeBytes: null,
  thumbnailSizeBytes: null,
  width: null,
  height: null,
  sha256: null,
  perceptualHash: null,
  status: "PENDING_UPLOAD",
  failureReason: null,
  thumbnailKey: null,
  createdBy: "usr_itest_bytes",
  deletionRequestedAt: null,
  retentionExpiresAt: null,
});
const sizes = (asset: MediaAsset | null) => [
  asset?.declaredSizeBytes,
  asset?.originalSizeBytes,
  asset?.sizeBytes,
  asset?.thumbnailSizeBytes,
];

async function cleanup(): Promise<void> {
  await prisma.mediaAsset.deleteMany({ where: { organizationId: ORG } });
  await prisma.property.deleteMany({ where: { organizationId: ORG } });
  await prisma.organization.deleteMany({ where: { id: ORG } });
}

beforeEach(async () => {
  if (!HAS_DB) return;
  await cleanup();
  await prisma.organization.create({ data: { id: ORG, name: ORG, slug: ORG } });
  await prisma.property.create({
    data: { id: PROP, organizationId: ORG, name: "Fixture", propertyType: "APARTMENT", createdBy: "usr_itest_bytes" },
  });
});

afterAll(async () => {
  if (HAS_DB) await cleanup();
  await prisma.$disconnect();
});

describe.skipIf(!HAS_DB)("the sizes a photo keeps, in PostgreSQL", () => {
  it("round-trips the declared, original and thumbnail sizes beside sizeBytes", async () => {
    expect(sizes(await assets.create(pending(3000)))).toEqual([3000, null, null, null]);
    const created = (await assets.findById(ORG, ASSET))!;
    const uploaded = await assets.updateIfCurrent(
      { ...created, status: "UPLOADED", sizeBytes: 2048, originalSizeBytes: 2048 },
      "PENDING_UPLOAD",
    );
    expect(sizes(uploaded)).toEqual([3000, 2048, 2048, null]);
    const ready = await assets.updateIfCurrent(
      { ...uploaded!, status: "READY", sizeBytes: 4096, thumbnailSizeBytes: 512 },
      "UPLOADED",
    );
    expect(sizes(ready)).toEqual([3000, 2048, 4096, 512]);
    expect(sizes(await assets.findById(ORG, ASSET))).toEqual([3000, 2048, 4096, 512]);
  });

  it("writes the declared size only when the row is made", async () => {
    await assets.create(pending(3000));
    const created = (await assets.findById(ORG, ASSET))!;
    const moved = await assets.updateIfCurrent(
      { ...created, declaredSizeBytes: 1, status: "UPLOADED" },
      "PENDING_UPLOAD",
    );
    expect([moved?.status, moved?.declaredSizeBytes]).toEqual(["UPLOADED", 3000]);
  });

  it("keeps NULL in all three, as every row from before does", async () => {
    expect(sizes(await assets.create(pending(null)))).toEqual([null, null, null, null]);
  });

  it.each([
    ["declaredSizeBytes", "media_assets_declared_size_check"],
    ["originalSizeBytes", "media_assets_original_size_check"],
    ["thumbnailSizeBytes", "media_assets_thumbnail_size_check"],
  ] as const)("refuses %s of 0 or below by its CHECK", async (column, constraint) => {
    await assets.create(pending(null));
    for (const size of [0, -1]) {
      await expect(
        prisma.mediaAsset.update({ where: { id: ASSET }, data: { [column]: size } }),
      ).rejects.toThrow(constraint);
    }
    await prisma.mediaAsset.update({ where: { id: ASSET }, data: { [column]: 1 } });
    expect((await prisma.mediaAsset.findUnique({ where: { id: ASSET } }))?.[column]).toBe(1);
  });
});

/** The storage `PUT` finds the photo its link names, and its declared size, by the key alone (ADR-0197). */
describe.skipIf(!HAS_DB)("a photo found by its storage key, in PostgreSQL", () => {
  it("is found with its declared size within its organization, and never from another", async () => {
    const created = await assets.create(pending(3000));
    const found = await assets.findByStorageKey(ORG, created.storageKey);
    expect([found?.id, found?.status, found?.declaredSizeBytes]).toEqual([ASSET, "PENDING_UPLOAD", 3000]);
    expect(await assets.findByStorageKey("org_itest_elsewhere", created.storageKey)).toBeNull();
    expect(await assets.findByStorageKey(ORG, `${created.storageKey}.x`)).toBeNull();
  });
});
