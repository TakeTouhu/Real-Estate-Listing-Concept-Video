import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { STORAGE_FULL, type MediaAsset } from "@app/domain";
import {
  createPrismaPropertyRepositories,
  createPrismaReviewTransaction,
  createStorageUsageReader,
} from "@app/database";
import { storageUsageStatement } from "../../packages/database/src/storage-usage-reader";
import { contention } from "./support/contend";

/**
 * The storage cap admitted under the organization's lock (PT-3b1, ADR-0200) against PostgreSQL: a link and a failed
 * photo's retry that each fit alone but not together, raced, write one row; the lock leaves an audit entry and a
 * Property of the same organization unblocked; a photo rejected in analysis review still counts, so the next upload
 * is refused (the CTO's decision 4). The cap is a small figure handed in, as the service hands in the plan's.
 * PT-3b2 (ADR-0201): the `READY` write admitted at the photo's final size, its own row left out of the sum.
 */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const ORG = "org_itest_admission";
const OTHER_ORG = "org_itest_admission_other";
const ORGS = [ORG, OTHER_ORG];
const USER = "usr_itest_admission";
const CAP = 10_000;

/** Room for a lock holder, two contenders and the poll, whatever the host's default pool. */
function pooled(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("connection_limit", "8");
  return parsed.toString();
}

const prisma = new PrismaClient(
  HAS_DB ? { datasources: { db: { url: pooled(process.env.DATABASE_URL ?? "") } } } : undefined,
);
const assets = createPrismaPropertyRepositories(prisma).assets;

