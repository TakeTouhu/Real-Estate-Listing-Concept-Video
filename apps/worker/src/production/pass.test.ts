import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MaintenanceBatchReport } from "@app/domain";
import { AppError, loadWorkerEnv } from "@app/shared";
import { createWorkDefectRepository, getPrismaClient } from "@app/database";
import {
  PRODUCTION_COMPOSE_PROGRAM,
  PRODUCTION_PROBE_PROGRAM,
  createDefaultProcessRunner,
  type ProcessRunInput,
} from "@app/storage/managed-output-steps";
import { assembleProductionWorker } from "./assembly";
import { WORKER_STEPS, workerContext, type WorkerStep } from "./context";
import { runProductionPass, runWorkerPass, twoProgramRunner, type WorkerPassSteps } from "./pass";
import { acceptedWorkerStart } from "./start-check";

/**
 * The production worker's one pass (ADR-0245): each step once, in order, then the end; a throw stops it with a code.
 * The database client, the process runner, the repository and the assembly are spies; nothing is connected to.
 */
const built = vi.hoisted(() => ({
  prisma: { $disconnect: vi.fn<() => Promise<void>>() },
  runner: { run: vi.fn<(input: ProcessRunInput) => Promise<{ kind: "EXITED"; exitCode: 0; stdout: "" }>>() },
  recorder: { record: vi.fn() },
}));
vi.mock("@app/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@app/database")>()),
  getPrismaClient: vi.fn(() => built.prisma),
  createWorkDefectRepository: vi.fn(() => built.recorder),
}));
vi.mock("@app/storage/managed-output-steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@app/storage/managed-output-steps")>()),
  createDefaultProcessRunner: vi.fn(() => built.runner),
}));
vi.mock("./assembly", () => ({ assembleProductionWorker: vi.fn() }));

const loaded = loadWorkerEnv({
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://worker@db.internal:5432/never-shown?sslmode=require&sslaccept=strict&sslcert=/ca.pem",
  GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects",
  // Fixtures: no value here is the owner's (ADR-0241, ADR-0242).
  RECONCILIATION_WINDOW_MS: "3600000",
  STALE_SUBMITTING_AFTER_MS: "900000",
  WORKER_PASS_ITEMS: "3",
  MEDIA_VALIDATION_LEASE_MS: "600000",
  MEDIA_VALIDATION_RETRY_DELAY_MS: "60000",
  COMPOSITION_LEASE_MS: "3600000",
  COMPOSITION_RETRY_DELAY_MS: "120000",
  DELIVERABLE_VALIDATION_LEASE_MS: "1200000",
  DELIVERABLE_VALIDATION_RETRY_DELAY_MS: "180000",
});
const accepted = loaded.ok ? acceptedWorkerStart(loaded.env) : null;
if (accepted === null) throw new Error("the test's start is not accepted");

const MAINTENANCE = { staleUncertaintyEntered: 1, exhausted: 1 } as MaintenanceBatchReport;
const VALID = { outcome: { kind: "VALID" } };
const RELEASED = { outcome: { kind: "RELEASED" } };
const PUBLISHED = { outcome: { kind: "PUBLISHED_AND_CONSUMED" } };
const COMPOSED = { finalized: 1, blocked: 1, deferred: 1, leaseLost: 0, unsupportedTarget: 0, failed: 0 };

let calls: [WorkerStep, ...unknown[]][] = [];
let lines: { level: string; message: string; fields: unknown }[] = [];
const logger = {
  info: (message: string, fields?: unknown) => void lines.push({ level: "info", message, fields }),
  error: (message: string, fields?: unknown) => void lines.push({ level: "error", message, fields }),
};

/** Steps that record each call and answer with one report each; `throwing` throws `error` instead. */
function steps(throwing?: WorkerStep, error: unknown = new AppError("CONFIGURATION_ERROR", "never-shown")) {
  const step =
    (name: WorkerStep, report: unknown) =>
    (...input: unknown[]) => {
      calls.push([name, ...input]);
      return name === throwing ? Promise.reject(error) : Promise.resolve(report);
    };
  return {
    reconciliation: { runOnce: step("reconciliation", MAINTENANCE) },
    attemptFailureSettlement: { runOnce: step("attempt_failure_settlement", { settled: 2, failed: 1 }) },
    failedJobSceneClosure: { runOnce: step("failed_job_scene_closure", { closed: 3, failed: 0 }) },
    mediaValidation: { runOnce: step("media_validation", { outcomes: [VALID, RELEASED] }) },
    sceneDelivery: { runOnce: step("scene_delivery", { delivered: 4 }) },
    compositionPlan: { runOnce: step("composition_plan", { planned: 1, failed: 1 }) },
    composition: { runOnce: step("composition", COMPOSED) },
    deliverableValidation: { runOnce: step("deliverable_validation", { outcomes: [PUBLISHED] }) },
  } as unknown as WorkerPassSteps;
}

const COUNTS = {
  reconciliation: { changed: 2, failed: 0 },
  attempt_failure_settlement: { changed: 2, failed: 1 },
  failed_job_scene_closure: { changed: 3, failed: 0 },
  media_validation: { changed: 1, failed: 1 },
  scene_delivery: { changed: 4, failed: 0 },
  composition_plan: { changed: 1, failed: 1 },
  composition: { changed: 2, failed: 1 },
  deliverable_validation: { changed: 1, failed: 0 },
};

type Assembler = typeof assembleProductionWorker;
type Assembled = ReturnType<Assembler>;

let ids = 0;
const nextId = (prefix: string) => `${prefix}_${(ids += 1)}`;

