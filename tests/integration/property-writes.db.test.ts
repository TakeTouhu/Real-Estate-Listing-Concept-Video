import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PropertyService, type PropertyRepository } from "@app/domain";
import { createPrismaIdentityRepositories, createPrismaPropertyRepositories } from "@app/database";
import { fakePasswordHasher, fakeTokenService, TestClock } from "@app/domain/testing";

/**
 * A Property's rename and deletion against PostgreSQL (ADR-0101): each writes
 * only its own fields, and only while the Property stands, so a rename that
 * read the Property before its deletion saved cannot write `ACTIVE` back, and
 * a deletion that read it before a rename saved cannot write the old name back.
 * A deletion marks the Property and its photos and records its audit entry in
 * one transaction (ADR-0202 Decision 5).
 */

const ORG = "org_itest_pwrite";
const OTHER_ORG = "org_itest_pwrite_other";
const OWNER = "usr_itest_pwrite_owner";
const PROPERTY = "prp_itest_pwrite_harbor";
/** A Property of the other organization. */
const ELSEWHERE = "prp_itest_pwrite_elsewhere";

/** The audit entry a deletion records, and the instant its photos are asked to be deleted at. */
const ENTRY = {
  organizationId: ORG,
  actorUserId: OWNER,
  action: "property.deleted",
  resourceType: "property",
  resourceId: PROPERTY,
  metadata: {},
};
const NOW = new Date("2026-03-01T09:00:00.000Z");
const EARLIER = new Date("2026-02-01T09:00:00.000Z");

/** Opt-in suite: without a test database it must skip, not fail in a hook. */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const prisma = new PrismaClient();
/** A second session, holding the locks a deletion meets meanwhile. */
const holder = new PrismaClient();
const deps = {
  repos: createPrismaIdentityRepositories(prisma),
  clock: new TestClock(),
  ids: { generate: (p: string) => `${p}_itest_pwrite_${Math.random().toString(36).slice(2, 12)}` },
  passwords: fakePasswordHasher,
  tokens: fakeTokenService(),
};
const repos = createPrismaPropertyRepositories(prisma);
const service = (properties: PropertyRepository = repos.properties) =>
  new PropertyService({ identity: deps, properties, clock: deps.clock, ids: deps.ids });

async function cleanup(): Promise<void> {
  await prisma.property.deleteMany({ where: { organizationId: { in: [ORG, OTHER_ORG] } } });
  await prisma.auditLog.deleteMany({ where: { organizationId: { in: [ORG, OTHER_ORG] } } });
  await prisma.organization.deleteMany({ where: { id: { in: [ORG, OTHER_ORG] } } });
  await prisma.user.deleteMany({ where: { id: OWNER } });
}

beforeEach(async () => {
  if (!HAS_DB) return;
  await cleanup();
  await prisma.user.create({ data: { id: OWNER, email: `${OWNER}@example.com`, name: OWNER } });
  for (const id of [ORG, OTHER_ORG]) await prisma.organization.create({ data: { id, name: id, slug: `slug-${id}` } });
  await prisma.membership.createMany({
    data: [ORG, OTHER_ORG].map((organizationId) => ({ organizationId, userId: OWNER, role: "OWNER" as const })),
  });
  await prisma.property.createMany({
    data: [
      { id: PROPERTY, organizationId: ORG, name: "Harbor", description: "Sea view" },
      { id: ELSEWHERE, organizationId: OTHER_ORG, name: "Elsewhere", description: null },
    ].map((row) => ({ ...row, propertyType: "APARTMENT" as const, createdBy: OWNER })),
  });
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanup();
  await prisma.$disconnect();
  await holder.$disconnect();
});

const row = (id = PROPERTY) => prisma.property.findUniqueOrThrow({ where: { id } });
const audits = (action: string) =>
  prisma.auditLog.count({ where: { organizationId: ORG, action, resourceId: PROPERTY } });

/**
 * The repository with a pause after the service's read of the Property: `meanwhile`
 * runs there, as another request saving between this one's read and its write.
 */
function readThen(meanwhile: () => Promise<unknown>): PropertyRepository {
  let paused = false;
  return {
    ...repos.properties,
    async findById(organizationId, id) {
      const read = await repos.properties.findById(organizationId, id);
      if (!paused) {
        paused = true;
        await meanwhile();
      }
      return read;
    },
  };
}

