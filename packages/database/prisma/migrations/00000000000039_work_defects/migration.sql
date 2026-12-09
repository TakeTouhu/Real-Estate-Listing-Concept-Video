-- PT-16a — the work-defects table (ADR-0243).
--
--   work_defects   one row each time a step first sees one of its closed
--                  defect codes on a subject: the organization, the step,
--                  the subject's id, the family and the code
--
-- A new table and two new enums only. No existing row is read, updated or
-- deleted, and migrations 0 through 38 are not touched. No explicit
-- transaction and no CONCURRENTLY: the table is empty when its indexes are
-- made (ADR-0193).
--
-- A row is written once, by INSERT ... ON CONFLICT DO NOTHING on the unique
-- key, and never updated or deleted; that is held in code, not here, as for
-- generation_transition_events. There is no foreign key and no free-text
-- column. The CHECK below holds each (family, code) pair to the family's own
-- closed codes, so a code is never stored alone or under another family; a
-- unit test holds its lists equal to the domain's unions. Prisma cannot
-- express it, so the schema drift check does not see it.

-- CreateEnum
CREATE TYPE "WorkDefectStep" AS ENUM ('COMPOSITION_PLAN', 'COMPOSITION', 'DELIVERABLE_VALIDATION');

-- CreateEnum
CREATE TYPE "WorkDefectFamily" AS ENUM (
    'COMPOSITION_PLAN', 'COMPOSITION_EXECUTION', 'DELIVERABLE_VALIDATION', 'DELIVERABLE_SETTLEMENT');

-- CreateTable
CREATE TABLE "work_defects" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "step" "WorkDefectStep" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "family" "WorkDefectFamily" NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "work_defects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "work_defects_createdAt_idx" ON "work_defects"("createdAt");

-- CreateIndex
CREATE INDEX "work_defects_organizationId_createdAt_idx" ON "work_defects"("organizationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "work_defects_step_subjectId_family_code_key"
    ON "work_defects"("step", "subjectId", "family", "code");

-- Each family's closed codes, in the order of its domain union.
ALTER TABLE "work_defects"
  ADD CONSTRAINT "work_defects_code_check"
  CHECK (
    ("family" = 'COMPOSITION_PLAN' AND "code" IN (
      'PARTIAL_PLAN_STATE', 'SOURCE_RECEIPT_BINDING_CONFLICT', 'PLAN_INPUT_ORDER_INVALID',
      'CURRENT_DELIVERABLE_POINTER_MOVED'))
    OR ("family" = 'COMPOSITION_EXECUTION' AND "code" IN (
      'PLAN_SOURCE_DISAGREEMENT', 'PLAN_NOT_EXECUTABLE', 'PARTIAL_COMPOSITION_STATE', 'OUTPUT_RECEIPT_CONFLICT',
      'CLEAN_MASTER_RECEIPT_CONFLICT', 'CLEAN_MASTER_RECEIPT_MISSING', 'CLEAN_MASTER_MISSING',
      'COMPOSITION_BLOCK_CONFLICT', 'CURRENT_DELIVERABLE_POINTER_MOVED'))
    OR ("family" = 'DELIVERABLE_VALIDATION' AND "code" IN (
      'COMPOSITION_NOT_VERIFIED', 'COMPOSITION_RECEIPT_INCOMPLETE', 'VALIDATION_RECEIPT_CONFLICT',
      'VALIDATION_VERDICT_CONFLICT', 'PARTIAL_PUBLICATION_STATE', 'FOREIGN_DELIVERABLE_VERSION',
      'RESERVATION_NOT_CONSUMABLE', 'RESERVATION_FUNDING_INCOMPLETE', 'DISCLOSURE_NOT_DRAWN',
      'CLEAN_MASTER_NOT_RECORDED', 'VALID_FACTS_OFF_PLAN', 'OFF_PLAN_VERDICT_ON_PLAN', 'VALIDATOR_RESULT_MALFORMED',
      'VALIDATOR_FAILED', 'PERSISTED_RECORD_MALFORMED'))
    OR ("family" = 'DELIVERABLE_SETTLEMENT' AND "code" IN (
      'RESERVATION_NOT_SETTLEABLE', 'SETTLEMENT_INCOMPLETE', 'SETTLEMENT_LOST_UNDER_LOCK'))
  );
