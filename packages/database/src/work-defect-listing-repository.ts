/**
 * The operator's listing of work defects (PT-16c, ADR-0248): the table's one reader.
 *
 * The read and its audit entries share one transaction, as the invoicing export's do (ADR-0069 Decision 5): an
 * organization is audited exactly when its records are returned, and nothing is returned unless every audit entry was
 * written. It reads through Prisma's model, by `findMany` alone; nothing here writes the table.
 */

import type { PrismaClient } from "@prisma/client";
import {
  WORK_DEFECT_LISTED_AUDIT_ACTION,
  assertWorkDefectRecord,
  type ListedWorkDefect,
  type WorkDefectListing,
} from "@app/domain";

export function createWorkDefectListingRepository(prisma: PrismaClient): WorkDefectListing {
  return {
    listForOperator({ since, organizationId, operator }) {
      return prisma.$transaction(async (tx) => {
        const rows = await tx.workDefect.findMany({
          where: { createdAt: { gte: since }, ...(organizationId === null ? {} : { organizationId }) },
          select: { organizationId: true, step: true, subjectId: true, family: true, code: true, createdAt: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        // A row the domain would refuse stops the listing before anything is audited, so its step, family and code
        // are closed values; the ids are the writers' own rows' ids, which get no shape bound (ADR-0243 Decision 2).
        const defects = rows.map((row) => {
          const defect = row as ListedWorkDefect;
          assertWorkDefectRecord(defect);
          return defect;
        });

        const counts = new Map<string, number>();
        for (const defect of defects) counts.set(defect.organizationId, (counts.get(defect.organizationId) ?? 0) + 1);
        for (const [listed, count] of counts) {
          await tx.auditLog.create({
            data: {
              organizationId: listed,
              actorUserId: null,
              action: WORK_DEFECT_LISTED_AUDIT_ACTION,
              resourceType: "organization",
              resourceId: listed,
              metadata: { operator: operator.name.trim(), reason: operator.reason.trim(), count },
            },
            // The id alone is read back, so a role that runs it needs no other column of the audit log (ADR-0205).
            select: { id: true },
          });
        }
        return defects;
      });
    },
  };
}
