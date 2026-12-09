import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  AttemptFailureSettlementRunner,
  CompositionPlanRunner,
  DEFAULT_COMPOSITION_LEASE_MS,
  DEFAULT_COMPOSITION_RETRY_DELAY_MS,
  DEFAULT_DELIVERABLE_VALIDATION_LEASE_MS,
  DEFAULT_DELIVERABLE_VALIDATION_RETRY_DELAY_MS,
  DEFAULT_MEDIA_VALIDATION_LEASE_MS,
  DEFAULT_MEDIA_VALIDATION_RETRY_DELAY_MS,
  DeliverableCompositionRunner,
  DeliverableValidationRunner,
  FailedJobSceneClosureRunner,
  MediaValidationLifecycleRunner,
  ValidatedSceneDeliveryRunner,
  validateReconciliationPolicy,
  type WorkDefectRecorder,
} from "@app/domain";
import { AppError } from "@app/shared";
import { NonProductionAdapterError } from "@app/storage";
import { assembleProductionWorker, type ProductionWorkerDeps, type WorkerWorkValues } from "./assembly";
import { WORKER_STEPS, workerContext } from "./context";
import type { WorkerStartAccepted } from "./start-check";
import { createWorkerStore, type WorkerStoreEnv } from "./store";

/**
 * The production worker's assembly (ADR-0239). Every step is built, never run: building one queries nothing, launches
 * nothing and asks nothing of the store. The store is the real factory's, read through a spy on it.
 */
vi.mock("./store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./store")>();
  return { ...real, createWorkerStore: vi.fn(real.createWorkerStore) };
});

