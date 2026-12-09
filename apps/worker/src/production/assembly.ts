import {
  createAttemptFailureSettlementRepository,
  createDeliverableCompositionExecutionRepository,
  createDeliverableCompositionPlanRepository,
  createDeliverableValidationRepository,
  createFailedJobSceneClosureRepository,
  createMediaValidationLifecycleRepository,
  createReconciliationRepository,
  createSubmissionOutcomeRepository,
  createValidatedSceneDeliveryRepository,
  type PrismaClient,
} from "@app/database";
import {
  AttemptFailureSettlementRunner,
  CompositionPlanRunner,
  DeliverableCompositionRunner,
  DeliverableValidationRunner,
  FailedJobSceneClosureRunner,
  MediaValidationLifecycleRunner,
  ValidatedSceneDeliveryRunner,
  createReconciliationMaintenance,
  createReconciliationService,
  createSubmissionOutcomeService,
  epochMillis,
  type ReconciliationPolicy,
  type WorkDefectRecorder,
} from "@app/domain";
import { AppError } from "@app/shared";
import {
  FfprobeCleanMasterInspector,
  FfprobeMediaProbe,
  PRODUCTION_COMPOSE_PROGRAM,
  PRODUCTION_PROBE_PROGRAM,
  S3ManagedOutputMediaValidator,
  createCleanMasterStore,
  createDeliverableCompositionSourceMaterializer,
  createDeliverableOutputPublisher,
  createFfmpegDeliverableComposer,
  nodeManagedOutputTempFileFactory,
  type ProcessRunner,
} from "@app/storage/managed-output-steps";
import { workerContext, type WorkerStep } from "./context";
import { WORKER_DISCLOSURE_DIRECTORY } from "./start-check";
import { createWorkerStore, type WorkerStoreEnv } from "./store";

/**
 * The production worker's assembly (ADR-0239): the eight provider-neutral steps, built and handed back, never run.
 * Nothing here reaches a provider's route: no launch, submission, provider output or media failure resolution.
 * Every value its runners are built with is given, with no default: the database, the process runner, the
 * reconciliation policy, each lease and retry delay, the clock and the id source; the pass size is the pass's.
 * The composer's, the probes' and the validator's own limits keep their merged defaults (C-11). Its own constants
 * are the two programs' absolute paths and the image's disclosure directory.
 * The store is built here, once (ADR-0238 Decision 2). The defect recorder is required: the composition plan,
 * composition and the final validation each record the defects they catch through it (ADR-0244).
 */

/** A lease and a retry delay, in milliseconds, each checked by its runner's own validator. */
export interface WorkerWorkValue {
  readonly leaseMs: number;
  readonly retryDelayMs: number;
}

/** The work values of the three steps that hold a lease: none has a default here. */
export interface WorkerWorkValues {
  readonly mediaValidation: WorkerWorkValue;
  readonly composition: WorkerWorkValue;
  readonly deliverableValidation: WorkerWorkValue;
}

export interface ProductionWorkerDeps {
  readonly prisma: PrismaClient;
  /** Launches the composer's and the probe's programs. */
  readonly processes: ProcessRunner;
  /** The validated policy reconciliation maintenance sweeps on: the start check's, from its two settings. */
  readonly policy: ReconciliationPolicy;
  readonly work: WorkerWorkValues;
  /** Milliseconds since the epoch. */
  readonly clock: () => number;
  /** A new id under `prefix`. */
  readonly nextId: (prefix: string) => string;
  /** Records the defects of the composition plan, composition and the final validation (ADR-0244). */
  readonly recorder: WorkDefectRecorder;
}

/** The eight steps, in the order work flows; deliverable validation and maintenance take their context per pass. */
export type ProductionWorker = ReturnType<typeof assembleProductionWorker>;

const DEPENDENCIES = ["prisma", "processes", "policy", "work", "clock", "nextId", "recorder"] as const;
const WORK_STEPS = ["mediaValidation", "composition", "deliverableValidation"] as const;

/** Refuses a missing dependency or work value by its name: a runner would put its own default in its place. */
function refuseMissing(deps: ProductionWorkerDeps): void {
  const missing = (name: string) => new AppError("CONFIGURATION_ERROR", `The production worker needs ${name}`);
  for (const name of DEPENDENCIES) if (deps[name] === undefined || deps[name] === null) throw missing(name);
  for (const step of WORK_STEPS) {
    const value: Partial<WorkerWorkValue> | undefined = deps.work[step];
    if (value?.leaseMs == null) throw missing(`${step}.leaseMs`);
    if (value.retryDelayMs == null) throw missing(`${step}.retryDelayMs`);
  }
}

