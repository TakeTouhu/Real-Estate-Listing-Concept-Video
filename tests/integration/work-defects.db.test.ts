import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createWorkDefectRepository } from "@app/database";
import { WORK_DEFECT_CODES, WORK_DEFECT_FAMILIES, type WorkDefectRecord } from "@app/domain";

/**
 * The work-defects table on PostgreSQL (PT-16a, ADR-0243, migration 39): a record is written once, a repeat writes
 * nothing, each code and each family of a shared code is its own row, a wrong pair is refused by the domain and by
 * the CHECK, and each row keeps the organization it was given.
 */
const prisma = new PrismaClient();
const recorder = createWorkDefectRepository(prisma);
const ORGS = ["org_itest_wdf_a", "org_itest_wdf_b"] as const;

interface Row {
  id: string;
  organizationId: string;
  step: string;
  subjectId: string;
  family: string;
  code: string;
  createdAt: Date;
}

const rows = (): Promise<Row[]> => prisma.$queryRaw<Row[]>`
  SELECT "id", "organizationId", "step"::text AS "step", "subjectId", "family"::text AS "family", "code", "createdAt"
  FROM "work_defects" WHERE "organizationId" LIKE 'org_itest_wdf_%'
  ORDER BY "family"::text COLLATE "C", "code" COLLATE "C", "subjectId" COLLATE "C"`;

/** A record, loosely typed so a test can build one the types refuse, as an untyped caller could. */
const defect = (over: Partial<Record<keyof WorkDefectRecord, unknown>> = {}): WorkDefectRecord =>
  ({
    organizationId: ORGS[0],
    step: "COMPOSITION",
    subjectId: "ver_itest_wdf_1",
    family: "COMPOSITION_EXECUTION",
    code: "CLEAN_MASTER_MISSING",
    ...over,
  }) as WorkDefectRecord;

/** A raw insert, as a writer that passed by the domain's check would make it. */
const rawInsert = (family: string, code: string): Promise<number> => prisma.$executeRaw`
  INSERT INTO "work_defects" ("id", "organizationId", "step", "subjectId", "family", "code")
  VALUES (${`wdf_itest_${family}_${code}`}, ${ORGS[0]}, 'COMPOSITION'::"WorkDefectStep", 'ver_itest_wdf_raw',
    ${family}::"WorkDefectFamily", ${code})`;

async function cleanup(): Promise<void> {
  await prisma.$executeRaw`DELETE FROM "work_defects" WHERE "organizationId" LIKE 'org_itest_wdf_%'`;
}

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("a work defect's record", () => {
  it("is written once, with the values it was given", async () => {
    await recorder.record(defect());
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      organizationId: ORGS[0],
      step: "COMPOSITION",
      subjectId: "ver_itest_wdf_1",
      family: "COMPOSITION_EXECUTION",
      code: "CLEAN_MASTER_MISSING",
    });
    expect(row?.id).toMatch(/^wdf_[A-Za-z0-9_-]{16}$/);
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it("is not written again by a repeat, at once or later: the first row stands unchanged", async () => {
    await recorder.record(defect());
    const [first] = await rows();
    await recorder.record(defect());
    await Promise.all([recorder.record(defect()), recorder.record(defect()), recorder.record(defect())]);
    expect(await rows()).toEqual([first]);
  });

  it("is one row per code, and per family of a code two families share", async () => {
    await recorder.record(defect());
    await recorder.record(defect({ code: "COMPOSITION_BLOCK_CONFLICT" }));
    await recorder.record(defect({ code: "CURRENT_DELIVERABLE_POINTER_MOVED" }));
    await recorder.record(
      defect({ step: "COMPOSITION_PLAN", family: "COMPOSITION_PLAN", code: "CURRENT_DELIVERABLE_POINTER_MOVED" }),
    );
    await recorder.record(defect({ family: "DELIVERABLE_SETTLEMENT", code: "RESERVATION_NOT_SETTLEABLE" }));
    await recorder.record(defect({ subjectId: "ver_itest_wdf_2" }));
    expect((await rows()).map(({ family, code, subjectId }) => `${family} ${code} ${subjectId}`)).toEqual([
      "COMPOSITION_EXECUTION CLEAN_MASTER_MISSING ver_itest_wdf_1",
      "COMPOSITION_EXECUTION CLEAN_MASTER_MISSING ver_itest_wdf_2",
      "COMPOSITION_EXECUTION COMPOSITION_BLOCK_CONFLICT ver_itest_wdf_1",
      "COMPOSITION_EXECUTION CURRENT_DELIVERABLE_POINTER_MOVED ver_itest_wdf_1",
      "COMPOSITION_PLAN CURRENT_DELIVERABLE_POINTER_MOVED ver_itest_wdf_1",
      "DELIVERABLE_SETTLEMENT RESERVATION_NOT_SETTLEABLE ver_itest_wdf_1",
    ]);
  });

  it("takes every family with each of its own codes", async () => {
    for (const family of WORK_DEFECT_FAMILIES) {
      for (const code of WORK_DEFECT_CODES[family]) {
        await recorder.record(defect({ family, code }));
      }
    }
    const count = WORK_DEFECT_FAMILIES.reduce((sum, family) => sum + WORK_DEFECT_CODES[family].length, 0);
    expect(await rows()).toHaveLength(count);
  });

  it("refuses a code outside its family in the domain, writing nothing", async () => {
    const wrong = defect({ family: "DELIVERABLE_VALIDATION", code: "CLEAN_MASTER_MISSING" });
    await expect(recorder.record(wrong)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(recorder.record(defect({ organizationId: "" }))).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await rows()).toEqual([]);
  });

  it("is refused by the CHECK for a wrong pair, a lower-case or an unknown code, even by raw SQL", async () => {
    const refused = /work_defects_code_check/;
    await expect(rawInsert("DELIVERABLE_VALIDATION", "CLEAN_MASTER_MISSING")).rejects.toThrow(refused);
    await expect(rawInsert("DELIVERABLE_SETTLEMENT", "CURRENT_DELIVERABLE_POINTER_MOVED")).rejects.toThrow(refused);
    await expect(rawInsert("COMPOSITION_EXECUTION", "clean_master_missing")).rejects.toThrow(refused);
    await expect(rawInsert("COMPOSITION_EXECUTION", "A free-text message")).rejects.toThrow(refused);
    expect(await rows()).toEqual([]);
    expect(await rawInsert("COMPOSITION_EXECUTION", "CLEAN_MASTER_MISSING")).toBe(1);
  });

  it("keeps the organization each record was given", async () => {
    await recorder.record(defect());
    await recorder.record(defect({ organizationId: ORGS[1], subjectId: "ver_itest_wdf_b" }));
    const byOrg = async (organizationId: string): Promise<string[]> =>
      (
        await prisma.$queryRaw<{ subjectId: string }[]>`
          SELECT "subjectId" FROM "work_defects" WHERE "organizationId" = ${organizationId}`
      ).map(({ subjectId }) => subjectId);
    expect(await byOrg(ORGS[0])).toEqual(["ver_itest_wdf_1"]);
    expect(await byOrg(ORGS[1])).toEqual(["ver_itest_wdf_b"]);
  });

  it("keeps the first organization's row when another names the same subject, as subject ids are global", async () => {
    await recorder.record(defect());
    await recorder.record(defect({ organizationId: ORGS[1] }));
    expect((await rows()).map(({ organizationId, subjectId }) => `${organizationId} ${subjectId}`)).toEqual([
      `${ORGS[0]} ver_itest_wdf_1`,
    ]);
  });
});
