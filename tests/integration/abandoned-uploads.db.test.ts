import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SCAN_NOT_COMPLETED_REASON, UPLOAD_NOT_FINISHED_REASON, type MediaAsset } from "@app/domain";
import { createPrismaPropertyRepositories, getPrismaClient } from "@app/database";
import { InMemoryRateLimitStore } from "@app/domain/testing";
import { RATE_LIMIT_DEFAULTS } from "@app/shared";
import { plainPng } from "../scanner/clamav";
import { contention } from "./support/contend";

/**
 * Uploads left unfinished, ended by the next upload request (PT-12a2, ADR-0232), against PostgreSQL (PT-12a3). The
 * age is the database's clock: each row is aged by setting its `updatedAt` from `now()` in SQL, never by waiting
 * and never from this host's clock. A row exactly at the age cannot be written here, since the statement runs in a
 * transaction of its own a moment later; the in-memory twin's tests hold that boundary. The last suite runs POST
 * Complete through the web app's own composition: only the session, the environment and the limits' store are
 * stubbed.
 */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const ORG = "org_itest_abandoned";
const OTHER_ORG = "org_itest_abandoned_other";
const ORGS = [ORG, OTHER_ORG];
const OWNER = "usr_itest_abandoned";
const PROPERTY = "prp_itest_abandoned";
const GONE = "prp_itest_abandoned_gone";
const OTHER_PROPERTY = "prp_itest_abandoned_other";
/** The owner's 15 minutes (ADR-0232); past it by a second, and under it by two minutes, far more than a stall. */
const AGE = 900;
const PAST = AGE + 1;
const UNDER = AGE - 120;
const PNG = plainPng();

vi.mock("@/lib/env", async () => {
  const { UPLOAD_ABANDONED_AFTER_SECONDS_DEFAULT } = await import("@app/shared");
  const env = {
    NODE_ENV: "test",
    USER_SESSION_TTL_SECONDS: 3600,
    STORAGE_SIGNING_SECRET: "itest-abandoned-signing-secret-0123456789",
    UPLOAD_ABANDONED_AFTER_SECONDS: UPLOAD_ABANDONED_AFTER_SECONDS_DEFAULT,
  };
  return { getServerEnv: () => env };
});
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => Promise.resolve({ user: { id: "usr_itest_abandoned" } }) }));
const limits = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  getRateLimiter: () => limits.value,
}));
const { WebRateLimits } = await import("@/lib/rate-limit");
const { POST: complete } = await import("@/app/api/assets/[assetId]/complete/route");
const { getPropertyServices } = await import("@/lib/property");
const { getWebAdapters } = await import("@/lib/adapters");

/** `DATABASE_URL` with its own pool of `connections`, so a session setting stays on the one connection. */
function pool(connections: number): string {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://unset");
  url.searchParams.set("connection_limit", String(connections));
  return url.toString();
}

const prisma = new PrismaClient(HAS_DB ? { datasources: { db: { url: pool(8) } } } : undefined);
const repos = createPrismaPropertyRepositories(prisma);

async function cleanup(): Promise<void> {
  await prisma.mediaAsset.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.property.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.auditLog.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.organizationSubscription.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.organization.deleteMany({ where: { id: { in: ORGS } } });
  await prisma.user.deleteMany({ where: { id: OWNER } });
}

beforeEach(async () => {
  if (!HAS_DB) return;
  await cleanup();
  await prisma.user.create({ data: { id: OWNER, email: `${OWNER}@example.com`, name: OWNER } });
  for (const id of ORGS) await prisma.organization.create({ data: { id, name: id, slug: `slug-${id}` } });
  await prisma.membership.create({ data: { organizationId: ORG, userId: OWNER, role: "OWNER" } });
  const listing = { name: "Listing", propertyType: "APARTMENT" as const, createdBy: OWNER };
  await prisma.property.create({ data: { id: PROPERTY, organizationId: ORG, ...listing } });
  await prisma.property.create({ data: { id: GONE, organizationId: ORG, ...listing, status: "DELETED" } });
  await prisma.property.create({ data: { id: OTHER_PROPERTY, organizationId: OTHER_ORG, ...listing } });
});

afterAll(async () => {
  if (HAS_DB) await cleanup();
  await prisma.$disconnect();
  await getPrismaClient().$disconnect();
});

let seq = 0;

