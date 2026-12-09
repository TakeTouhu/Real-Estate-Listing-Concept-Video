import { randomUUID } from "node:crypto";
import { assertWorkDefectRecord, type WorkDefectRecord, type WorkDefectRecorder } from "@app/domain";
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
 * Nothing calls it yet: the runners' catches are PT-16b's, and the read is the operator command of PT-16c.
 */
export function createWorkDefectRepository(prisma: PrismaClient): WorkDefectRecorder {
  return {
    async record(defect: WorkDefectRecord): Promise<void> {
      assertWorkDefectRecord(defect);
      await prisma.$executeRaw`
        INSERT INTO "work_defects" ("id", "organizationId", "step", "subjectId", "family", "code", "createdAt")
        VALUES (
          ${`wdf_${randomUUID()}`},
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