const holdOrganization = (tx: Prisma.TransactionClient) =>
  tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ORG} FOR NO KEY UPDATE`;
const contend = contention(prisma, holdOrganization);

async function cleanup(): Promise<void> {
  await prisma.mediaAsset.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.property.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.auditLog.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.organization.deleteMany({ where: { id: { in: ORGS } } });
}

beforeEach(async () => {
  if (!HAS_DB) return;
  await cleanup();
  for (const id of ORGS) {
    await prisma.organization.create({ data: { id, name: id, slug: `slug-${id}` } });
    await prisma.property.create({
      data: { id: `prp_${id}`, organizationId: id, name: id, propertyType: "APARTMENT", createdBy: USER },
    });
  }
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanup();
  await prisma.$disconnect();
});

let seq = 0;

/** A new photo's row as `requestUpload` makes it, `declared` bytes in progress. */
function photo(declared: number | null, organizationId = ORG): Omit<MediaAsset, "createdAt" | "updatedAt"> {
  seq += 1;
  const id = `ast_itest_admission_${seq}`;
  return {
    id,
    organizationId,
    propertyId: `prp_${organizationId}`,
    storageKey: `org/${organizationId}/properties/prp_${organizationId}/assets/${id}/original.bin`,
    originalFilename: "a.jpg",
    mimeType: null,
    sizeBytes: null,
    declaredSizeBytes: declared,
    originalSizeBytes: null,
    thumbnailSizeBytes: null,
    width: null,
    height: null,
    sha256: null,
    perceptualHash: null,
    status: "PENDING_UPLOAD",
    failureReason: null,
    thumbnailKey: null,
    createdBy: USER,
    deletionRequestedAt: null,
    retentionExpiresAt: null,
  };
}

/** A photo completed to `READY`: original + normalized + thumbnail counted (Q4, Q5). */
async function ready(declared: number, sizes: [number, number, number]): Promise<MediaAsset> {
  const created = await assets.createWithinCap(photo(declared), CAP);
  if (created === STORAGE_FULL) throw new Error("seeding refused");
  const [original, normalized, thumbnail] = sizes;
  const done = await assets.updateIfCurrent(
    {
      ...created,
      status: "READY",
      originalSizeBytes: original,
      sizeBytes: normalized,
      thumbnailSizeBytes: thumbnail,
      thumbnailKey: `${created.storageKey}.thumb`,
    },
    "PENDING_UPLOAD",
  );
  if (done === null) throw new Error("seeding lost");
  return done;
}

/** A photo at `status`: `FAILED` counts nothing (Q7), `PROCESSING` its declared size. */
async function seeded(status: "FAILED" | "PROCESSING", declared: number): Promise<MediaAsset> {
  const input = { ...photo(declared), status };
  const { createdAt, updatedAt } = await prisma.mediaAsset.create({ data: input });
  return { ...input, createdAt, updatedAt };
}
const failed = (declared: number) => seeded("FAILED", declared);

/** The `READY` row the completion writes for `processing`, at its final size. */
const final = (processing: MediaAsset, [original, normalized, thumbnail]: [number, number, number]): MediaAsset => ({
  ...processing,
  status: "READY",
  originalSizeBytes: original,
  sizeBytes: normalized,
  thumbnailSizeBytes: thumbnail,
  thumbnailKey: `${processing.storageKey}.thumb`,
});
const usage = () => createStorageUsageReader(prisma).usageOf(ORG);

const rows = () => prisma.mediaAsset.findMany({ where: { organizationId: ORG }, orderBy: { id: "asc" } });

describe.skipIf(!HAS_DB)("admitting a photo against the storage cap under the organization's lock", () => {
  it("writes a link up to the cap and refuses one past it, writing nothing", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    expect(await assets.createWithinCap(photo(3_001), CAP)).toBe(STORAGE_FULL);
    expect(await rows()).toHaveLength(1);
    expect(await assets.createWithinCap(photo(3_000), CAP)).toMatchObject({ status: "PENDING_UPLOAD" });
  });

  it("decides a link and a failed photo's retry raced near the cap one at a time: one row is written", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    const retried = await failed(2_000);
    const results = await contend([
      () => assets.createWithinCap(photo(2_000), CAP),
      () =>
        assets.updateIfCurrentWithinCap(
          { ...retried, status: "PENDING_UPLOAD" },
          "FAILED",
          retried.updatedAt,
          2_000,
          CAP,
        ),
    ]);
    const values = results.map((r) => (r.status === "fulfilled" ? r.value : r.reason));
    expect(values.filter((v) => v === STORAGE_FULL)).toHaveLength(1);
    // Each fits alone (9,000 of 10,000); together they would make 11,000.
    const counted = (await rows()).filter((r) => r.status === "PENDING_UPLOAD");
    expect(counted).toHaveLength(1);
  });

  it("answers the second of two raced retries of one failed photo as lost, not full, with room for one", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    const retried = await failed(2_000);
    const retry = () =>
      assets.updateIfCurrentWithinCap(
        { ...retried, status: "PENDING_UPLOAD" },
        "FAILED",
        retried.updatedAt,
        2_000,
        CAP,
      );
    // One retry fits (9,000 of 10,000); summed again after it, the second would make 11,000 and be refused as full.
    const results = await contend([retry, retry]);
    const values = results.map((r) => (r.status === "fulfilled" ? r.value : r.reason));
    expect(values.filter((v) => v === STORAGE_FULL)).toHaveLength(0);
    expect(values.filter((v) => v === null)).toHaveLength(1);
    expect((await rows()).filter((r) => r.status === "PENDING_UPLOAD")).toHaveLength(1);
  });

  it("answers a retry whose row moved on as lost, writing nothing", async () => {
    const retried = await failed(2_000);
    await prisma.mediaAsset.update({ where: { id: retried.id }, data: { status: "PENDING_UPLOAD" } });
    expect(await assets.updateIfCurrentWithinCap(retried, "FAILED", retried.updatedAt, 2_000, CAP)).toBeNull();
  });

  it("counts only its own organization: another's full figure refuses nothing here", async () => {
    await prisma.mediaAsset.create({
      data: { ...photo(null, OTHER_ORG), status: "READY", originalSizeBytes: CAP, sizeBytes: 1, thumbnailSizeBytes: 1 },
    });
    expect(await assets.createWithinCap(photo(CAP), CAP)).toMatchObject({ status: "PENDING_UPLOAD" });
    expect(await assets.createWithinCap(photo(1, OTHER_ORG), CAP)).toBe(STORAGE_FULL);
  });

  it("leaves an audit entry and a Property of the same organization unblocked while it is held", async () => {
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let signalHeld = (): void => undefined;
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    const holder = prisma.$transaction(async (tx) => {
      await holdOrganization(tx);
      signalHeld();
      await released;
    });
    await held;
    try {
      // Each refers to the organization by its key only, which NO KEY UPDATE leaves free. Were either blocked, it
      // would wait for the holder, which waits for this test.
      await prisma.auditLog.create({
        data: { organizationId: ORG, action: "itest.audit", resourceType: "x", resourceId: "x" },
      });
      await prisma.property.create({
        data: { id: "prp_itest_admission_new", organizationId: ORG, name: "n", propertyType: "HOUSE", createdBy: USER },
      });
      // And the lock was held meanwhile: a second taker that will not wait is refused.
      const taken = prisma.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ORG} FOR NO KEY UPDATE NOWAIT`;
      await expect(taken).rejects.toMatchObject({ meta: { code: "55P03" } });
    } finally {
      release();
      await holder;
    }
  });

  it("takes its own lock while another transaction writes a row that refers to the organization", async () => {
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let signalHeld = (): void => undefined;
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    const holder = prisma.$transaction(async (tx) => {
      // The audit entry's foreign key holds KEY SHARE on the organization's row until this transaction ends.
      await tx.auditLog.create({
        data: { organizationId: ORG, action: "itest.audit", resourceType: "x", resourceId: "x" },
      });
      signalHeld();
      await released;
    });
    await held;
    try {
      // The repository's NO KEY UPDATE does not conflict with KEY SHARE. FOR UPDATE would wait for the holder, which
      // waits for this call, and the holder would then fail at Prisma's transaction limit.
      expect(await assets.createWithinCap(photo(1), CAP)).toMatchObject({ status: "PENDING_UPLOAD" });
    } finally {
      release();
      await holder;
    }
  });

  it("counts a photo rejected in analysis review, so the next upload near the cap is refused", async () => {
    const near = await ready(6_000, [6_000, 2_000, 100]);
    // The review's write (`analysis-service.ts`, `reject`: `{ ...asset, status: "REJECTED" }`), in the review's
    // transaction. Its files and `thumbnailKey` stay, so it counts as READY (ADR-0198 Decision 1); were that write to
    // clear `thumbnailKey`, the photo would count 0 and this test would have to follow it.
    await createPrismaReviewTransaction(prisma).run(async (repos) => {
      expect(await repos.assets.updateIfCurrent({ ...near, status: "REJECTED" }, "READY")).not.toBeNull();
    });
    // 8,100 counted; 2,000 more would make 10,100.
    expect(await assets.createWithinCap(photo(2_000), CAP)).toBe(STORAGE_FULL);
    expect(await assets.createWithinCap(photo(1_900), CAP)).toMatchObject({ status: "PENDING_UPLOAD" });
  });

  it("admits READY at its final size without its own declared size, and refuses one byte more", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    const photo = await seeded("PROCESSING", 2_500);
    expect(await usage()).toBe(9_500);
    // 7,000 + 3,001 passes the cap, writing nothing; 7,000 + 3,000 meets it. Summed beside its own 2,500, it would not.
    expect(await assets.readyWithinCap(final(photo, [2_000, 990, 11]), photo.updatedAt, CAP)).toBe(STORAGE_FULL);
    expect((await rows()).find((r) => r.id === photo.id)?.status).toBe("PROCESSING");
    expect(await assets.readyWithinCap(final(photo, [2_000, 990, 10]), photo.updatedAt, CAP)).toMatchObject({
      status: "READY",
    });
    expect(await usage()).toBe(CAP);
    expect(await assets.readyWithinCap(final(photo, [1, 1, 1]), photo.updatedAt, CAP)).toBeNull();
  });

  it("answers a READY write whose deletion was requested as the lost race, not as full", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    const photo = await seeded("PROCESSING", 2_500);
    await prisma.mediaAsset.update({ where: { id: photo.id }, data: { deletionRequestedAt: new Date() } });
    // Past the cap whatever the sum: only the check before it answers null.
    expect(await assets.readyWithinCap(final(photo, [2_000, 990, 11]), photo.updatedAt, CAP)).toBeNull();
    expect((await rows()).find((r) => r.id === photo.id)?.status).toBe("PROCESSING");
  });

  it("adds the photo's exclusion to the usage statement only when asked, its text otherwise as measured", () => {
    const plain = storageUsageStatement(ORG).text;
    expect([plain.includes('a."id" <>'), /\n[ ]*\n/.test(plain)]).toEqual([false, false]);
    expect(storageUsageStatement(ORG, null).text).toBe(plain);
    expect(storageUsageStatement(ORG, "ast_x").text).toContain(`<> 'DELETED' AND a."id" <> $2\n`);
  });

  it("leaves a REJECTED row written from its PROCESSING snapshot with no thumbnail key, uncounted", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    const photo = await seeded("PROCESSING", 2_000);
    expect(await assets.readyWithinCap(final(photo, [2_000, 1_500, 100]), photo.updatedAt, CAP)).toBe(STORAGE_FULL);
    // The service's rejection: `{ ...current, status: "REJECTED", failureReason }`, the snapshot taken at PROCESSING.
    const rejected = await assets.updateIfCurrent(
      { ...photo, status: "REJECTED", failureReason: "full" },
      "PROCESSING",
    );
    expect([rejected?.status, rejected?.thumbnailKey]).toEqual(["REJECTED", null]);
    expect(await usage()).toBe(7_000);
  });

  it("decides two READY writes raced near the cap one at a time: one is admitted", async () => {
    await ready(7_000, [5_000, 1_980, 20]);
    const [a, b] = [await seeded("PROCESSING", 1_000), await seeded("PROCESSING", 1_000)];
    // Each fits alone (8,000 + 2,000); after one, the other makes 7,000 + 2,000 + 2,000.
    const results = await contend([
      () => assets.readyWithinCap(final(a, [1_000, 900, 100]), a.updatedAt, CAP),
      () => assets.readyWithinCap(final(b, [1_000, 900, 100]), b.updatedAt, CAP),
    ]);
    const values = results.map((r) => (r.status === "fulfilled" ? r.value : r.reason));
    expect(values.filter((v) => v === STORAGE_FULL)).toHaveLength(1);
    expect((await rows()).filter((r) => r.status === "READY")).toHaveLength(2);
    expect(await usage()).toBe(10_000);
  });
});