/** A photo at `status`, last written `ageSeconds` before the database's clock, as a request that stopped left it. */
async function photo(
  status: MediaAsset["status"],
  ageSeconds: number,
  at: { organizationId?: string; propertyId?: string; asked?: boolean } = {},
): Promise<string> {
  seq += 1;
  const id = `ast_itest_abandoned_${String(seq).padStart(3, "0")}`;
  const { organizationId = ORG, propertyId = PROPERTY } = at;
  const storageKey = `org/${organizationId}/properties/${propertyId}/assets/${id}/original.bin`;
  await prisma.mediaAsset.create({
    data: {
      ...{ id, organizationId, propertyId, storageKey, originalFilename: "a.png", declaredSizeBytes: PNG.length },
      ...{ status, createdBy: OWNER, deletionRequestedAt: at.asked ? new Date() : null },
    },
  });
  await prisma.$executeRaw`
    UPDATE "media_assets" SET "updatedAt" = (now() AT TIME ZONE 'UTC') - make_interval(secs => ${ageSeconds}::integer)
     WHERE "id" = ${id}`;
  return id;
}

const row = (id: string) => prisma.mediaAsset.findUniqueOrThrow({ where: { id } });
const entries = () =>
  prisma.auditLog.findMany({
    where: { organizationId: { in: ORGS } },
    orderBy: { resourceId: "asc" },
    select: {
      ...{ organizationId: true, action: true, actorUserId: true },
      ...{ resourceType: true, resourceId: true, metadata: true },
    },
  });

describe.skipIf(!HAS_DB)("abandonStale in PostgreSQL (ADR-0232)", () => {
  it("ends the three states past the age with their reasons and an entry each, keeps keys, answers them", async () => {
    const pending = await photo("PENDING_UPLOAD", PAST);
    const uploaded = await photo("UPLOADED", PAST);
    const scanning = await photo("SCANNING", PAST);
    const keys = await Promise.all([pending, uploaded, scanning].map(async (id) => (await row(id)).storageKey));
    expect(await repos.assets.abandonStale(ORG, AGE)).toEqual([
      { assetId: pending, abandonedFrom: "PENDING_UPLOAD" },
      { assetId: uploaded, abandonedFrom: "UPLOADED" },
      { assetId: scanning, abandonedFrom: "SCANNING" },
    ]);
    const after = await Promise.all([pending, uploaded, scanning].map(row));
    expect(after.map(({ status, failureReason, storageKey }) => [status, failureReason, storageKey])).toEqual([
      ["FAILED", UPLOAD_NOT_FINISHED_REASON, keys[0]],
      ["FAILED", SCAN_NOT_COMPLETED_REASON, keys[1]],
      ["FAILED", SCAN_NOT_COMPLETED_REASON, keys[2]],
    ]);
    const entry = (resourceId: string, reason: string, abandonedFrom: string) => ({
      ...{ organizationId: ORG, action: "asset.failed", actorUserId: null, resourceType: "media_asset", resourceId },
      metadata: { reason, abandonedFrom },
    });
    expect(await entries()).toEqual([
      entry(pending, UPLOAD_NOT_FINISHED_REASON, "PENDING_UPLOAD"),
      entry(uploaded, SCAN_NOT_COMPLETED_REASON, "UPLOADED"),
      entry(scanning, SCAN_NOT_COMPLETED_REASON, "SCANNING"),
    ]);
  });

  it("leaves PROCESSING, READY, under the age, deletion asked, a deleted Property's, another tenant's", async () => {
    const left = [
      await photo("PROCESSING", PAST),
      await photo("READY", PAST),
      await photo("SCANNING", UNDER),
      await photo("PENDING_UPLOAD", UNDER),
      await photo("SCANNING", PAST, { asked: true }),
      await photo("SCANNING", PAST, { propertyId: GONE }),
      await photo("SCANNING", PAST, { organizationId: OTHER_ORG, propertyId: OTHER_PROPERTY }),
    ];
    const before = await Promise.all(left.map(row));
    expect(await repos.assets.abandonStale(ORG, AGE)).toEqual([]);
    expect(await Promise.all(left.map(row))).toEqual(before);
    expect(await entries()).toEqual([]);
  });

  it("decides the same in a UTC and an Asia/Tokyo session, stamping with the database's clock as UTC", async () => {
    async function inZone(zone: string) {
      const session = new PrismaClient({ datasources: { db: { url: pool(1) } } });
      try {
        await session.$queryRaw`SELECT set_config('TimeZone', ${zone}, false)`;
        const [past, under] = [await photo("SCANNING", PAST), await photo("UPLOADED", UNDER)];
        const ended = await createPrismaPropertyRepositories(session).assets.abandonStale(ORG, AGE);
        const [shown] = await session.$queryRaw<{ TimeZone: string }[]>`SHOW TIME ZONE`;
        const [stamp] = await prisma.$queryRaw<{ lag: number }[]>`
          SELECT EXTRACT(EPOCH FROM (now() AT TIME ZONE 'UTC') - "updatedAt")::float8 AS "lag"
            FROM "media_assets" WHERE "id" = ${past}`;
        const named = ended.map((e) => ({ ...e, assetId: e.assetId === past ? "past" : e.assetId }));
        const stampedNow = stamp !== undefined && stamp.lag >= 0 && stamp.lag < 60;
        return { zone: shown?.TimeZone, ended: named, under: (await row(under)).status, stampedNow };
      } finally {
        await session.$disconnect();
      }
    }
    const result = { ended: [{ assetId: "past", abandonedFrom: "SCANNING" }], under: "UPLOADED", stampedNow: true };
    expect(await inZone("UTC")).toEqual({ zone: "UTC", ...result });
    expect(await inZone("Asia/Tokyo")).toEqual({ zone: "Asia/Tokyo", ...result });
  });

  it("ends each row exactly once when two calls run at once", async () => {
    const stale = [
      await photo("PENDING_UPLOAD", PAST),
      await photo("UPLOADED", PAST),
      await photo("SCANNING", PAST),
      await photo("SCANNING", PAST),
    ];
    // Both calls wait on the first row's lock, then go on together.
    const holdFirst = (tx: Prisma.TransactionClient) =>
      tx.$queryRaw`SELECT 1 FROM "media_assets" WHERE "id" = ${stale[0]} FOR UPDATE`;
    const call = () => repos.assets.abandonStale(ORG, AGE);
    const settled = await contention(prisma, holdFirst)([call, call]);
    const answered = settled.flatMap((s) => (s.status === "fulfilled" ? (s.value as { assetId: string }[]) : []));
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(answered.map((a) => a.assetId).sort()).toEqual(stale);
    expect((await entries()).map((e) => e.resourceId)).toEqual(stale);
    expect((await Promise.all(stale.map(row))).map((r) => r.status)).toEqual(stale.map(() => "FAILED"));
  });
});

