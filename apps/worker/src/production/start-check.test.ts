import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DISCLOSURE_LAYER_ASSETS,
  isReconciliationPolicy,
  MAX_COMPOSITION_LEASE_MS,
  MAX_COMPOSITION_RETRY_DELAY_MS,
  MAX_DELIVERABLE_VALIDATION_LEASE_MS,
  MAX_DELIVERABLE_VALIDATION_RETRY_DELAY_MS,
  MAX_MEDIA_VALIDATION_LEASE_MS,
  MAX_MEDIA_VALIDATION_RETRY_DELAY_MS,
  MAX_RECONCILIATION_WINDOW_MS,
  validateCompositionLeaseMs,
  validateCompositionRetryDelayMs,
  validateDeliverableValidationLeaseMs,
  validateDeliverableValidationRetryDelayMs,
  validateMediaValidationLeaseMs,
  validateMediaValidationRetryDelayMs,
  validateAttemptFailureSettlementBatchLimit,
  validateCompositionBatchLimit,
  validateCompositionPlanBatchLimit,
  validateDeliverableValidationBatchLimit,
  validateFailedJobSceneClosureBatchLimit,
  validateMediaValidationBatchLimit,
  validateReconciliationMaintenanceLimit,
  validateSceneDeliveryBatchLimit,
} from "@app/domain";
import { createLogger } from "@app/observability";
import {
  loadWorkerEnv,
  WORKER_ENV_VARIABLES,
  WORKER_WORK_SETTINGS,
  workerEnvSchema,
  type WorkerEnvResult,
} from "@app/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disclosureLayersAreReviewed } from "@app/storage/disclosure-check";
import { WORKER_PASS_ITEMS_CEILING, WORKER_STEP_CEILINGS, WORKER_STEPS, type WorkerStep } from "./context";
import {
  acceptedWorkerStart,
  checkWorkerStart,
  passItemsAccepted,
  reportWorkerStartRefusal,
  setWorkerExitCode,
  WORKER_DISCLOSURE_DIRECTORY,
  WORKER_EXIT_CODES,
  workerStartProblems,
  type WorkerExitCode,
  type WorkerStartRefusal,
} from "./start-check";

const ASSETS = join(__dirname, "..", "..", "..", "..", "assets", "disclosure");
const TLS = "?sslmode=require&sslaccept=strict&sslcert=/etc/ssl/ca.pem";
/** The pass's settings, as fixtures: no value here is the owner's (ADR-0241). */
const PASS = { RECONCILIATION_WINDOW_MS: "3600000", STALE_SUBMITTING_AFTER_MS: "900000", WORKER_PASS_ITEMS: "3" };
/** The lease and retry settings, as fixtures, none a runner's own default: no value here is the owner's (ADR-0242). */
const WORK = {
  MEDIA_VALIDATION_LEASE_MS: "600000",
  MEDIA_VALIDATION_RETRY_DELAY_MS: "60000",
  COMPOSITION_LEASE_MS: "3600000",
  COMPOSITION_RETRY_DELAY_MS: "120000",
  DELIVERABLE_VALIDATION_LEASE_MS: "1200000",
  DELIVERABLE_VALIDATION_RETRY_DELAY_MS: "180000",
};
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: `postgresql://worker@db.internal:5432/vtv${TLS}`,
  GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects",
  ...PASS,
  ...WORK,
};

