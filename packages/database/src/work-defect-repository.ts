import { assertWorkDefectRecord, type WorkDefectRecord, type WorkDefectRecorder } from "@app/domain";
import { randomId } from "@app/shared";
import type { PrismaClient } from "@prisma/client";

/**
 * The work-defects table's one writer (PT-16a, ADR-0243): insert once, never update or delete.
 *
 * One statement in its own write, outside any transaction of the step that saw the defect. `ON CONFLICT DO NOTHING`
 * on the record's key, `(step, subjectId, family, code)`, so a defect seen again every lease period keeps its first
 * row and writes nothing more, and a second writer racing the first neither fails nor writes a second row. The
 * values are bound as parameters by Prisma's tagged template; nothing is interpolated. Migration 39's CHECK refuses a
 * code outside its family even if the domain's check were passed by.
 *
 * The composition plan's, composition's and the final validation's catches call it (PT-16b, ADR-0244): the
 * development assembly builds it and the production assembly requires one. The operator's listing reads the table
 * through Prisma's model, in `work-defect-listing-repository.ts` (PT-16c, ADR-0248).
 */
export function createWorkDefectRepository(prisma: PrismaClient): WorkDefectRecorder {
  return {
    async record(defect: WorkDefectRecord): Promise<void> {
      assertWorkDefectRecord(defect);
      await prisma.$executeRaw`
        INSERT INTO "work_defects" ("id", "organizationId", "step", "subjectId", "family", "code", "createdAt")
        VALUES (
          ${randomId("wdf")},
          ${defect.organizationId},
          ${defect.step}::"WorkDefectStep",
          ${defect.subjectId},
          ${defect.family}::"WorkDefectFamily",
          ${defect.code},
          CURRENT_TIMESTAMP
        )
        ON CONFLICT ("step", "subjectId", "family", "code") DO NOTHING
      `;
    },
  };
}
