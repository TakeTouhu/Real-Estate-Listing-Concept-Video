import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AssetService, IMAGE_NOT_PROCESSED, ORIGINAL_NOT_DELETED, SEND_AGAIN_MESSAGE } from "@app/domain";
import {
  createPrismaIdentityRepositories,
  createPrismaPropertyRepositories,
  createStorageUsageReader,
} from "@app/database";
import { everyOrganizationHasAPlan, fakePasswordHasher, fakeTokenService, TestClock } from "@app/domain/testing";
import { LocalObjectStorage } from "@app/storage";

/**
 * Owner call 2(b) against PostgreSQL (PT-2d, ADR-0211): a photo whose image could not be processed is `FAILED` with
 * its original deleted, one the scanner could not check keeps it, neither counts, a failed delete still records
 * `FAILED`, and such a photo is completed only after a retry's new link has taken its file again.
 */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const ORG = "org_itest_failed_original";
const OWNER = "usr_itest_failed_original";
const PROPERTY = "prp_itest_failed_original";
const JPEG = new Uint8Array(2_048).fill(7);
JPEG.set([0xff, 0xd8, 0xff, 0xe0]);

const prisma = new PrismaClient();
const deps = {
  repos: createPrismaIdentityRepositories(prisma),
  clock: new TestClock(),
  ids: { generate: (p: string) => `${p}_itest_failed_${Math.random().toString(36).slice(2, 12)}` },
  passwords: fakePasswordHasher,
  tokens: fakeTokenService(),
};
const repos = createPrismaPropertyRepositories(prisma);
const usage = createStorageUsageReader(prisma);

/** The local store, whose delete can be made to fail. */
class Store extends LocalObjectStorage {
  failDelete = false;
  override deleteObject(key: string): Promise<void> {
    return this.failDelete ? Promise.reject(new Error("storage down")) : super.deleteObject(key);
  }
}
let storage: Store;
let logged: { message: string; fields: object }[];
let warned: { message: string; fields: object }[];
const fake = { scanFails: false, processFails: false };

function service(): AssetService {
  return new AssetService({
    identity: deps,
    ...repos,
    storage,
    scanner: { scan: () => Promise.resolve({ verdict: fake.scanFails ? "SCAN_FAILED" : "CLEAN" }) },
    images: {
      process: () =>
        fake.processFails
          ? Promise.reject(new Error("corrupt image"))
          : Promise.resolve({
              normalized: new Uint8Array([1, 2, 3, 4]),
              normalizedMimeType: "image/jpeg",
              thumbnail: new Uint8Array([5, 6]),
              thumbnailMimeType: "image/webp",
              width: 1600,
              height: 1200,
              perceptualHash: "0f0f0f0f0f0f0f0f",
            }),
    },
    clock: deps.clock,
    ids: deps.ids,
    subscriptions: everyOrganizationHasAPlan(),
    log: {
      warn: (message, fields) => warned.push({ message, fields }),
      error: (message, fields) => logged.push({ message, fields }),
    },
  });
}

async function cleanup(): Promise<void> {
  await prisma.mediaAsset.deleteMany({ where: { organizationId: ORG } });
  await prisma.property.deleteMany({ where: { organizationId: ORG } });
  await prisma.auditLog.deleteMany({ where: { organizationId: ORG } });
  await prisma.organization.deleteMany({ where: { id: ORG } });
  await prisma.user.deleteMany({ where: { id: OWNER } });
}

beforeEach(async () => {
  if (!HAS_DB) return;
  await cleanup();
  storage = new Store({ secret: "integration-storage-secret-1234" });
  logged = [];
  warned = [];
  Object.assign(fake, { scanFails: false, processFails: false });
  await prisma.user.create({ data: { id: OWNER, email: `${OWNER}@example.com`, name: OWNER } });
  await prisma.organization.create({ data: { id: ORG, name: ORG, slug: `slug-${ORG}` } });
  await prisma.membership.create({ data: { organizationId: ORG, userId: OWNER, role: "OWNER" } });
  await prisma.property.create({
    data: { id: PROPERTY, organizationId: ORG, name: "Listing", propertyType: "APARTMENT", createdBy: OWNER },
  });
});