describe.skipIf(!HAS_DB)("POST Complete on a photo left SCANNING (ADR-0232, the web app's composition)", () => {
  beforeEach(async () => {
    limits.value = new WebRateLimits(
      new InMemoryRateLimitStore(),
      { ...RATE_LIMIT_DEFAULTS, SESSION_SECRET: "x".repeat(32) },
      { warn: vi.fn() },
    );
    await prisma.organizationSubscription.create({
      data: {
        ...{ id: `sub_${ORG}`, organizationId: ORG, planKey: "PREMIUM", channel: "SALES_ASSISTED" },
        ...{ anchorAt: new Date("2026-11-01T00:00:00.000Z"), commercialReference: `contract-${ORG}` },
      },
    });
  });

  it("ends it, then scans its kept original again and completes it", async () => {
    const stuck = await photo("SCANNING", AGE + 60);
    const { storageKey } = await row(stuck);
    await getPropertyServices().storage.putObject(storageKey, PNG);
    const scan = vi.spyOn(getWebAdapters().malwareScanner(), "scan");
    const request = new Request("http://t/api", {
      method: "POST",
      headers: { host: "t", origin: "http://t" },
      body: JSON.stringify({ organizationId: ORG }),
    });
    const res = await complete(request, { params: Promise.resolve({ assetId: stuck }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...{ assetId: stuck, status: "READY", failureReason: null, sendAgain: false },
      ...{ width: 640, height: 480 },
    });
    expect(scan.mock.calls.map(([bytes]) => Buffer.from(bytes).equals(PNG))).toEqual([true]);
    expect((await row(stuck)).status).toBe("READY");
    const ended = (await entries()).filter((e) => e.action === "asset.failed");
    expect(ended).toEqual([
      expect.objectContaining({ actorUserId: null, resourceId: stuck, metadata: expect.anything() }),
    ]);
    expect(ended[0]?.metadata).toEqual({ reason: SCAN_NOT_COMPLETED_REASON, abandonedFrom: "SCANNING" });
  });
});