/** Never connected to: building the steps queries nothing. */
const prisma = new PrismaClient({ datasourceUrl: "postgresql://unused:unused@localhost:1/unused" });
const ENV: WorkerStoreEnv = { NODE_ENV: "production", GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects" };
const POLICY_VALUES = { reconciliationWindowMs: 3_600_000, staleSubmittingAfterMs: 900_000 };
const policy = validateReconciliationPolicy(POLICY_VALUES);
if (!policy.ok) throw new Error("the test's policy is invalid");
/** Stand-ins: the runners' own development values, which the production worker never takes by default. */
const WORK: WorkerWorkValues = {
  mediaValidation: {
    leaseMs: DEFAULT_MEDIA_VALIDATION_LEASE_MS,
    retryDelayMs: DEFAULT_MEDIA_VALIDATION_RETRY_DELAY_MS,
  },
  composition: { leaseMs: DEFAULT_COMPOSITION_LEASE_MS, retryDelayMs: DEFAULT_COMPOSITION_RETRY_DELAY_MS },
  deliverableValidation: {
    leaseMs: DEFAULT_DELIVERABLE_VALIDATION_LEASE_MS,
    retryDelayMs: DEFAULT_DELIVERABLE_VALIDATION_RETRY_DELAY_MS,
  },
};
const run = vi.fn();
/** Never called: building the steps records nothing. */
const recorder: WorkDefectRecorder = { record: vi.fn() };

function deps(overrides: Partial<Record<keyof ProductionWorkerDeps, unknown>> = {}): ProductionWorkerDeps {
  const given = {
    prisma,
    processes: { run },
    policy: policy.ok ? policy.policy : null,
    work: WORK,
    clock: () => 0,
    nextId: (prefix: string) => `${prefix}_1`,
    recorder,
    ...overrides,
  };
  return given as ProductionWorkerDeps;
}

beforeEach(() => {
  vi.mocked(createWorkerStore).mockClear();
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the production worker's assembly", () => {
  it("builds the eight steps on one store, and runs none", () => {
    const worker = assembleProductionWorker(ENV, deps());
    expect(Object.entries(worker).map(([key, step]) => [key, step.constructor.name])).toEqual([
      ["reconciliation", "Object"],
      ["attemptFailureSettlement", AttemptFailureSettlementRunner.name],
      ["failedJobSceneClosure", FailedJobSceneClosureRunner.name],
      ["mediaValidation", MediaValidationLifecycleRunner.name],
      ["sceneDelivery", ValidatedSceneDeliveryRunner.name],
      ["compositionPlan", CompositionPlanRunner.name],
      ["composition", DeliverableCompositionRunner.name],
      ["deliverableValidation", DeliverableValidationRunner.name],
    ]);
    expect(typeof worker.reconciliation.runOnce).toBe("function");
    expect(vi.mocked(createWorkerStore).mock.calls).toEqual([[ENV]]);
    expect(run).not.toHaveBeenCalled();
    expect(recorder.record).not.toHaveBeenCalled();
  });

  it("is refused by the store unless both NODE_ENV values say production and Google's bucket alone is set", () => {
    const refused = expect.objectContaining({ code: "CONFIGURATION_ERROR" });
    expect(() => assembleProductionWorker({ ...ENV, NODE_ENV: "development" }, deps())).toThrow(refused);
    const endpoint = { ...ENV, GOOGLE_CLOUD_STORAGE_ENDPOINT: "https://storage.example.test" };
    expect(() => assembleProductionWorker(endpoint, deps())).toThrow(NonProductionAdapterError);
    vi.stubEnv("NODE_ENV", "test");
    expect(() => assembleProductionWorker(ENV, deps())).toThrow(refused);
  });

  it.each(["prisma", "processes", "policy", "work", "clock", "nextId", "recorder"] as const)(
    "refuses a missing %s before anything is built",
    (name) => {
      for (const missing of [undefined, null]) {
        expect(() => assembleProductionWorker(ENV, deps({ [name]: missing }))).toThrow(
          `The production worker needs ${name}`,
        );
      }
      expect(createWorkerStore).not.toHaveBeenCalled();
    },
  );

  const VALUES = Object.keys(WORK).flatMap((step) => [`${step}.leaseMs`, `${step}.retryDelayMs`]);

  it.each(VALUES)("refuses a missing %s, which a runner would default", (path) => {
    const [step = "", value = ""] = path.split(".");
    for (const missing of [undefined, null]) {
      const work = { ...WORK, [step]: { ...WORK[step as keyof WorkerWorkValues], [value]: missing } };
      expect(() => assembleProductionWorker(ENV, deps({ work }))).toThrow(`The production worker needs ${path}`);
    }
    expect(createWorkerStore).not.toHaveBeenCalled();
  });

  /** Each runner's validator names its own step and value, so a value handed to another runner is caught. */
  const REFUSALS: Record<string, string> = {
    "mediaValidation.leaseMs": "Media validation lease must",
    "mediaValidation.retryDelayMs": "Media validation retry delay must",
    "composition.leaseMs": "Composition lease must",
    "composition.retryDelayMs": "Composition retry delay must",
    "deliverableValidation.leaseMs": "Deliverable validation lease must",
    "deliverableValidation.retryDelayMs": "Deliverable validation retry delay must",
  };

  it.each(VALUES)("hands %s to its own runner, whose validator refuses it out of range", (path) => {
    const [step = "", value = ""] = path.split(".");
    const work = { ...WORK, [step]: { ...WORK[step as keyof WorkerWorkValues], [value]: 0 } };
    expect(() => assembleProductionWorker(ENV, deps({ work }))).toThrow(AppError);
    const refusal = new RegExp(`^${REFUSALS[path] ?? "no refusal named"} `);
    expect(() => assembleProductionWorker(ENV, deps({ work }))).toThrow(refusal);
  });

  it("takes the policy the start check accepts, validated by the domain (ADR-0241)", () => {
    expectTypeOf<WorkerStartAccepted["policy"]>().toEqualTypeOf<ProductionWorkerDeps["policy"]>();
    expectTypeOf<WorkerStartAccepted["env"]>().toMatchTypeOf<WorkerStoreEnv>();
  });

  it("takes the lease and retry values the start check accepts, in the shape of its work (ADR-0242)", () => {
    expectTypeOf<WorkerStartAccepted["work"]>().toEqualTypeOf<ProductionWorkerDeps["work"]>();
  });

  it("gives each runner the lease and retry values the start check accepted, and no default", async () => {
    /** Fixtures, none a runner's own default: no value here is the owner's (ADR-0242). */
    const settings = {
      NODE_ENV: "production",
      RECONCILIATION_WINDOW_MS: "3600000",
      STALE_SUBMITTING_AFTER_MS: "900000",
      WORKER_PASS_ITEMS: "3",
      MEDIA_VALIDATION_LEASE_MS: "600000",
      MEDIA_VALIDATION_RETRY_DELAY_MS: "60000",
      COMPOSITION_LEASE_MS: "3600000",
      COMPOSITION_RETRY_DELAY_MS: "120000",
      DELIVERABLE_VALIDATION_LEASE_MS: "1200000",
      DELIVERABLE_VALIDATION_RETRY_DELAY_MS: "180000",
    };
    const given: Record<string, unknown> = {};
    let work: unknown = null;
    vi.resetModules();
    vi.doMock("@app/domain", async (importOriginal) => {
      const real = await importOriginal<typeof import("@app/domain")>();
      type Media = ConstructorParameters<typeof real.MediaValidationLifecycleRunner>;
      type Composition = ConstructorParameters<typeof real.DeliverableCompositionRunner>;
      type Validation = ConstructorParameters<typeof real.DeliverableValidationRunner>;
      return {
        ...real,
        MediaValidationLifecycleRunner: class extends real.MediaValidationLifecycleRunner {
          constructor(...args: Media) {
            super(...args);
            given.mediaValidation = args[0];
          }
        },
        DeliverableCompositionRunner: class extends real.DeliverableCompositionRunner {
          constructor(...args: Composition) {
            super(...args);
            given.composition = { leaseMs: args[0].leaseMs, retryDelayMs: args[0].retryDelayMs };
          }
        },
        DeliverableValidationRunner: class extends real.DeliverableValidationRunner {
          constructor(...args: Validation) {
            super(...args);
            given.deliverableValidation = args[0];
          }
        },
      };
    });
    try {
      // The start check and the assembly loaded again together, so the policy is the domain's own as loaded here.
      const { workerEnvSchema } = await import("@app/shared");
      const accepted = (await import("./start-check")).acceptedWorkerStart(workerEnvSchema.parse(settings));
      if (accepted === null) throw new Error("the test's settings are refused");
      work = accepted.work;
      (await import("./assembly")).assembleProductionWorker(ENV, deps({ policy: accepted.policy, work }));
    } finally {
      vi.doUnmock("@app/domain");
      vi.resetModules();
    }
    expect(given).toEqual(work);
    expect(given).toEqual({
      mediaValidation: { leaseMs: 600_000, retryDelayMs: 60_000 },
      composition: { leaseMs: 3_600_000, retryDelayMs: 120_000 },
      deliverableValidation: { leaseMs: 1_200_000, retryDelayMs: 180_000 },
    });
  });

  it("requires the defect recorder by its type, and gives that one to I, J and G alone (ADR-0244)", async () => {
    expectTypeOf<Pick<ProductionWorkerDeps, "recorder">>().toEqualTypeOf<{ readonly recorder: WorkDefectRecorder }>();
    const given: Record<string, unknown> = {};
    vi.resetModules();
    vi.doMock("@app/domain", async (importOriginal) => {
      const real = await importOriginal<typeof import("@app/domain")>();
      type Plan = ConstructorParameters<typeof real.CompositionPlanRunner>;
      type Composition = ConstructorParameters<typeof real.DeliverableCompositionRunner>;
      type Validation = ConstructorParameters<typeof real.DeliverableValidationRunner>;
      return {
        ...real,
        CompositionPlanRunner: class extends real.CompositionPlanRunner {
          constructor(...args: Plan) {
            super(...args);
            given.compositionPlan = args[0].recorder;
          }
        },
        DeliverableCompositionRunner: class extends real.DeliverableCompositionRunner {
          constructor(...args: Composition) {
            super(...args);
            given.composition = args[0].recorder;
          }
        },
        DeliverableValidationRunner: class extends real.DeliverableValidationRunner {
          constructor(...args: Validation) {
            super(...args);
            given.deliverableValidation = args[1].recorder;
          }
        },
      };
    });
    try {
      // The policy validated by the domain as loaded here, which is the one the assembly checks it against.
      const reloaded = (await import("@app/domain")).validateReconciliationPolicy(POLICY_VALUES);
      const policyHere = reloaded.ok ? reloaded.policy : null;
      (await import("./assembly")).assembleProductionWorker(ENV, deps({ policy: policyHere }));
    } finally {
      vi.doUnmock("@app/domain");
      vi.resetModules();
    }
    expect(given).toEqual({ compositionPlan: recorder, composition: recorder, deliverableValidation: recorder });
    for (const step of Object.values(given)) expect(step).toBe(recorder);
    const text = readFileSync(join(__dirname, "assembly.ts"), "utf8").replace(/\/\/[^\n]*/g, " ");
    expect(text.match(/^ +recorder,$/gm)).toHaveLength(3);
  });

  it("gives the composer and both probes the absolute programs, and loads no route, launcher or kit", () => {
    const text = readFileSync(join(__dirname, "assembly.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/[^\n]*/g, " ");
    expect(text.match(/programPath: [A-Z_]+/g)).toEqual([
      "programPath: PRODUCTION_PROBE_PROGRAM",
      "programPath: PRODUCTION_COMPOSE_PROGRAM",
      "programPath: PRODUCTION_PROBE_PROGRAM",
    ]);
    expect(text).toContain("disclosureLayerDirectory: WORKER_DISCLOSURE_DIRECTORY");
    expect(text).not.toContain("createDefaultProcessRunner");
    expect([...text.matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual([
      "@app/database",
      "@app/domain",
      "@app/shared",
      "@app/storage/managed-output-steps",
      "./context",
      "./start-check",
      "./store",
    ]);
  });
});

describe("the worker's transition contexts", () => {
  it("lists the eight steps in the order work flows", () => {
    expect(WORKER_STEPS).toEqual([
      "reconciliation",
      "attempt_failure_settlement",
      "failed_job_scene_closure",
      "media_validation",
      "scene_delivery",
      "composition_plan",
      "composition",
      "deliverable_validation",
    ]);
  });

  it("names each transition worker.<step>, with the correlation it is given", () => {
    expect(workerContext("composition", "corr_1")).toEqual({
      actorType: "WORKER",
      actorUserId: null,
      correlationId: "corr_1",
      causationId: null,
      reasonCode: null,
      eventType: "worker.composition",
      metadata: {},
    });
  });
});