/** The problems of a start with `settings`, the process's own NODE_ENV being `ambient`. */
function problemsOf(ambient: string, settings: Record<string, string>, reviewed = true): WorkerStartRefusal {
  vi.stubEnv("NODE_ENV", ambient);
  return workerStartProblems(loadWorkerEnv(settings), reviewed);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("workerStartProblems (ADR-0237)", () => {
  it("refuses a complete production start for want of a route, and for nothing else", () => {
    expect(problemsOf("production", PRODUCTION)).toEqual({ problems: ["NO_PRODUCTION_ROUTE"], variables: [] });
  });

  it("refuses the worker-image job's fake production environment for want of a route alone (ADR-0247)", () => {
    // The file the job's third refusal writes, read from the workflow; NODE_ENV is the image's own.
    const ci = readFileSync(join(__dirname, "..", "..", "..", "..", ".github", "workflows", "ci.yml"), "utf8");
    const job = ci.slice(ci.indexOf("\n  worker-image:\n"), ci.indexOf("\n  migrate-image:\n"));
    const tls = /^ {10}tls='([^']+)'$/m.exec(job)?.[1] ?? "";
    const file = job.slice(job.indexOf("\n          {\n"), job.indexOf('} > "$RUNNER_TEMP/worker.env"'));
    const lines = [...file.matchAll(/^ {12}echo (["'])(\w+)=(.*)\1$/gm)];
    const settings = Object.fromEntries(lines.map(([, , name = "", value = ""]) => [name, value.replace("$tls", tls)]));
    const unset = ["NODE_ENV", "GOOGLE_CLOUD_STORAGE_ENDPOINT"];
    expect(Object.keys(settings)).toEqual(WORKER_ENV_VARIABLES.filter((name) => !unset.includes(name)));
    expect(problemsOf("production", { NODE_ENV: "production", ...settings })).toEqual({
      problems: ["NO_PRODUCTION_ROUTE"],
      variables: [],
    });
  });

  it("is not lifted by any provider setting", () => {
    const route = { VIDEO_PROVIDER: "wavespeed", WAVESPEED_API_KEY: "stand-in-key" };
    expect(problemsOf("production", { ...PRODUCTION, ...route })).toEqual({
      problems: ["NO_PRODUCTION_ROUTE"],
      variables: [],
    });
  });

  it("starts in production only where both NODE_ENV values say so", () => {
    const development = { DATABASE_URL: "postgresql://worker@localhost:5432/vtv" };
    expect(problemsOf("development", development).problems).toEqual([
      "NOT_PRODUCTION",
      "STORAGE_NOT_GOOGLE",
      "NO_PRODUCTION_ROUTE",
    ]);
    expect(problemsOf("test", PRODUCTION).problems).toEqual(["NODE_ENV_MISMATCH", "NO_PRODUCTION_ROUTE"]);
    expect(problemsOf("production", development).problems).toEqual([
      "NODE_ENV_MISMATCH",
      "STORAGE_NOT_GOOGLE",
      "NO_PRODUCTION_ROUTE",
    ]);
  });

  it("lets the ambient value decide alone when the configured one cannot be read", () => {
    const unreadable = { ...PRODUCTION, NODE_ENV: "prod" };
    expect(problemsOf("production", unreadable)).toEqual({
      problems: ["ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE"],
      variables: ["NODE_ENV"],
    });
    expect(problemsOf("test", unreadable).problems).toEqual([
      "NOT_PRODUCTION",
      "ENVIRONMENT_INVALID",
      "NO_PRODUCTION_ROUTE",
    ]);
  });

  it("names the settings an invalid environment refuses, and only the worker schema's keys", () => {
    const invalid = { ...PRODUCTION, DATABASE_URL: "postgresql://worker@db.internal:5432/vtv", NODE_DEBUG: "https" };
    const refusal = problemsOf("production", { ...invalid, SESSION_SECRET: "x", UNKNOWN_SETTING: "y" });
    expect(refusal).toEqual({ problems: ["ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE"], variables: ["DATABASE_URL"] });
    const keys: readonly string[] = Object.keys(workerEnvSchema.shape);
    expect(refusal.variables.every((name) => keys.includes(name))).toBe(true);
    expect(problemsOf("production", { ...PRODUCTION, NODE_DEBUG: "https" })).toEqual({
      problems: ["ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE"],
      variables: [],
    });
  });

  it("refuses an unset database address and a store that is not Google's own, each alone and together", () => {
    const { DATABASE_URL: _address, GOOGLE_CLOUD_STORAGE_BUCKET: _bucket, ...neither } = PRODUCTION;
    expect(problemsOf("production", { ...PRODUCTION, DATABASE_URL: "" }).variables).toEqual(["DATABASE_URL"]);
    const noAddress = { ...neither, GOOGLE_CLOUD_STORAGE_BUCKET: PRODUCTION.GOOGLE_CLOUD_STORAGE_BUCKET };
    expect(problemsOf("production", noAddress).problems).toEqual(["DATABASE_URL_UNSET", "NO_PRODUCTION_ROUTE"]);
    const emulator = { GOOGLE_CLOUD_STORAGE_BUCKET: "b-1", GOOGLE_CLOUD_STORAGE_ENDPOINT: "http://127.0.0.1:4443" };
    const local = { NODE_ENV: "test", DATABASE_URL: "postgresql://worker@localhost:5432/vtv", ...emulator };
    expect(problemsOf("production", local).problems).toEqual([
      "NODE_ENV_MISMATCH",
      "STORAGE_NOT_GOOGLE",
      "NO_PRODUCTION_ROUTE",
    ]);
    expect(problemsOf("production", { ...neither, DATABASE_URL: PRODUCTION.DATABASE_URL }).problems).toEqual([
      "STORAGE_NOT_GOOGLE",
      "NO_PRODUCTION_ROUTE",
    ]);
    expect(problemsOf("production", neither).problems).toEqual([
      "DATABASE_URL_UNSET",
      "STORAGE_NOT_GOOGLE",
      "NO_PRODUCTION_ROUTE",
    ]);
  });

  it("refuses disclosure images that are not the reviewed ones", () => {
    expect(problemsOf("production", PRODUCTION, false).problems).toEqual([
      "NO_PRODUCTION_ROUTE",
      "DISCLOSURE_ASSETS_INVALID",
    ]);
  });

  it("reports every rule together", () => {
    expect(problemsOf("test", { NODE_ENV: "production", LOG_LEVEL: "loud" }, false)).toEqual({
      problems: ["NODE_ENV_MISMATCH", "ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE", "DISCLOSURE_ASSETS_INVALID"],
      variables: ["LOG_LEVEL"],
    });
    expect(problemsOf("development", { NODE_ENV: "development" }, false).problems).toEqual([
      "NOT_PRODUCTION",
      "DATABASE_URL_UNSET",
      "STORAGE_NOT_GOOGLE",
      "NO_PRODUCTION_ROUTE",
      "DISCLOSURE_ASSETS_INVALID",
    ]);
  });
});

describe("the pass's settings at start (ADR-0241)", () => {
  const unsafe = String(Number.MAX_SAFE_INTEGER + 2);

  it("refuses each of the policy validator's closed reasons, and names it", () => {
    const windowMs = String(MAX_RECONCILIATION_WINDOW_MS);
    const cases = [
      [{ RECONCILIATION_WINDOW_MS: unsafe }, "RECONCILIATION_WINDOW_NOT_POSITIVE"],
      [{ RECONCILIATION_WINDOW_MS: String(MAX_RECONCILIATION_WINDOW_MS + 1) }, "RECONCILIATION_WINDOW_TOO_LONG"],
      [{ STALE_SUBMITTING_AFTER_MS: unsafe }, "STALE_THRESHOLD_NOT_POSITIVE"],
      [
        { RECONCILIATION_WINDOW_MS: windowMs, STALE_SUBMITTING_AFTER_MS: windowMs },
        "STALE_THRESHOLD_NOT_BEFORE_RECONCILIATION_DEADLINE",
      ],
    ] as const;
    for (const [settings, policyReason] of cases) {
      expect(problemsOf("production", { ...PRODUCTION, ...settings })).toEqual({
        problems: ["RECONCILIATION_POLICY_INVALID", "NO_PRODUCTION_ROUTE"],
        variables: [],
        policyReason,
      });
    }
    const stale = String(MAX_RECONCILIATION_WINDOW_MS - 1);
    const longest = { RECONCILIATION_WINDOW_MS: windowMs, STALE_SUBMITTING_AFTER_MS: stale };
    expect(problemsOf("production", { ...PRODUCTION, ...longest }).problems).toEqual(["NO_PRODUCTION_ROUTE"]);
  });

  it("takes a pass size from 1 to the smallest of the eight steps' own ceilings, and nothing else", () => {
    for (const items of ["1", String(WORKER_PASS_ITEMS_CEILING)]) {
      expect(problemsOf("production", { ...PRODUCTION, WORKER_PASS_ITEMS: items }).problems).toEqual([
        "NO_PRODUCTION_ROUTE",
      ]);
    }
    for (const items of [String(WORKER_PASS_ITEMS_CEILING + 1), unsafe]) {
      expect(problemsOf("production", { ...PRODUCTION, WORKER_PASS_ITEMS: items })).toEqual({
        problems: ["PASS_ITEMS_INVALID", "NO_PRODUCTION_ROUTE"],
        variables: [],
      });
    }
    expect([0, 1.5, Number.NaN].map(passItemsAccepted)).toEqual([false, false, false]);
  });

  it("refuses each setting unset in production by its name, and needs none outside it", () => {
    for (const name of Object.keys(PASS)) {
      const { [name]: _unset, ...rest } = PRODUCTION as Record<string, string>;
      expect(problemsOf("production", rest)).toEqual({
        problems: ["ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE"],
        variables: [name],
      });
    }
    expect(problemsOf("test", { NODE_ENV: "test", DATABASE_URL: "postgresql://worker@localhost:5432/vtv" })).toEqual({
      problems: ["NOT_PRODUCTION", "STORAGE_NOT_GOOGLE", "NO_PRODUCTION_ROUTE"],
      variables: [],
    });
  });

  it("reports both problems together, after the store's and before the route's", () => {
    const both = { ...PRODUCTION, STALE_SUBMITTING_AFTER_MS: "3600000", WORKER_PASS_ITEMS: unsafe };
    expect(problemsOf("production", { ...both, GOOGLE_CLOUD_STORAGE_BUCKET: "" }).problems).toEqual([
      "ENVIRONMENT_INVALID",
      "NO_PRODUCTION_ROUTE",
    ]);
    expect(problemsOf("production", both, false)).toEqual({
      problems: [
        "RECONCILIATION_POLICY_INVALID",
        "PASS_ITEMS_INVALID",
        "NO_PRODUCTION_ROUTE",
        "DISCLOSURE_ASSETS_INVALID",
      ],
      variables: [],
      policyReason: "STALE_THRESHOLD_NOT_BEFORE_RECONCILIATION_DEADLINE",
    });
  });

  it("hands on the parsed environment, the validated policy and the pass size, and nothing unset or refused", () => {
    const env = workerEnvSchema.parse(PRODUCTION);
    const accepted = acceptedWorkerStart(env);
    expect(accepted?.env).toBe(env);
    expect(isReconciliationPolicy(accepted?.policy)).toBe(true);
    const policy = accepted?.policy;
    expect([policy?.reconciliationWindowMs, policy?.staleSubmittingAfterMs, accepted?.passItems]).toEqual([
      3_600_000, 900_000, 3,
    ]);
    const tooMany = String(WORKER_PASS_ITEMS_CEILING + 1);
    const refused = [{ WORKER_PASS_ITEMS: tooMany }, { STALE_SUBMITTING_AFTER_MS: unsafe }];
    for (const settings of refused) {
      expect(acceptedWorkerStart(workerEnvSchema.parse({ ...PRODUCTION, ...settings }))).toBeNull();
    }
    for (const name of Object.keys(PASS)) {
      const { [name]: _unset, ...rest } = { ...PASS, NODE_ENV: "test" } as Record<string, string>;
      expect(acceptedWorkerStart(workerEnvSchema.parse(rest))).toBeNull();
    }
  });

  it("computes the ceiling from the eight steps' own, each of which takes it", () => {
    const validators: Record<WorkerStep, (value: number) => number> = {
      reconciliation: validateReconciliationMaintenanceLimit,
      attempt_failure_settlement: validateAttemptFailureSettlementBatchLimit,
      failed_job_scene_closure: validateFailedJobSceneClosureBatchLimit,
      media_validation: validateMediaValidationBatchLimit,
      scene_delivery: validateSceneDeliveryBatchLimit,
      composition_plan: validateCompositionPlanBatchLimit,
      composition: validateCompositionBatchLimit,
      deliverable_validation: validateDeliverableValidationBatchLimit,
    };
    expect(Object.keys(WORKER_STEP_CEILINGS)).toEqual([...WORKER_STEPS]);
    expect(WORKER_PASS_ITEMS_CEILING).toBe(Math.min(...Object.values(WORKER_STEP_CEILINGS)));
    for (const step of WORKER_STEPS) {
      const validate = validators[step];
      expect(validate(WORKER_STEP_CEILINGS[step])).toBe(WORKER_STEP_CEILINGS[step]);
      expect(() => validate(WORKER_STEP_CEILINGS[step] + 1)).toThrow();
      expect(validate(WORKER_PASS_ITEMS_CEILING)).toBe(WORKER_PASS_ITEMS_CEILING);
    }
    const text = readFileSync(join(__dirname, "context.ts"), "utf8");
    const ceilings = /export const WORKER_STEP_CEILINGS[^=]*= \{([^}]*)\};/.exec(text)?.[1];
    expect(ceilings?.split("\n").filter((line) => line.trim() !== "")).toHaveLength(WORKER_STEPS.length);
    expect(ceilings).not.toMatch(/[0-9]/);
    expect(text).toContain("= Math.min(...WORKER_STEPS.map((step) => WORKER_STEP_CEILINGS[step]));\n");
  });
});

describe("the lease and retry settings at start (ADR-0242)", () => {
  /** Each setting, the validator of the runner the assembly gives it to, and that validator's own ceiling. */
  const SETTINGS = [
    ["MEDIA_VALIDATION_LEASE_MS", validateMediaValidationLeaseMs, MAX_MEDIA_VALIDATION_LEASE_MS],
    ["MEDIA_VALIDATION_RETRY_DELAY_MS", validateMediaValidationRetryDelayMs, MAX_MEDIA_VALIDATION_RETRY_DELAY_MS],
    ["COMPOSITION_LEASE_MS", validateCompositionLeaseMs, MAX_COMPOSITION_LEASE_MS],
    ["COMPOSITION_RETRY_DELAY_MS", validateCompositionRetryDelayMs, MAX_COMPOSITION_RETRY_DELAY_MS],
    ["DELIVERABLE_VALIDATION_LEASE_MS", validateDeliverableValidationLeaseMs, MAX_DELIVERABLE_VALIDATION_LEASE_MS],
    [
      "DELIVERABLE_VALIDATION_RETRY_DELAY_MS",
      validateDeliverableValidationRetryDelayMs,
      MAX_DELIVERABLE_VALIDATION_RETRY_DELAY_MS,
    ],
  ] as const;
  const unsafe = String(Number.MAX_SAFE_INTEGER + 2);

  it("judges each setting by its own runner's validator, naming the setting and never its value", () => {
    expect(SETTINGS.map(([name]) => name)).toEqual([...WORKER_WORK_SETTINGS]);
    for (const [name, validate, ceiling] of SETTINGS) {
      expect(validate(ceiling)).toBe(ceiling);
      expect(problemsOf("production", { ...PRODUCTION, [name]: String(ceiling) }).problems).toEqual([
        "NO_PRODUCTION_ROUTE",
      ]);
      for (const value of [1, ceiling + 1]) {
        expect(() => validate(value)).toThrow();
        expect(problemsOf("production", { ...PRODUCTION, [name]: String(value) })).toEqual({
          problems: ["WORK_VALUES_INVALID", "NO_PRODUCTION_ROUTE"],
          variables: [],
          workSettings: [name],
        });
      }
      expect(problemsOf("production", { ...PRODUCTION, [name]: unsafe }).workSettings).toEqual([name]);
    }
  });

  it("refuses a setting at each fixed probe exactly when its own runner's validator throws there", () => {
    // Fixed probes, no runner's range: they tell apart validators that share a ceiling but not a floor.
    const ceilings = SETTINGS.map(([, , ceiling]) => ceiling);
    const probes = [1, 999, 1000, 1001, 59_999, 60_000, 60_001, ...ceilings, ...ceilings.map((value) => value + 1)];
    for (const [name, validate] of SETTINGS) {
      for (const probe of probes) {
        let throws = false;
        try {
          validate(probe);
        } catch {
          throws = true;
        }
        const refused = problemsOf("production", { ...PRODUCTION, [name]: String(probe) }).workSettings ?? [];
        expect([name, probe, refused.includes(name)]).toEqual([name, probe, throws]);
      }
    }
  });

  it("names every refused setting in the schema's order, after the pass size's problem and before the route's", () => {
    const refused = Object.fromEntries(WORKER_WORK_SETTINGS.map((name) => [name, "1"]));
    const all = { ...PRODUCTION, ...refused, WORKER_PASS_ITEMS: unsafe };
    expect(problemsOf("production", all, false)).toEqual({
      problems: ["PASS_ITEMS_INVALID", "WORK_VALUES_INVALID", "NO_PRODUCTION_ROUTE", "DISCLOSURE_ASSETS_INVALID"],
      variables: [],
      workSettings: [...WORKER_WORK_SETTINGS],
    });
    expect(problemsOf("production", { ...all, GOOGLE_CLOUD_STORAGE_BUCKET: "" }).problems).toEqual([
      "ENVIRONMENT_INVALID",
      "NO_PRODUCTION_ROUTE",
    ]);
  });

  it("refuses each setting unset in production by its name, and needs none outside it", () => {
    for (const name of WORKER_WORK_SETTINGS) {
      const { [name]: _unset, ...rest } = PRODUCTION;
      expect(problemsOf("production", rest)).toEqual({
        problems: ["ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE"],
        variables: [name],
      });
    }
    const { DATABASE_URL: address } = PRODUCTION;
    expect(problemsOf("test", { NODE_ENV: "test", DATABASE_URL: address, ...PASS }).variables).toEqual([]);
  });

  it("hands on the six values in the assembly's shape, and nothing unset or refused", () => {
    expect(acceptedWorkerStart(workerEnvSchema.parse(PRODUCTION))?.work).toEqual({
      mediaValidation: { leaseMs: 600_000, retryDelayMs: 60_000 },
      composition: { leaseMs: 3_600_000, retryDelayMs: 120_000 },
      deliverableValidation: { leaseMs: 1_200_000, retryDelayMs: 180_000 },
    });
    for (const name of WORKER_WORK_SETTINGS) {
      expect(acceptedWorkerStart(workerEnvSchema.parse({ ...PRODUCTION, [name]: "1" }))).toBeNull();
      const { [name]: _unset, ...rest } = { ...PASS, ...WORK, NODE_ENV: "test" };
      expect(acceptedWorkerStart(workerEnvSchema.parse(rest))).toBeNull();
    }
  });

  it("adds the refused settings' names to the line, and no value", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const lines: string[] = [];
    const report = (refusal: WorkerStartRefusal) =>
      reportWorkerStartRefusal(createLogger({ sink: (line) => lines.push(line) }), refusal);
    const settings = { ...PRODUCTION, COMPOSITION_LEASE_MS: "59999", DELIVERABLE_VALIDATION_RETRY_DELAY_MS: unsafe };
    expect(await checkWorkerStart({ loadEnv: () => loadWorkerEnv(settings), report, exit: () => {} }, ASSETS)).toBe(
      null,
    );
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(line)).toEqual(["severity", "time", "message", "problems", "variables", "workSettings"]);
    expect([line.problems, line.workSettings]).toEqual([
      ["WORK_VALUES_INVALID", "NO_PRODUCTION_ROUTE"],
      ["COMPOSITION_LEASE_MS", "DELIVERABLE_VALIDATION_RETRY_DELAY_MS"],
    ]);
    expect(lines[0]).not.toContain(unsafe);
    expect(lines[0]).not.toMatch(/59999|lease must|retry delay must|Error/);
  });
});

