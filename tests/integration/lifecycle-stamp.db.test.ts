import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AssetService, SCAN_NOT_COMPLETED_REASON, type MediaAsset, type ScanVerdict } from "@app/domain";
import { createPrismaIdentityRepositories, createPrismaPropertyRepositories } from "@app/database";
import { everyOrganizationHasAPlan, fakePasswordHasher, fakeTokenService, TestClock } from "@app/domain/testing";
import { LocalObjectStorage } from "@app/storage";

/**
 * ADR-0231 against PostgreSQL: a lifecycle write matches the row's `updatedAt` as well as its status, so a request
 * still running on an old snapshot loses once another attempt has written the row, even at the same status. The
 * row ended `FAILED` by hand here stands in for an abandonment, which nothing writes yet (PT-12a2).
 */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const ORG = "org_itest_lifecycle_stamp";
const OWNER = "usr_itest_lifecycle_stamp";
const PROPERTY = "prp_itest_lifecycle_stamp";
const LOST = "This asset changed or deletion was requested while the operation was in progress";
const CAP = 10 ** 9;
const jpeg = (fill: number) => {
  const bytes = new Uint8Array(2_048).fill(fill);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
};

const prisma = new PrismaClient();
const deps = {
  repos: createPrismaIdentityRepositories(prisma),
  clock: new TestClock(),
  ids: { generate: (p: string) => `${p}_itest_stamp_${Math.random().toString(36).slice(2, 12)}` },
  passwords: fakePasswordHasher,
  tokens: fakeTokenService(),
};
const repos = createPrismaPropertyRepositories(prisma);
let storage: LocalObjectStorage;

/** One scan, held until the test answers it, so two attempts' scans interleave as the test orders them. */
function heldScan() {
  let reach = () => {};
  let answer: (verdict: ScanVerdict) => void = () => {};
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const verdict = new Promise<ScanVerdict>((resolve) => (answer = resolve));
  return { reached, verdict, reach: () => reach(), answer: (v: ScanVerdict) => answer(v) };
}
let held: ReturnType<typeof heldScan>[] = [];

