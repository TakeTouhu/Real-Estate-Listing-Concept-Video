import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createWorkDefectListingRepository } from "@app/database";
import type { WorkDefectListingRequest } from "@app/domain";
import { listAndReport, runListWorkDefects } from "../../apps/ops/src/list-work-defects";

/**
 * The operator's listing of work defects on PostgreSQL (PT-16c, ADR-0248): the records made at or after an instant,
 * oldest first, of every organization or of one; one audit entry per organization listed, in the read's own
 * transaction; nothing audited for an empty result; nothing returned, printed or written when an audit entry fails;
 * and the records themselves left as they were.
 */
const prisma = new PrismaClient();
const listing = createWorkDefectListingRepository(prisma);
const ORG_A = "org_itest_wdl_a";
const ORG_B = "org_itest_wdl_b";
/** No organization has this id, so an audit entry naming it is refused by the audit log's foreign key. */
const ORG_GONE = "org_itest_wdl_gone";
const ORGS = [ORG_A, ORG_B, ORG_GONE];
const ACTION = "work_defect.listed";
const OPERATOR = { name: "Aoi Tanaka", reason: "Held deliverables" };
const audited = (count: number) => ({ operator: OPERATOR.name, reason: OPERATOR.reason, count });
/** Far ahead of any record another suite makes now, so the listings below see this suite's rows alone. */
const SINCE = new Date("2100-01-01T00:00:00.000Z");
const request = (over: Partial<WorkDefectListingRequest> = {}): WorkDefectListingRequest => ({
  since: SINCE,
  organizationId: null,
  operator: OPERATOR,
  ...over,
});

/** A record as a step writes it, with its time given, so the order and `--since` can be checked. */
const insert = (id: string, organizationId: string, createdAt: string, code = "CLEAN_MASTER_MISSING") =>
  prisma.$executeRaw`
    INSERT INTO "work_defects" ("id", "organizationId", "step", "subjectId", "family", "code", "createdAt")
    VALUES (${id}, ${organizationId}, 'COMPOSITION'::"WorkDefectStep", ${`ver_${id}`},
      'COMPOSITION_EXECUTION'::"WorkDefectFamily", ${code}, ${new Date(createdAt)})`;

const stored = () => prisma.$queryRaw<{ id: string; createdAt: Date; code: string }[]>`
  SELECT "id", "createdAt", "code" FROM "work_defects" WHERE "organizationId" LIKE 'org_itest_wdl_%' ORDER BY "id"`;

const audits = () =>
  prisma.auditLog.findMany({
    where: { action: ACTION, organizationId: { in: ORGS } },
    orderBy: { organizationId: "asc" },
  });

async function cleanup(): Promise<void> {
  await prisma.$executeRaw`DELETE FROM "work_defects" WHERE "organizationId" LIKE 'org_itest_wdl_%'`;
  await prisma.auditLog.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.organization.deleteMany({ where: { id: { in: ORGS } } });
}