describe("disclosureLayersAreReviewed, the composer's check", () => {
  it("takes the committed images, and refuses a missing or changed one", async () => {
    expect(await disclosureLayersAreReviewed(ASSETS)).toBe(true);
    const copy = mkdtempSync(join(tmpdir(), "worker-start-"));
    try {
      for (const { fileName } of DISCLOSURE_LAYER_ASSETS) copyFileSync(join(ASSETS, fileName), join(copy, fileName));
      expect(await disclosureLayersAreReviewed(copy)).toBe(true);
      const first = join(copy, DISCLOSURE_LAYER_ASSETS[0]?.fileName ?? "");
      writeFileSync(first, Buffer.concat([readFileSync(first), Buffer.from([0])]));
      expect(await disclosureLayersAreReviewed(copy)).toBe(false);
      rmSync(first);
      expect(await disclosureLayersAreReviewed(copy)).toBe(false);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
    expect(await disclosureLayersAreReviewed(join(ASSETS, "absent"))).toBe(false);
  });
});

describe("the refused start's line and exit code (ADR-0237)", () => {
  it("writes one line: its severity, time, constant message, codes and names, and nothing else", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "error", sink: (line) => lines.push(line), now: () => new Date(0) });
    reportWorkerStartRefusal(logger, { problems: ["ENVIRONMENT_INVALID"], variables: ["DATABASE_URL"] });
    expect(lines).toEqual([
      JSON.stringify({
        severity: "ERROR",
        time: "1970-01-01T00:00:00.000Z",
        message: "worker start refused",
        problems: ["ENVIRONMENT_INVALID"],
        variables: ["DATABASE_URL"],
      }),
    ]);
  });

  it("adds the policy's closed reason to the line, and no value", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "error", sink: (line) => lines.push(line), now: () => new Date(0) });
    const policyReason = "RECONCILIATION_WINDOW_TOO_LONG" as const;
    reportWorkerStartRefusal(logger, { problems: ["RECONCILIATION_POLICY_INVALID"], variables: [], policyReason });
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      severity: "ERROR",
      time: "1970-01-01T00:00:00.000Z",
      message: "worker start refused",
      problems: ["RECONCILIATION_POLICY_INVALID"],
      variables: [],
      policyReason,
    });
  });

  it("names a setting that is not plain decimal digits, never its value (S14)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const lines: string[] = [];
    const report = (refusal: WorkerStartRefusal) =>
      reportWorkerStartRefusal(createLogger({ sink: (line) => lines.push(line) }), refusal);
    const written = { RECONCILIATION_WINDOW_MS: "0x5f5e0ff", STALE_SUBMITTING_AFTER_MS: "9.75e5" };
    const settings = { ...PRODUCTION, ...written, WORKER_PASS_ITEMS: " 7" };
    const start = { loadEnv: () => loadWorkerEnv(settings), report, exit: () => {} };
    expect(await checkWorkerStart(start, ASSETS)).toBeNull();
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      problems: ["ENVIRONMENT_INVALID", "NO_PRODUCTION_ROUTE"],
      variables: Object.keys(PASS),
    });
    expect(lines[0]).not.toMatch(/5f5e0ff|9\.75|e5|" 7"/);
  });

  it("reports a refused start once, ends it with 4 and returns nothing, with no value in its line", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const address = "postgresql://worker@db.internal:5432/never-shown";
    const lines: string[] = [];
    const exits: WorkerExitCode[] = [];
    const loadEnv = vi.fn((): WorkerEnvResult => loadWorkerEnv({ ...PRODUCTION, DATABASE_URL: address }));
    const env = await checkWorkerStart(
      {
        loadEnv,
        report: (refusal) => reportWorkerStartRefusal(createLogger({ sink: (line) => lines.push(line) }), refusal),
        exit: (code) => exits.push(code),
      },
      ASSETS,
    );
    expect([env, loadEnv.mock.calls.length, exits]).toEqual([null, 1, [4]]);
    expect(lines).toHaveLength(1);
    expect(Object.keys(JSON.parse(lines[0] ?? "{}") as object)).toEqual([
      "severity",
      "time",
      "message",
      "problems",
      "variables",
    ]);
    expect(lines[0]).not.toMatch(/never-shown|db\.internal|sslmode|stack|Error/);
  });

  it("refuses a complete production start with the committed images for want of a route alone (S1)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const refusals: WorkerStartRefusal[] = [];
    const exits: WorkerExitCode[] = [];
    const route = { VIDEO_PROVIDER: "wavespeed", WAVESPEED_API_KEY: "stand-in-key" };
    const start = {
      loadEnv: () => loadWorkerEnv({ ...PRODUCTION, ...route }),
      report: (refusal: WorkerStartRefusal) => refusals.push(refusal),
      exit: (code: WorkerExitCode) => exits.push(code),
    };
    expect(await checkWorkerStart(start, ASSETS)).toBeNull();
    expect([refusals, exits]).toEqual([[{ problems: ["NO_PRODUCTION_ROUTE"], variables: [] }], [4]]);
  });

  it("refuses where the directory holds no image, and looks in the image's own directory by default", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const refusals: WorkerStartRefusal[] = [];
    const report = (refusal: WorkerStartRefusal) => refusals.push(refusal);
    const empty = mkdtempSync(join(tmpdir(), "worker-start-"));
    try {
      await checkWorkerStart({ loadEnv: () => loadWorkerEnv(PRODUCTION), report, exit: () => {} }, empty);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    expect(refusals).toEqual([{ problems: ["NO_PRODUCTION_ROUTE", "DISCLOSURE_ASSETS_INVALID"], variables: [] }]);
    expect(WORKER_DISCLOSURE_DIRECTORY).toBe("/app/assets/disclosure");
    const text = readFileSync(join(__dirname, "start-check.ts"), "utf8");
    expect(text).toContain("  disclosureDirectory: string = WORKER_DISCLOSURE_DIRECTORY,\n");
  });

  it("sets the exit code and never ends the process itself", () => {
    expect(WORKER_EXIT_CODES).toEqual({ done: 0, argumentsRefused: 2, passStopped: 3, notStarted: 4 });
    const before = process.exitCode;
    try {
      setWorkerExitCode(WORKER_EXIT_CODES.notStarted);
      expect(process.exitCode).toBe(4);
    } finally {
      process.exitCode = before;
    }
  });
});

describe("start-check.ts as written (S1, S2)", () => {
  const text = readFileSync(join(__dirname, "start-check.ts"), "utf8");
  const count = (needle: string) => text.split(needle).length - 1;

  it("holds the production routes as an empty constant, read from nothing", () => {
    expect(count("export type WorkerProductionRoute = never;\n")).toBe(1);
    expect(count("export const PRODUCTION_ROUTES: readonly WorkerProductionRoute[] = [];\n")).toBe(1);
    expect(count("PRODUCTION_ROUTES")).toBe(2);
  });

  it("reads the ambient NODE_ENV itself, and nothing else of the process's environment", () => {
    expect(count("process.env")).toBe(1);
    expect(count("const ambient = process.env.NODE_ENV === \"production\";")).toBe(1);
    expect(text).toMatch(/export function workerStartProblems\(loaded: WorkerEnvResult, disclosureAssetsReviewed/);
  });

  it("asks no database, store or provider and launches nothing", () => {
    const imports = [...text.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    expect(imports).toEqual([
      "@app/domain",
      "@app/observability",
      "@app/shared",
      "@app/storage/disclosure-check",
      "./context",
    ]);
    expect(text).not.toMatch(/process\.exit\(|child_process|spawn|execFile/);
  });
});