function service(): AssetService {
  return new AssetService({
    identity: deps,
    ...repos,
    storage,
    scanner: {
      scan: async () => {
        const scan = held.shift();
        if (!scan) throw new Error("no scan expected");
        scan.reach();
        return { verdict: await scan.verdict };
      },
    },
    images: { process: () => Promise.reject(new Error("not reached in these tests")) },
    clock: deps.clock,
    ids: deps.ids,
    subscriptions: everyOrganizationHasAPlan(),
    log: { warn: () => undefined, error: () => undefined },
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
  storage = new LocalObjectStorage({ secret: "integration-storage-secret-1234" });
  held = [];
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

const row = (id: string) => prisma.mediaAsset.findUniqueOrThrow({ where: { id } });

/** A row at `status` last written 15 minutes ago, as an earlier attempt left it. */
async function earlier(status: MediaAsset["status"]): Promise<MediaAsset> {
  const id = deps.ids.generate("ast");
  const key = `org/${ORG}/properties/${PROPERTY}/assets/${id}/original.bin`;
  const updatedAt = new Date(Date.now() - 900_000);
  const data = { id, organizationId: ORG, propertyId: PROPERTY, storageKey: key, originalFilename: "a.jpg" };
  const made = await prisma.mediaAsset.create({
    data: { ...data, declaredSizeBytes: 2_048, status, createdBy: OWNER, updatedAt },
  });
  expect(made.updatedAt).toEqual(updatedAt);
  return (await repos.assets.findById(ORG, id))!;
}

/** The row written again at its own status, as a newer attempt would: `old`'s stamp is then stale. */
async function rewritten(old: MediaAsset): Promise<MediaAsset> {
  const now = await repos.assets.updateIfCurrent(old, old.status, old.updatedAt);
  expect(now?.updatedAt.getTime()).toBeGreaterThan(old.updatedAt.getTime());
  return now!;
}

describe.skipIf(!HAS_DB)("a lifecycle write with a stale stamp loses in PostgreSQL (ADR-0231)", () => {
  it("in updateIfCurrent, writing nothing, while the current stamp wins", async () => {
    const old = await earlier("SCANNING");
    const now = await rewritten(old);
    const next = { ...old, status: "PROCESSING" as const };
    expect(await repos.assets.updateIfCurrent(next, "SCANNING", old.updatedAt)).toBeNull();
    expect(await row(old.id)).toMatchObject({ status: "SCANNING", updatedAt: now.updatedAt });
    expect(await repos.assets.updateIfCurrent(next, "SCANNING", now.updatedAt)).toMatchObject({ status: "PROCESSING" });
  });

  it("in updateIfCurrentWithinCap, answered as lost before any sum, while the current stamp wins", async () => {
    const old = await earlier("FAILED");
    const now = await rewritten(old);
    const next = { ...old, status: "PENDING_UPLOAD" as const };
    expect(await repos.assets.updateIfCurrentWithinCap(next, "FAILED", old.updatedAt, 2_048, 0)).toBeNull();
    expect((await row(old.id)).status).toBe("FAILED");
    const won = await repos.assets.updateIfCurrentWithinCap(next, "FAILED", now.updatedAt, 2_048, CAP);
    expect(won).toMatchObject({ status: "PENDING_UPLOAD" });
  });

  it("in readyWithinCap, answered as lost before any sum, while the current stamp wins", async () => {
    const old = await earlier("PROCESSING");
    const now = await rewritten(old);
    const sizes = { originalSizeBytes: 2_048, sizeBytes: 4, thumbnailSizeBytes: 2, thumbnailKey: "t" };
    const ready = { ...old, ...sizes, status: "READY" as const };
    expect(await repos.assets.readyWithinCap(ready, old.updatedAt, 0)).toBeNull();
    expect((await row(old.id)).status).toBe("PROCESSING");
    expect(await repos.assets.readyWithinCap(ready, now.updatedAt, CAP)).toMatchObject({ status: "READY" });
  });
});

describe.skipIf(!HAS_DB)("an old upload still scanning, after its photo was tried again (ADR-0231)", () => {
  it.each([
    ["Complete", "CLEAN"],
    ["Complete", "INFECTED"],
    ["Retry, then new bytes", "CLEAN"],
    ["Retry, then new bytes", "INFECTED"],
  ] as const)("revived by %s, the old scan ending %s: the old loses, the new quarantines and deletes", async (
    revival,
    oldVerdict,
  ) => {
    const assets = service();
    const [oldScan, newScan] = [heldScan(), heldScan()];
    held = [oldScan, newScan];
    const { asset } = await assets.requestUpload(OWNER, {
      organizationId: ORG,
      propertyId: PROPERTY,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2_048,
    });
    await storage.putObject(asset.storageKey, jpeg(7));
    const old = assets.completeUpload(OWNER, ORG, asset.id);
    old.catch(() => undefined);
    await oldScan.reached;
    const oldStamp = (await row(asset.id)).updatedAt;
    // The stand-in for an abandonment: FAILED, original kept, as a scanner outage leaves it (ADR-0211).
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "FAILED", failureReason: SCAN_NOT_COMPLETED_REASON },
    });
    if (revival !== "Complete") {
      expect((await assets.retryUpload(OWNER, ORG, asset.id)).asset.status).toBe("PENDING_UPLOAD");
      await storage.putObject(asset.storageKey, jpeg(9));
    }
    const next = assets.completeUpload(OWNER, ORG, asset.id);
    await newScan.reached;
    // The premise: the new attempt has written the same status under a stamp of its own.
    expect(await row(asset.id)).toMatchObject({ status: "SCANNING" });
    expect((await row(asset.id)).updatedAt).not.toEqual(oldStamp);

    oldScan.answer(oldVerdict);
    await expect(old).rejects.toMatchObject({ code: "VALIDATION_FAILED", message: LOST });
    expect([(await row(asset.id)).status, await storage.exists(asset.storageKey)]).toEqual(["SCANNING", true]);

    newScan.answer("INFECTED");
    expect((await next).asset.status).toBe("QUARANTINED");
    expect([(await row(asset.id)).status, await storage.exists(asset.storageKey)]).toEqual(["QUARANTINED", false]);
    const entries = await prisma.auditLog.findMany({ where: { resourceId: asset.id, action: "asset.quarantined" } });
    expect(entries.map((e) => e.metadata)).toEqual([{ originalDeleted: true }]);
  });
});