describe.skipIf(!HAS_DB)("a Property's own writes", () => {
  it("writes only the fields a change names, never the status or the assignments", async () => {
    const before = await row();
    expect(await repos.properties.updateDetails(ORG, PROPERTY, { name: "Harbor Point" })).toMatchObject({
      name: "Harbor Point",
      description: "Sea view",
      status: "ACTIVE",
    });
    expect(await repos.properties.updateDetails(ORG, PROPERTY, { name: undefined, description: null })).toMatchObject({
      name: "Harbor Point",
      description: null,
    });
    const after = await row();
    expect(after).toEqual({ ...before, name: "Harbor Point", description: null, updatedAt: after.updatedAt });
  });

  it("keeps an archived Property archived when it is renamed", async () => {
    await prisma.property.update({ where: { id: PROPERTY }, data: { status: "ARCHIVED" } });
    expect(await repos.properties.updateDetails(ORG, PROPERTY, { name: "Old harbor" })).toMatchObject({
      name: "Old harbor",
      status: "ARCHIVED",
    });
    expect((await row()).status).toBe("ARCHIVED");
  });

  it("answers a change naming no field with the Property as stored", async () => {
    const before = await row();
    const answered = await repos.properties.updateDetails(ORG, PROPERTY, {});
    expect(answered).toMatchObject({ name: "Harbor", description: "Sea view", status: "ACTIVE" });
    expect(await row()).toMatchObject({ name: before.name, description: before.description, status: before.status });
  });

  it("writes nothing for a deleted Property, another organization's or none", async () => {
    await service().remove(OWNER, ORG, PROPERTY);
    const deleted = await row();
    const elsewhere = await row(ELSEWHERE);
    expect(await repos.properties.updateDetails(ORG, PROPERTY, { name: "Back" })).toBeNull();
    expect(await repos.properties.updateDetails(ORG, ELSEWHERE, { name: "Mine" })).toBeNull();
    expect(await repos.properties.updateDetails(ORG, "prp_itest_pwrite_none", { name: "None" })).toBeNull();
    expect(await row()).toEqual(deleted);
    expect(await row(ELSEWHERE)).toEqual(elsewhere);
  });

  it("marks a Property deleted once, writing its status alone", async () => {
    await repos.properties.updateDetails(ORG, PROPERTY, { name: "Renamed" });
    const elsewhere = await row(ELSEWHERE);
    const markDeleted = (organizationId: string, id: string) =>
      repos.properties.markDeletedWithPhotos(organizationId, id, NOW, { ...ENTRY, organizationId, resourceId: id });
    expect(await markDeleted(OTHER_ORG, PROPERTY)).toBe(false);
    expect((await row()).status).toBe("ACTIVE");
    expect(await markDeleted(ORG, PROPERTY)).toBe(true);
    expect(await row()).toMatchObject({ name: "Renamed", description: "Sea view", status: "DELETED" });
    expect(await markDeleted(ORG, PROPERTY)).toBe(false);
    expect(await markDeleted(ORG, ELSEWHERE)).toBe(false);
    expect(await row(ELSEWHERE)).toEqual(elsewhere);
  });
});

