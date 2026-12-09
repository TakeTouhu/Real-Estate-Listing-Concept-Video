import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISCLOSURE_LAYER_ASSETS } from "@app/domain";
import { createLogger } from "@app/observability";
import { loadWorkerEnv, workerEnvSchema, type WorkerEnvResult } from "@app/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disclosureLayersAreReviewed } from "@app/storage/disclosure-check";
import {
  checkWorkerStart,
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
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: `postgresql://worker@db.internal:5432/vtv${TLS}`,
  GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects",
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
    expect(imports).toEqual(["@app/observability", "@app/shared", "@app/storage/disclosure-check"]);
    expect(text).not.toMatch(/process\.exit\(|child_process|spawn|execFile/);
  });
});
