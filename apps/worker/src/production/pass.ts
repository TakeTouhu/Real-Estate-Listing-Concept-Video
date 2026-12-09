import { createWorkDefectRepository, getPrismaClient } from "@app/database";
import type { Logger } from "@app/observability";
import { AppError, randomId, type AppErrorCode } from "@app/shared";
import {
  PRODUCTION_COMPOSE_PROGRAM,
  PRODUCTION_PROBE_PROGRAM,
  createDefaultProcessRunner,
  type ProcessRunner,
} from "@app/storage/managed-output-steps";
import { FINAL_VALIDATION, MEDIA_VALIDATION, tally, type PassCount } from "../tally";
import { assembleProductionWorker, type ProductionWorker } from "./assembly";
import { WORKER_STEPS, workerContext, type WorkerStep } from "./context";
import { WORKER_EXIT_CODES, type WorkerExitCode, type WorkerStartAccepted } from "./start-check";

/**
 * The production worker's one pass (ADR-0245): each of the eight steps' `runOnce` once, in the fixed order of
 * `WORKER_STEPS`, with the pass size, and then it ends. It never runs a second round, asks again, waits or starts
 * itself: the next pass is whatever runs the command again. Reached only from `main.ts`, after a start the check
 * accepts, which none is until a route exists (ADR-0237 Decision 3).
 */

/** The only two programs the worker launches (ADR-0239): any other is refused before it is launched. */
const PROGRAMS: ReadonlySet<string> = new Set([PRODUCTION_COMPOSE_PROGRAM, PRODUCTION_PROBE_PROGRAM]);

/** `runner` for the two programs alone: any other is answered as a launch that failed, and never launched. */
export function twoProgramRunner(runner: ProcessRunner): ProcessRunner {
  return {
    run: (input) => (PROGRAMS.has(input.program) ? runner.run(input) : Promise.resolve({ kind: "LAUNCH_FAILED" })),
  };
}

/** Only the method the pass calls on each step, so a test can stand in for each. */
export type WorkerPassSteps = { readonly [K in keyof ProductionWorker]: Pick<ProductionWorker[K], "runOnce"> };

export type WorkerPassCounts = Readonly<Partial<Record<WorkerStep, PassCount>>>;

/** How a pass ended: every step run once, or a step threw and those after it did not run. */
export type WorkerPassReport =
  | { readonly kind: "FINISHED"; readonly counts: WorkerPassCounts }
  /** Only an `AppError`'s code is kept: no other text of the error. */
  | {
      readonly kind: "STOPPED";
      readonly step: WorkerStep;
      readonly code: AppErrorCode | null;
      readonly counts: WorkerPassCounts;
    };

type StepPass = (steps: WorkerPassSteps, items: number, correlation: () => string) => Promise<PassCount>;

/** Each step's one call and its count, as the development pipeline command counts it (ADR-0108 Decision 4). */
const STEP_PASSES: Readonly<Record<WorkerStep, StepPass>> = {
  reconciliation: async (steps, items, correlation) => {
    const context = workerContext("reconciliation", correlation());
    const report = await steps.reconciliation.runOnce({ limit: items, context });
    return { changed: report.staleUncertaintyEntered + report.exhausted, failed: 0 };
  },
  attempt_failure_settlement: async (steps, items) => {
    const report = await steps.attemptFailureSettlement.runOnce(items);
    return { changed: report.settled, failed: report.failed };
  },
  failed_job_scene_closure: async (steps, items) => {
    const report = await steps.failedJobSceneClosure.runOnce(items);
    return { changed: report.closed, failed: report.failed };
  },
  media_validation: async (steps, items) => {
    const { outcomes } = await steps.mediaValidation.runOnce(items);
    return tally(outcomes.map(({ outcome }) => MEDIA_VALIDATION[outcome.kind]));
  },
  scene_delivery: async (steps, items) => {
    const report = await steps.sceneDelivery.runOnce(items);
    return { changed: report.delivered, failed: 0 };
  },
  composition_plan: async (steps, items) => {
    const report = await steps.compositionPlan.runOnce(items);
    return { changed: report.planned, failed: report.failed };
  },
  composition: async (steps, items) => {
    const report = await steps.composition.runOnce(items);
    // A refused composition ends its job and frees its place, so it moved a row too.
    return {
      changed: report.finalized + report.blocked,
      failed: report.deferred + report.leaseLost + report.unsupportedTarget + report.failed,
    };
  },
  deliverable_validation: async (steps, items, correlation) => {
    const context = workerContext("deliverable_validation", correlation());
    const { outcomes } = await steps.deliverableValidation.runOnce(items, context);
    return tally(outcomes.map(({ outcome }) => FINAL_VALIDATION[outcome.kind]));
  },
};

/** The code an error carries, if it is an `AppError`'s: never its text. */
function codeOf(error: unknown): AppErrorCode | null {
  return error instanceof AppError ? error.code : null;
}

/**
 * Run each step once, in order, with `items` each. An item a step could not handle is counted and left to its lease
 * or retry delay; a step that throws stops the pass there.
 */
export async function runWorkerPass(
  steps: WorkerPassSteps,
  items: number,
  nextId: (prefix: string) => string,
): Promise<WorkerPassReport> {
  const counts: Partial<Record<WorkerStep, PassCount>> = {};
  for (const step of WORKER_STEPS) {
    try {
      counts[step] = await STEP_PASSES[step](steps, items, () => nextId("corr"));
    } catch (error) {
      return { kind: "STOPPED", step, code: codeOf(error), counts };
    }
  }
  return { kind: "FINISHED", counts };
}

/**
 * Build the production worker on this start's values and run one pass. One line ends it: `worker pass finished` with
 * each step's counts, exit code 0, or `worker pass stopped` with the step that threw, if any, an `AppError`'s code or
 * `null`, and the counts so far, exit code 3. The process runner is built here, once, and given to the assembly alone;
 * the database client is closed whatever happens.
 */
export async function runProductionPass(
  accepted: WorkerStartAccepted,
  logger: Pick<Logger, "info" | "error">,
): Promise<WorkerExitCode> {
  let prisma: ReturnType<typeof getPrismaClient> | undefined;
  try {
    prisma = getPrismaClient();
    const steps = assembleProductionWorker(accepted.env, {
      prisma,
      processes: twoProgramRunner(createDefaultProcessRunner()),
      policy: accepted.policy,
      work: accepted.work,
      clock: () => Date.now(),
      nextId: randomId,
      recorder: createWorkDefectRepository(prisma),
    });
    const report = await runWorkerPass(steps, accepted.passItems, randomId);
    if (report.kind === "FINISHED") {
      logger.info("worker pass finished", { counts: report.counts });
      return WORKER_EXIT_CODES.done;
    }
    logger.error("worker pass stopped", { step: report.step, code: report.code, counts: report.counts });
    return WORKER_EXIT_CODES.passStopped;
  } catch (error) {
    logger.error("worker pass stopped", { step: null, code: codeOf(error), counts: {} });
    return WORKER_EXIT_CODES.passStopped;
  } finally {
    await prisma?.$disconnect().catch(() => undefined);
  }
}