afterAll(async () => {
  if (HAS_DB) await cleanup();
  await prisma.$disconnect();
});

/** A photo whose bytes are stored, completed once. */
async function completedOnce(assets: AssetService) {
  const { asset } = await assets.requestUpload(OWNER, {
    organizationId: ORG,
    propertyId: PROPERTY,
    originalFilename: "photo.jpg",
    declaredSizeBytes: JPEG.byteLength,
  });
  await storage.putObject(asset.storageKey, JPEG);
  return { key: asset.storageKey, ...(await assets.completeUpload(OWNER, ORG, asset.id)) };
}
const row = (id: string) => prisma.mediaAsset.findUniqueOrThrow({ where: { id } });
const failedEntry = async (id: string) =>
  (await prisma.auditLog.findFirstOrThrow({ where: { resourceId: id, action: "asset.failed" } })).metadata;

describe.skipIf(!HAS_DB)("a FAILED photo's original, in PostgreSQL (ADR-0211)", () => {
  it("is deleted when its image could not be processed, and counts nothing", async () => {
    fake.processFails = true;
    const { asset, key } = await completedOnce(service());
    expect([(await row(asset.id)).status, (await row(asset.id)).failureReason]).toEqual([
      "FAILED",
      "Image could not be processed",
    ]);
    expect([await storage.exists(key), await failedEntry(asset.id)]).toEqual([
      false,
      { reason: "Image could not be processed", originalDeleted: true },
    ]);
    expect([await usage.usageOf(ORG), logged]).toEqual([0, []]);
    // The one line an alert counts (ADR-0222): its code and the id, never the caught error's text.
    expect(warned).toEqual([
      { message: "A photo could not be processed", fields: { code: IMAGE_NOT_PROCESSED, assetId: asset.id } },
    ]);
  });

  it("is kept after a scanner outage, and counts nothing", async () => {
    fake.scanFails = true;
    const { asset, key } = await completedOnce(service());
    expect([(await row(asset.id)).status, await storage.exists(key)]).toEqual(["FAILED", true]);
    expect([await failedEntry(asset.id), await usage.usageOf(ORG)]).toEqual([
      { reason: "Malware scan could not be completed" },
      0,
    ]);
    expect(warned).toEqual([]);
  });

  it("whose delete fails stays, the photo still FAILED, logged by code and id with no key", async () => {
    fake.processFails = true;
    storage.failDelete = true;
    const { asset, key } = await completedOnce(service());
    expect([(await row(asset.id)).status, await storage.exists(key), await usage.usageOf(ORG)]).toEqual([
      "FAILED",
      true,
      0,
    ]);
    expect(logged).toEqual([
      {
        message: "A failed photo's original could not be deleted",
        fields: { code: ORIGINAL_NOT_DELETED, assetId: asset.id },
      },
    ]);
    expect(await failedEntry(asset.id)).toEqual({ reason: "Image could not be processed", originalDeleted: false });
  });

  it("is never read again: completion is refused until a retry's new link takes the file", async () => {
    const assets = service();
    fake.processFails = true;
    const { asset, key } = await completedOnce(assets);
    fake.processFails = false;
    const before = await row(asset.id);
    await expect(assets.completeUpload(OWNER, ORG, asset.id)).rejects.toMatchObject({ message: SEND_AGAIN_MESSAGE });
    expect(await row(asset.id)).toEqual(before);
    expect((await assets.retryUpload(OWNER, ORG, asset.id)).asset.status).toBe("PENDING_UPLOAD");
    expect([(await row(asset.id)).status, await usage.usageOf(ORG)]).toEqual(["PENDING_UPLOAD", JPEG.byteLength]);
    await storage.putObject(key, JPEG);
    expect((await assets.completeUpload(OWNER, ORG, asset.id)).asset.status).toBe("READY");
  });
});
