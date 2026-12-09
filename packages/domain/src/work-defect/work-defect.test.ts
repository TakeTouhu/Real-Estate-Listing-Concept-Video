import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { DeliverableCompositionDefectCode } from "../deliverable-composition/plan";
import type { DeliverableCompositionExecutionDefectCode } from "../deliverable-composition-execution/durable";
import type { DeliverableSettlementDefectCode } from "../deliverable-settlement/settlement";
import type { DeliverableValidationDefectCode } from "../deliverable-validation/durable";
import {
  WORK_DEFECT_CODES,
  WORK_DEFECT_FAMILIES,
  WORK_DEFECT_STEPS,
  assertWorkDefectRecord,
  isWorkDefectRecord,
  type WorkDefect,
  type WorkDefectFamily,
  type WorkDefectRecord,
} from "./work-defect";

/** The four families' lists against their unions, migration 39's CHECK, and the record check (PT-16a, ADR-0243). */
const SRC = join(__dirname, "..");
const MIGRATION = join(
  __dirname, "..", "..", "..", "database", "prisma", "migrations", "00000000000039_work_defects", "migration.sql",
);

/** Each family's union, by its file and its name. */
const UNIONS: Readonly<Record<WorkDefectFamily, readonly [string, string]>> = {
  COMPOSITION_PLAN: ["deliverable-composition/plan.ts", "DeliverableCompositionDefectCode"],
  COMPOSITION_EXECUTION: ["deliverable-composition-execution/durable.ts", "DeliverableCompositionExecutionDefectCode"],
  DELIVERABLE_VALIDATION: ["deliverable-validation/durable.ts", "DeliverableValidationDefectCode"],
  DELIVERABLE_SETTLEMENT: ["deliverable-settlement/settlement.ts", "DeliverableSettlementDefectCode"],
};