beforeEach(async () => {
  await cleanup();
  for (const id of [ORG_A, ORG_B]) {
    await prisma.organization.create({ data: { id, name: id, slug: id.replaceAll("_", "-") } });
  }
  await insert("wdf_itest_wdl_0", ORG_A, "2099-12-31T23:59:59.999Z");
  await insert("wdf_itest_wdl_1", ORG_B, "2100-01-02T00:00:00.000Z", "COMPOSITION_BLOCK_CONFLICT");
  await insert("wdf_itest_wdl_2", ORG_A, "2100-01-01T00:00:00.000Z");
  await insert("wdf_itest_wdl_3", ORG_A, "2100-01-03T00:00:00.000Z");
});
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("the operator's listing of work defects", () => {
  it("lists the records at or after the instant, oldest first, and audits each organization once", async () => {
    const before = await stored();
    const defects = await listing.listForOperator(request());
    expect(defects.map(({ subjectId }) => subjectId)).toEqual([
      "ver_wdf_itest_wdl_2",
      "ver_wdf_itest_wdl_1",
      "ver_wdf_itest_wdl_3",
    ]);
    expect(defects[1]).toEqual({
      organizationId: ORG_B,
      step: "COMPOSITION",
      subjectId: "ver_wdf_itest_wdl_1",
      family: "COMPOSITION_EXECUTION",
      code: "COMPOSITION_BLOCK_CONFLICT",
      createdAt: new Date("2100-01-02T00:00:00.000Z"),
    });
    const entries = await audits();
    expect(entries.map(({ organizationId, actorUserId, resourceType, resourceId, metadata }) => ({
      organizationId,
      actorUserId,
      resourceType,
      resourceId,
      metadata,
    }))).toEqual([
      { organizationId: ORG_A, actorUserId: null, resourceType: "organization", resourceId: ORG_A,
        metadata: audited(2) },
      { organizationId: ORG_B, actorUserId: null, resourceType: "organization", resourceId: ORG_B,
        metadata: audited(1) },
    ]);
    expect(await stored()).toEqual(before);
  });

  it("lists one organization's records alone, and audits that organization alone", async () => {
    const defects = await listing.listForOperator(request({ organizationId: ORG_B }));
    expect(defects.map(({ organizationId, code }) => `${organizationId} ${code}`)).toEqual([
      `${ORG_B} COMPOSITION_BLOCK_CONFLICT`,
    ]);
    expect((await audits()).map(({ organizationId, metadata }) => [organizationId, metadata])).toEqual([
      [ORG_B, audited(1)],
    ]);
  });

  it("audits nothing when nothing is listed", async () => {
    const lines = await runListWorkDefects(listing, request({ since: new Date("2100-01-04T00:00:00.000Z") }));
    expect(lines).toEqual(["No work defect was recorded at or after --since. Nothing was listed or audited."]);
    expect(await listing.listForOperator(request({ organizationId: "org_itest_wdl_none" }))).toEqual([]);
    expect(await audits()).toEqual([]);
  });

  it("returns, prints and writes nothing when an audit entry fails, the entries before it included", async () => {
    await insert("wdf_itest_wdl_4", ORG_GONE, "2100-01-05T00:00:00.000Z");
    const before = await stored();
    await expect(listing.listForOperator(request())).rejects.toMatchObject({ code: "P2003" });
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await listAndReport(() => runListWorkDefects(listing, request()), () => Promise.resolve(), {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    expect({ exitCode, out, err }).toEqual({
      exitCode: 3,
      out: [],
      err: ["Not completed (P2003): nothing was listed, and whether its audit entries were written is not known."],
    });
    expect(await audits()).toEqual([]);
    expect(await stored()).toEqual(before);
  });

  it("prints each record's line once the audit entries are written", async () => {
    const out: string[] = [];
    const exitCode = await listAndReport(() => runListWorkDefects(listing, request()), () => Promise.resolve(), {
      out: (line) => out.push(line),
      err: (line) => out.push(`err ${line}`),
    });
    expect(exitCode).toBe(0);
    expect(out).toEqual([
      `2100-01-01T00:00:00.000Z ${ORG_A} COMPOSITION ver_wdf_itest_wdl_2 COMPOSITION_EXECUTION CLEAN_MASTER_MISSING`,
      `2100-01-02T00:00:00.000Z ${ORG_B} COMPOSITION ver_wdf_itest_wdl_1 COMPOSITION_EXECUTION ` +
        "COMPOSITION_BLOCK_CONFLICT",
      `2100-01-03T00:00:00.000Z ${ORG_A} COMPOSITION ver_wdf_itest_wdl_3 COMPOSITION_EXECUTION CLEAN_MASTER_MISSING`,
      "3 work defects of 2 organizations listed; each organization listed was audited.",
    ]);
    expect(await audits()).toHaveLength(2);
  });
});
