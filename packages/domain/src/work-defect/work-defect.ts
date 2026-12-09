import { AppError } from "@app/shared";
import type { DeliverableCompositionDefectCode } from "../deliverable-composition/plan";
import type { DeliverableCompositionExecutionDefectCode } from "../deliverable-composition-execution/durable";
import type { DeliverableSettlementDefectCode } from "../deliverable-settlement/settlement";
import type { DeliverableValidationDefectCode } from "../deliverable-validation/durable";

/**
 * A work defect's record (ADR-0243): a step saw one of its closed defect codes on a subject, once, at `createdAt`.
 * Only closed values are kept; no message, key, URL, payload or customer text exists to keep. The composition plan,
 * composition and the final validation record theirs (PT-16b, ADR-0244); nothing reads one yet (PT-16c).
 */

/** The steps that record, by the worker's step names: the composition plan (I), composition (J), validation (G). */
export const WORK_DEFECT_STEPS = ["COMPOSITION_PLAN", "COMPOSITION", "DELIVERABLE_VALIDATION"] as const;
export type WorkDefectStep = (typeof WORK_DEFECT_STEPS)[number];

/** Each family's closed codes: the union of the defect class it is named for. */
interface WorkDefectCodeOf {
  COMPOSITION_PLAN: DeliverableCompositionDefectCode;
  COMPOSITION_EXECUTION: DeliverableCompositionExecutionDefectCode;
  DELIVERABLE_VALIDATION: DeliverableValidationDefectCode;
  DELIVERABLE_SETTLEMENT: DeliverableSettlementDefectCode;
}
export type WorkDefectFamily = keyof WorkDefectCodeOf;

export const WORK_DEFECT_FAMILIES = [
  "COMPOSITION_PLAN",
  "COMPOSITION_EXECUTION",
  "DELIVERABLE_VALIDATION",
  "DELIVERABLE_SETTLEMENT",
] as const satisfies readonly WorkDefectFamily[];

/** One key per member: the compiler refuses a missing member and an extra key, so each list is its union. */
type Members<U extends string> = { readonly [K in U]: true };

const listOf = <U extends string>(members: Members<U>): readonly U[] => Object.freeze(Object.keys(members) as U[]);

const COMPOSITION_PLAN: Members<DeliverableCompositionDefectCode> = {
  PARTIAL_PLAN_STATE: true,
  SOURCE_RECEIPT_BINDING_CONFLICT: true,
  PLAN_INPUT_ORDER_INVALID: true,
  CURRENT_DELIVERABLE_POINTER_MOVED: true,
};

const COMPOSITION_EXECUTION: Members<DeliverableCompositionExecutionDefectCode> = {
  PLAN_SOURCE_DISAGREEMENT: true,
  PLAN_NOT_EXECUTABLE: true,
  PARTIAL_COMPOSITION_STATE: true,
  OUTPUT_RECEIPT_CONFLICT: true,
  CLEAN_MASTER_RECEIPT_CONFLICT: true,
  CLEAN_MASTER_RECEIPT_MISSING: true,
  CLEAN_MASTER_MISSING: true,
  COMPOSITION_BLOCK_CONFLICT: true,
  CURRENT_DELIVERABLE_POINTER_MOVED: true,
};

const DELIVERABLE_VALIDATION: Members<DeliverableValidationDefectCode> = {
  COMPOSITION_NOT_VERIFIED: true,
  COMPOSITION_RECEIPT_INCOMPLETE: true,
  VALIDATION_RECEIPT_CONFLICT: true,
  VALIDATION_VERDICT_CONFLICT: true,
  PARTIAL_PUBLICATION_STATE: true,
  FOREIGN_DELIVERABLE_VERSION: true,
  RESERVATION_NOT_CONSUMABLE: true,
  RESERVATION_FUNDING_INCOMPLETE: true,
  DISCLOSURE_NOT_DRAWN: true,
  CLEAN_MASTER_NOT_RECORDED: true,
  VALID_FACTS_OFF_PLAN: true,
  OFF_PLAN_VERDICT_ON_PLAN: true,
  VALIDATOR_RESULT_MALFORMED: true,
  VALIDATOR_FAILED: true,
  PERSISTED_RECORD_MALFORMED: true,
};