/** The string members of `export type <name> = … ;` as written, comments left out, in order. */
function unionMembers(file: string, name: string): string[] {
  const text = readFileSync(join(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
  const start = text.indexOf(`export type ${name} =`);
  expect([name, start >= 0]).toEqual([name, true]);
  const body = text.slice(start, text.indexOf(";", start));
  return [...body.matchAll(/\|\s*"([A-Z_]+)"/g)].map(([, code]) => code ?? "");
}

/** Each family's codes as migration 39's CHECK lists them, in order. */
function checkLists(): Record<string, string[]> {
  const sql = readFileSync(MIGRATION, "utf8").replace(/--[^\n]*/g, "");
  const check = sql.slice(sql.indexOf('ADD CONSTRAINT "work_defects_code_check"'));
  const lists: Record<string, string[]> = {};
  for (const [, family, codes] of check.matchAll(/"family" = '(\w+)' AND "code" IN \(([^)]*)\)/g)) {
    lists[family ?? ""] = [...(codes ?? "").matchAll(/'(\w+)'/g)].map(([, code]) => code ?? "");
  }
  return lists;
}

const record = (over: Partial<Record<keyof WorkDefectRecord, unknown>> = {}): WorkDefectRecord =>
  ({
    organizationId: "org_a",
    step: "COMPOSITION",
    subjectId: "ver_a",
    family: "COMPOSITION_EXECUTION",
    code: "CLEAN_MASTER_MISSING",
    ...over,
  }) as WorkDefectRecord;

describe("the work defects' closed codes", () => {
  it("lists each family's union exactly, by type", () => {
    expectTypeOf<(typeof WORK_DEFECT_CODES.COMPOSITION_PLAN)[number]>().toEqualTypeOf<
      DeliverableCompositionDefectCode
    >();
    expectTypeOf<(typeof WORK_DEFECT_CODES.COMPOSITION_EXECUTION)[number]>().toEqualTypeOf<
      DeliverableCompositionExecutionDefectCode
    >();
    expectTypeOf<(typeof WORK_DEFECT_CODES.DELIVERABLE_VALIDATION)[number]>().toEqualTypeOf<
      DeliverableValidationDefectCode
    >();
    expectTypeOf<(typeof WORK_DEFECT_CODES.DELIVERABLE_SETTLEMENT)[number]>().toEqualTypeOf<
      DeliverableSettlementDefectCode
    >();
    expectTypeOf<WorkDefectFamily>().toEqualTypeOf<(typeof WORK_DEFECT_FAMILIES)[number]>();
    // @ts-expect-error A code is closed by its family: CLEAN_MASTER_MISSING is composition execution's.
    const wrong: WorkDefect = { family: "DELIVERABLE_VALIDATION", code: "CLEAN_MASTER_MISSING" };
    expect(isWorkDefectRecord(record(wrong))).toBe(false);
  });

  it("lists each family's union exactly, member by member and in order, as its file writes it", () => {
    for (const family of WORK_DEFECT_FAMILIES) {
      const [file, name] = UNIONS[family];
      expect([family, [...WORK_DEFECT_CODES[family]]]).toEqual([family, unionMembers(file, name)]);
    }
    expect(Object.keys(WORK_DEFECT_CODES)).toEqual([...WORK_DEFECT_FAMILIES]);
  });

  it("is what migration 39's CHECK lists, pair by pair", () => {
    const lists = checkLists();
    expect(Object.keys(lists)).toEqual([...WORK_DEFECT_FAMILIES]);
    for (const family of WORK_DEFECT_FAMILIES) {
      expect([family, lists[family]]).toEqual([family, [...WORK_DEFECT_CODES[family]]]);
    }
    // One code is in two families; the CHECK and the record check judge the pair, not the code.
    expect(WORK_DEFECT_CODES.COMPOSITION_PLAN).toContain("CURRENT_DELIVERABLE_POINTER_MOVED");
    expect(WORK_DEFECT_CODES.COMPOSITION_EXECUTION).toContain("CURRENT_DELIVERABLE_POINTER_MOVED");
  });

  it("names the steps that record by the worker's step names", () => {
    expect([...WORK_DEFECT_STEPS]).toEqual(["COMPOSITION_PLAN", "COMPOSITION", "DELIVERABLE_VALIDATION"]);
  });
});

describe("the record check", () => {
  it("takes every family with each of its own codes", () => {
    for (const family of WORK_DEFECT_FAMILIES) {
      for (const code of WORK_DEFECT_CODES[family]) {
        expect([family, code, isWorkDefectRecord(record({ family, code }))]).toEqual([family, code, true]);
      }
    }
  });

  it("refuses a code under another family, an unknown value, and an empty scope", () => {
    for (const over of [
      { family: "DELIVERABLE_VALIDATION", code: "CLEAN_MASTER_MISSING" },
      { family: "DELIVERABLE_SETTLEMENT", code: "CURRENT_DELIVERABLE_POINTER_MOVED" },
      { code: "clean_master_missing" },
      { code: "CLEAN_MASTER_MISSING " },
      { family: "COMPOSITION" },
      { family: "toString" },
      { step: "MEDIA_VALIDATION" },
      { organizationId: "" },
      { subjectId: "" },
      { organizationId: 7 },
    ]) {
      expect([over, isWorkDefectRecord(record(over))]).toEqual([over, false]);
    }
    for (const value of [null, undefined, "COMPOSITION", 7]) {
      expect([value, isWorkDefectRecord(value as unknown as WorkDefectRecord)]).toEqual([value, false]);
      expect(() => assertWorkDefectRecord(value as unknown as WorkDefectRecord)).toThrow(
        expect.objectContaining({ code: "VALIDATION_FAILED" }),
      );
    }
  });

  it("throws with a fixed message that names no value", () => {
    expect(() => assertWorkDefectRecord(record())).not.toThrow();
    const thrown = (() => {
      try {
        assertWorkDefectRecord(record({ code: "SECRET_LOOKING_VALUE", subjectId: "ver_hidden" }));
      } catch (error) {
        return error;
      }
      return null;
    })();
    expect(thrown).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(String((thrown as Error).message)).not.toMatch(/SECRET|ver_hidden|org_a/);
  });
});
