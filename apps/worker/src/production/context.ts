import {
  MAX_ATTEMPT_FAILURE_SETTLEMENT_BATCH_SIZE,
  MAX_COMPOSITION_BATCH_SIZE,
  MAX_COMPOSITION_PLAN_BATCH_SIZE,
  MAX_DELIVERABLE_VALIDATION_BATCH_SIZE,
  MAX_FAILED_JOB_SCENE_CLOSURE_BATCH_SIZE,
  MAX_MEDIA_VALIDATION_BATCH_SIZE,
  MAX_RECONCILIATION_MAINTENANCE_BATCH_SIZE,
  MAX_SCENE_DELIVERY_BATCH_SIZE,
  sanitizeTransitionMetadata,
  type TransitionContext,
} from "@app/domain";

/**
 * The production worker's eight steps, in the order work flows (ADR-0108 Decision 2), less launch, submission,
 * provider output and media failure resolution, which reach a provider's route (ADR-0239 Decision 1).
 */
export const WORKER_STEPS = [
  "reconciliation",
  "attempt_failure_settlement",
  "failed_job_scene_closure",
  "media_validation",
  "scene_delivery",
  "composition_plan",
  "composition",
  "deliverable_validation",
] as const;

export type WorkerStep = (typeof WORKER_STEPS)[number];

/**
 * Each step's own merged ceiling, named and never copied: the limit its `runOnce` checks on the items it is given,
 * reconciliation's per category.
 */
export const WORKER_STEP_CEILINGS: Readonly<Record<WorkerStep, number>> = {
  reconciliation: MAX_RECONCILIATION_MAINTENANCE_BATCH_SIZE,
  attempt_failure_settlement: MAX_ATTEMPT_FAILURE_SETTLEMENT_BATCH_SIZE,
  failed_job_scene_closure: MAX_FAILED_JOB_SCENE_CLOSURE_BATCH_SIZE,
  media_validation: MAX_MEDIA_VALIDATION_BATCH_SIZE,
  scene_delivery: MAX_SCENE_DELIVERY_BATCH_SIZE,
  composition_plan: MAX_COMPOSITION_PLAN_BATCH_SIZE,
  composition: MAX_COMPOSITION_BATCH_SIZE,
  deliverable_validation: MAX_DELIVERABLE_VALIDATION_BATCH_SIZE,
};

/** The most items a pass may give each step (C-10, F14): the smallest of the eight steps' own ceilings. */
export const WORKER_PASS_ITEMS_CEILING = Math.min(...WORKER_STEPS.map((step) => WORKER_STEP_CEILINGS[step]));

/** The worker's context for one transition of `step`: `worker.<step>`, with the correlation it is given. */
export function workerContext(step: WorkerStep, correlationId: string): TransitionContext {
  return {
    actorType: "WORKER",
    actorUserId: null,
    correlationId,
    causationId: null,
    reasonCode: null,
    eventType: `worker.${step}`,
    metadata: sanitizeTransitionMetadata({}),
  };
}