beforeEach(() => {
  calls = [];
  lines = [];
  ids = 0;
  built.prisma.$disconnect.mockReset().mockResolvedValue(undefined);
  built.runner.run.mockReset().mockResolvedValue({ kind: "EXITED", exitCode: 0, stdout: "" });
  vi.mocked(assembleProductionWorker).mockReset().mockReturnValue(steps() as Assembled);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("one pass", () => {
  it("runs each step's runOnce once, in the fixed order, with the pass size, and then ends", async () => {
    const report = await runWorkerPass(steps(), 3, nextId);
    expect(calls).toEqual([
      ["reconciliation", { limit: 3, context: workerContext("reconciliation", "corr_1") }],
      ["attempt_failure_settlement", 3],
      ["failed_job_scene_closure", 3],
      ["media_validation", 3],
      ["scene_delivery", 3],
      ["composition_plan", 3],
      ["composition", 3],
      ["deliverable_validation", 3, workerContext("deliverable_validation", "corr_2")],
    ]);
    expect(calls.map(([step]) => step)).toEqual([...WORKER_STEPS]);
    expect(report).toEqual({ kind: "FINISHED", counts: COUNTS });
  });

  it.each([...WORKER_STEPS])("stops at %s when it throws, running none after it, keeping only a code", async (at) => {
    const report = await runWorkerPass(steps(at), 3, nextId);
    const ran = WORKER_STEPS.slice(0, WORKER_STEPS.indexOf(at) + 1);
    expect(calls.map(([step]) => step)).toEqual(ran);
    const counts = Object.fromEntries(ran.slice(0, -1).map((step) => [step, COUNTS[step]]));
    expect(report).toEqual({ kind: "STOPPED", step: at, code: "CONFIGURATION_ERROR", counts });
    expect(JSON.stringify(report)).not.toContain("never-shown");
  });

  it("keeps no code of an error that is not an AppError", async () => {
    const report = await runWorkerPass(steps("composition", new Error("never-shown")), 3, nextId);
    expect(report).toMatchObject({ kind: "STOPPED", step: "composition", code: null });
  });
});

describe("the two programs", () => {
  const input = (program: string): ProcessRunInput => ({ program, args: ["-v"], timeoutMs: 1, maxStdoutBytes: 1 });

  it("launches the two absolute programs, and answers any other as a launch that failed", async () => {
    const runner = twoProgramRunner(built.runner);
    for (const program of [PRODUCTION_COMPOSE_PROGRAM, PRODUCTION_PROBE_PROGRAM]) {
      await expect(runner.run(input(program))).resolves.toMatchObject({ kind: "EXITED" });
    }
    for (const program of ["ffmpeg", "/usr/local/bin/ffmpeg", "/bin/sh", "", `${PRODUCTION_COMPOSE_PROGRAM} `]) {
      await expect(runner.run(input(program))).resolves.toEqual({ kind: "LAUNCH_FAILED" });
    }
    expect(built.runner.run.mock.calls.map(([{ program }]) => program)).toEqual([
      PRODUCTION_COMPOSE_PROGRAM,
      PRODUCTION_PROBE_PROGRAM,
    ]);
  });
});

describe("the production pass", () => {
  it("builds the runner once and gives it, wrapped, with the values and recorder, to the assembly", async () => {
    expect(await runProductionPass(accepted, logger)).toBe(0);
    expect(vi.mocked(getPrismaClient)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createDefaultProcessRunner)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createWorkDefectRepository).mock.calls).toEqual([[built.prisma]]);
    const [[env, deps]] = vi.mocked(assembleProductionWorker).mock.calls as [Parameters<Assembler>];
    expect(env).toBe(accepted.env);
    expect(deps).toMatchObject({ prisma: built.prisma, policy: accepted.policy, work: accepted.work });
    expect(deps.recorder).toBe(built.recorder);
    expect(deps.processes).not.toBe(built.runner);
    const shell = { program: "/bin/sh", args: [], timeoutMs: 1, maxStdoutBytes: 1 };
    await expect(deps.processes.run(shell)).resolves.toEqual({ kind: "LAUNCH_FAILED" });
    expect(built.runner.run).not.toHaveBeenCalled();
    expect(calls.map(([step]) => step)).toEqual([...WORKER_STEPS]);
    expect(calls[1]).toEqual(["attempt_failure_settlement", accepted.passItems]);
    expect(lines).toEqual([{ level: "info", message: "worker pass finished", fields: { counts: COUNTS } }]);
    expect(built.prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it("ends a pass a step stopped with one line of the step and the code alone, exit code 3", async () => {
    const thrown = new AppError("PROVIDER_ERROR", "never-shown at /secret/path");
    vi.mocked(assembleProductionWorker).mockReturnValue(steps("composition_plan", thrown) as Assembled);
    expect(await runProductionPass(accepted, logger)).toBe(3);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "error", message: "worker pass stopped" });
    expect(lines[0]?.fields).toMatchObject({ step: "composition_plan", code: "PROVIDER_ERROR" });
    expect(Object.keys(lines[0]?.fields ?? {})).toEqual(["step", "code", "counts"]);
    expect(JSON.stringify(lines)).not.toMatch(/never-shown|secret|stack/);
    expect(built.prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it("ends a pass whose build throws with no step, exit code 3, and still closes the client", async () => {
    vi.mocked(assembleProductionWorker).mockImplementation(() => {
      throw new Error("never-shown");
    });
    built.prisma.$disconnect.mockRejectedValue(new Error("never-shown either"));
    expect(await runProductionPass(accepted, logger)).toBe(3);
    expect(calls).toEqual([]);
    expect(lines).toEqual([
      { level: "error", message: "worker pass stopped", fields: { step: null, code: null, counts: {} } },
    ]);
    expect(built.prisma.$disconnect).toHaveBeenCalledTimes(1);
  });
});