/**
 * Build the production worker's eight steps. Refused before anything is built when a dependency or work value is
 * missing, and by the store unless both `NODE_ENV` values say production and Google's bucket alone is set.
 */
export function assembleProductionWorker(env: WorkerStoreEnv, deps: ProductionWorkerDeps) {
  refuseMissing(deps);
  const { prisma, processes: runner, policy, work, clock, nextId, recorder } = deps;
  const store = createWorkerStore(env);
  const context = (step: WorkerStep) => () => workerContext(step, nextId("corr"));
  const submissionClock = { now: () => epochMillis(clock()) };
  const reconciliation = createReconciliationRepository(prisma);
  // One validator reads both a clip and a composed video back from the store.
  const validator = new S3ManagedOutputMediaValidator(
    { bucket: store.bucket },
    { reader: store.objectClient, probe: new FfprobeMediaProbe({ programPath: PRODUCTION_PROBE_PROGRAM }, { runner }) },
  );
  const io = { client: store.objectClient, tempFiles: nodeManagedOutputTempFileFactory };
  const bucket = { bucket: store.bucket };

  return {
    reconciliation: createReconciliationMaintenance({
      reconciliation,
      clock: submissionClock,
      reconciliationService: createReconciliationService({ reconciliation, clock: submissionClock }),
      submissionOutcomes: createSubmissionOutcomeService({
        outcomes: createSubmissionOutcomeRepository(prisma),
        clock: submissionClock,
        policy,
      }),
      policy,
    }),
    attemptFailureSettlement: new AttemptFailureSettlementRunner({
      repository: createAttemptFailureSettlementRepository(prisma),
      clock: () => epochMillis(clock()),
      context: context("attempt_failure_settlement"),
    }),
    failedJobSceneClosure: new FailedJobSceneClosureRunner({
      repository: createFailedJobSceneClosureRepository(prisma),
      clock: () => epochMillis(clock()),
      context: context("failed_job_scene_closure"),
    }),
    mediaValidation: new MediaValidationLifecycleRunner(
      { leaseMs: work.mediaValidation.leaseMs, retryDelayMs: work.mediaValidation.retryDelayMs },
      {
        repository: createMediaValidationLifecycleRepository(prisma),
        validator,
        clock,
        leaseTokens: { next: () => nextId("mvlease") },
      },
    ),
    sceneDelivery: new ValidatedSceneDeliveryRunner({
      repository: createValidatedSceneDeliveryRepository(prisma),
      context: context("scene_delivery"),
    }),
    compositionPlan: new CompositionPlanRunner({
      repository: createDeliverableCompositionPlanRepository(prisma),
      ids: { nextDeliverableVersionId: () => nextId("gdv") },
      context: context("composition_plan"),
      recorder,
    }),
    composition: new DeliverableCompositionRunner({
      repository: createDeliverableCompositionExecutionRepository(prisma),
      materializer: createDeliverableCompositionSourceMaterializer(io, bucket),
      composer: createFfmpegDeliverableComposer(
        { runner },
        { programPath: PRODUCTION_COMPOSE_PROGRAM, disclosureLayerDirectory: WORKER_DISCLOSURE_DIRECTORY },
      ),
      publisher: createDeliverableOutputPublisher(io, bucket),
      cleanMasterStore: createCleanMasterStore(io, bucket),
      cleanMasterInspector: new FfprobeCleanMasterInspector({ programPath: PRODUCTION_PROBE_PROGRAM }, { runner }),
      clock,
      context: context("composition"),
      leaseMs: work.composition.leaseMs,
      retryDelayMs: work.composition.retryDelayMs,
      recorder,
    }),
    deliverableValidation: new DeliverableValidationRunner(
      { leaseMs: work.deliverableValidation.leaseMs, retryDelayMs: work.deliverableValidation.retryDelayMs },
      {
        repository: createDeliverableValidationRepository(prisma),
        validator,
        clock,
        leaseTokens: { next: () => nextId("dvlease") },
        recorder,
      },
    ),
  };
}
