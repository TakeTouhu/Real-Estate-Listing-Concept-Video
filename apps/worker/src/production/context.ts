import { sanitizeTransitionMetadata, type TransitionContext } from "@app/domain";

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