describe.skipIf(!HAS_DB)("a Property's deletion in one transaction (ADR-0202 Decision 5)", () => {
  const photos = () =>
    prisma.mediaAsset.findMany({
      where: { organizationId: { in: [ORG, OTHER_ORG] } },
      select: { id: true, status: true, deletionRequestedAt: true, updatedAt: true },
      orderBy: { id: "asc" },
    });
  const photo = (id: string) => prisma.mediaAsset.findUniqueOrThrow({ where: { id } });

  beforeEach(async () => {
    if (!HAS_DB) return;
    const statuses = ["PENDING_UPLOAD", "PROCESSING", "READY", "DELETION_PENDING", "DELETED"] as const;
    await prisma.mediaAsset.createMany({
      data: [
        ...statuses.map((status) => ({ id: `ast_itest_pwrite_${status}`, propertyId: PROPERTY, status })),
        { id: "ast_itest_pwrite_elsewhere", propertyId: ELSEWHERE, status: "READY" as const },
      ].map((asset) => ({
        ...asset,
        organizationId: asset.propertyId === PROPERTY ? ORG : OTHER_ORG,
        storageKey: `itest/pwrite/${asset.id}`,
        originalFilename: "room.jpg",
        createdBy: OWNER,
        deletionRequestedAt: asset.status === "DELETION_PENDING" || asset.status === "DELETED" ? EARLIER : null,
      })),
    });
  });

  it("marks the Property, asks for each photo not yet asked, and records one entry", async () => {
    expect(await repos.properties.markDeletedWithPhotos(ORG, PROPERTY, NOW, ENTRY)).toBe(true);
    expect((await row()).status).toBe("DELETED");
    for (const status of ["PENDING_UPLOAD", "PROCESSING", "READY"]) {
      expect(await photo(`ast_itest_pwrite_${status}`)).toMatchObject({
        status: "DELETION_PENDING",
        deletionRequestedAt: NOW,
      });
    }
    expect(await photo("ast_itest_pwrite_DELETION_PENDING")).toMatchObject({ deletionRequestedAt: EARLIER });
    expect(await photo("ast_itest_pwrite_DELETED")).toMatchObject({ status: "DELETED", deletionRequestedAt: EARLIER });
    expect(await photo("ast_itest_pwrite_elsewhere")).toMatchObject({ status: "READY", deletionRequestedAt: null });
    expect(await audits("property.deleted")).toBe(1);
  });

  it("writes nothing when its audit entry cannot be stored", async () => {
    const before = { property: await row(), photos: await photos() };
    const unstorable = { ...ENTRY, organizationId: "org_itest_pwrite_missing" };
    await expect(repos.properties.markDeletedWithPhotos(ORG, PROPERTY, NOW, unstorable)).rejects.toThrow();
    expect({ property: await row(), photos: await photos() }).toEqual(before);
    expect(await prisma.auditLog.count({ where: { resourceId: PROPERTY } })).toBe(0);
  });

  /** Resolves once a session waits on a row lock, as the database itself reports it. */
  async function untilOneWaits(): Promise<void> {
    for (let attempt = 0; attempt < 5000; attempt += 1) {
      const [found] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if ((found?.waiting ?? 0) > 0) return;
    }
    throw new Error("the deletion never waited on the lock holder");
  }

  /** Delete while another transaction holds `lock`, committing it only once the deletion waits on it. */
  async function deleteWhileHeld(lock: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<boolean> {
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let signalHeld = (): void => undefined;
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    const holding = holder.$transaction(async (tx) => {
      await lock(tx);
      signalHeld();
      await released;
    });
    await Promise.race([held, holding]);
    const deletion = repos.properties.markDeletedWithPhotos(ORG, PROPERTY, NOW, ENTRY);
    try {
      await untilOneWaits();
    } finally {
      release();
    }
    await holding;
    return deletion;
  }

  // Photos, then the Property, with no organization row lock: neither the
  // gate's order (ADR-0096) nor a completion under the storage admission's
  // lock (ADR-0200, ADR-0201) forms a cycle with it.
  it.each([
    [
      "the paid-submission gate's photo and Property",
      (tx: Prisma.TransactionClient) => tx.$queryRaw`
        SELECT ma."id" FROM "media_assets" ma JOIN "properties" pr ON pr."id" = ma."propertyId"
         WHERE ma."id" = 'ast_itest_pwrite_READY' FOR NO KEY UPDATE OF ma FOR SHARE OF pr`,
    ],
    [
      "a completion's organization row and photo",
      async (tx: Prisma.TransactionClient) => {
        await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ORG} FOR NO KEY UPDATE`;
        await tx.mediaAsset.update({ where: { id: "ast_itest_pwrite_PROCESSING" }, data: { status: "READY" } });
      },
    ],
  ])("waits for %s, then completes", async (_name, lock) => {
    expect(await deleteWhileHeld(lock)).toBe(true);
    expect((await row()).status).toBe("DELETED");
    for (const status of ["PENDING_UPLOAD", "PROCESSING", "READY"]) {
      expect(await photo(`ast_itest_pwrite_${status}`)).toMatchObject({
        status: "DELETION_PENDING",
        deletionRequestedAt: NOW,
      });
    }
    expect(await audits("property.deleted")).toBe(1);
  });

  it("takes its photos' writes back when the Property was deleted already", async () => {
    await prisma.property.update({ where: { id: PROPERTY }, data: { status: "DELETED" } });
    const before = await photos();
    expect(await repos.properties.markDeletedWithPhotos(ORG, PROPERTY, NOW, ENTRY)).toBe(false);
    expect(await photos()).toEqual(before);
    expect(await audits("property.deleted")).toBe(0);
  });
});

describe.skipIf(!HAS_DB)("a rename and a deletion racing", () => {
  it("leaves the Property deleted when the deletion saves after the rename read it", async () => {
    const rename = service(readThen(() => service().remove(OWNER, ORG, PROPERTY)));
    await expect(rename.update(OWNER, ORG, PROPERTY, { name: "Too late" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await row()).toMatchObject({ name: "Harbor", status: "DELETED" });
    expect(await audits("property.updated")).toBe(0);
    expect(await audits("property.deleted")).toBe(1);
  });

  it("keeps the new name when the rename saves after the deletion read it", async () => {
    const deletion = service(readThen(() => service().update(OWNER, ORG, PROPERTY, { name: "Renamed first" })));
    await deletion.remove(OWNER, ORG, PROPERTY);
    expect(await row()).toMatchObject({ name: "Renamed first", description: "Sea view", status: "DELETED" });
    expect(await audits("property.updated")).toBe(1);
    expect(await audits("property.deleted")).toBe(1);
  });

  it("answers a second deletion that read the Property standing as not found, with one audit entry", async () => {
    const second = service(readThen(() => service().remove(OWNER, ORG, PROPERTY)));
    await expect(second.remove(OWNER, ORG, PROPERTY)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await row()).status).toBe("DELETED");
    expect(await audits("property.deleted")).toBe(1);
  });

  it("keeps the name, type and address another rename changed when this one changes the description", async () => {
    const change = { name: "Harbor Point", propertyType: "OFFICE" as const, addressMasked: "Tokyo" };
    const rename = service(readThen(() => service().update(OWNER, ORG, PROPERTY, change)));
    await rename.update(OWNER, ORG, PROPERTY, { description: "Garden view" });
    expect(await row()).toMatchObject({ ...change, description: "Garden view", status: "ACTIVE" });
  });

  it("keeps a field another rename changed since this one read the Property", async () => {
    const rename = service(readThen(() => service().update(OWNER, ORG, PROPERTY, { description: "Garden view" })));
    await rename.update(OWNER, ORG, PROPERTY, { name: "Harbor Point" });
    expect(await row()).toMatchObject({ name: "Harbor Point", description: "Garden view", status: "ACTIVE" });
  });
});