const DELIVERABLE_SETTLEMENT: Members<DeliverableSettlementDefectCode> = {
  RESERVATION_NOT_SETTLEABLE: true,
  SETTLEMENT_INCOMPLETE: true,
  SETTLEMENT_LOST_UNDER_LOCK: true,
};

/** Each family's closed codes, in the order of its union; migration 39's CHECK lists exactly these pairs. */
export const WORK_DEFECT_CODES: { readonly [F in WorkDefectFamily]: readonly WorkDefectCodeOf[F][] } = Object.freeze({
  COMPOSITION_PLAN: listOf(COMPOSITION_PLAN),
  COMPOSITION_EXECUTION: listOf(COMPOSITION_EXECUTION),
  DELIVERABLE_VALIDATION: listOf(DELIVERABLE_VALIDATION),
  DELIVERABLE_SETTLEMENT: listOf(DELIVERABLE_SETTLEMENT),
});

/** A family with one of its own codes: a code is closed by its family, never alone. */
export type WorkDefect = {
  [F in WorkDefectFamily]: { readonly family: F; readonly code: WorkDefectCodeOf[F] };
}[WorkDefectFamily];

/** What a step records: the defect, the step, the row it was working on, and that row's organization. */
export type WorkDefectRecord = WorkDefect & {
  /** From the scoped candidate the step was given; never read from the defect. */
  readonly organizationId: string;
  readonly step: WorkDefectStep;
  /** The step's own row: the job for the composition plan, the deliverable version for J and G. */
  readonly subjectId: string;
};

/**
 * Records a work defect once: a repeat of the same step, subject, family and code writes nothing (ADR-0243). Kept,
 * never updated or deleted; whether its subject is still held is read from the subject.
 */
export interface WorkDefectRecorder {
  record(defect: WorkDefectRecord): Promise<void>;
}

const isOneOf = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const isId = (value: unknown): boolean => typeof value === "string" && value.length > 0;

/** Whether `value` is a record of closed values, its code one of its family's own; a non-object is refused too. */
export function isWorkDefectRecord(value: WorkDefectRecord): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { organizationId, step, subjectId, family, code } = value as Readonly<Record<keyof WorkDefectRecord, unknown>>;
  if (!isId(organizationId) || !isId(subjectId) || !isOneOf(WORK_DEFECT_STEPS, step)) return false;
  return isOneOf(WORK_DEFECT_FAMILIES, family) && isOneOf(WORK_DEFECT_CODES[family as WorkDefectFamily], code);
}

/** Refuses anything {@link isWorkDefectRecord} refuses, with a fixed message that names no value. */
export function assertWorkDefectRecord(value: WorkDefectRecord): void {
  if (!isWorkDefectRecord(value)) {
    throw new AppError("VALIDATION_FAILED", "A work defect record must hold closed values and a non-empty scope");
  }
}

/**
 * Offers a defect a step caught to the recorder, in its own write after the step's failed transaction rolled back
 * (ADR-0244). Nothing is written without a recorder or a defect. A recorder that throws is swallowed with nothing of
 * its error kept, since a database error can carry the statement's values (S13); the step's sweep goes on unchanged,
 * and the same defect is offered again when its subject is next taken up: the composition plan's on a later pass,
 * composition's and the final validation's a lease period later.
 */
export async function offerWorkDefect(
  recorder: WorkDefectRecorder | undefined,
  scope: Pick<WorkDefectRecord, "organizationId" | "step" | "subjectId">,
  defect: WorkDefect | null,
): Promise<void> {
  if (recorder === undefined || defect === null) return;
  try {
    await recorder.record({ ...scope, ...defect });
  } catch {
    // Swallowed on purpose, and nothing of it is kept.
  }
}
