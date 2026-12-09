import { describe, expect, it } from "vitest";
import { trustWideningProblems } from "./env";
import {
  loadWorkerEnv,
  TRUST_WIDENING_SETTINGS,
  WORKER_ENV_VARIABLES,
  WORKER_REQUIRED_NUMBERS,
  WORKER_WORK_SETTINGS,
  workerEnvSchema,
} from "./worker-env";

const ADDRESS = "postgresql://worker@db.internal:5432/vtv?sslmode=require&sslaccept=strict&sslcert=/etc/ssl/ca.pem";
/** Fixtures, not the owner's values (ADR-0241, ADR-0242). */
const NUMBERS = {
  RECONCILIATION_WINDOW_MS: 3_600_000,
  STALE_SUBMITTING_AFTER_MS: 900_000,
  WORKER_PASS_ITEMS: 3,
  MEDIA_VALIDATION_LEASE_MS: 600_000,
  MEDIA_VALIDATION_RETRY_DELAY_MS: 60_000,
  COMPOSITION_LEASE_MS: 3_600_000,
  COMPOSITION_RETRY_DELAY_MS: 120_000,
  DELIVERABLE_VALIDATION_LEASE_MS: 1_200_000,
  DELIVERABLE_VALIDATION_RETRY_DELAY_MS: 180_000,
};
const written = Object.fromEntries(Object.entries(NUMBERS).map(([name, value]) => [name, String(value)]));
const production = {
  NODE_ENV: "production",
  DATABASE_URL: ADDRESS,
  GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects",
  ...written,
};

describe("workerEnvSchema (ADR-0237)", () => {
  it("names the worker's settings alone", () => {
    expect(Object.keys(workerEnvSchema.shape)).toEqual([
      "NODE_ENV",
      "DATABASE_URL",
      "GOOGLE_CLOUD_STORAGE_BUCKET",
      "GOOGLE_CLOUD_STORAGE_ENDPOINT",
      "LOG_LEVEL",
      "RECONCILIATION_WINDOW_MS",
      "STALE_SUBMITTING_AFTER_MS",
      "WORKER_PASS_ITEMS",
      "MEDIA_VALIDATION_LEASE_MS",
      "MEDIA_VALIDATION_RETRY_DELAY_MS",
      "COMPOSITION_LEASE_MS",
      "COMPOSITION_RETRY_DELAY_MS",
      "DELIVERABLE_VALIDATION_LEASE_MS",
      "DELIVERABLE_VALIDATION_RETRY_DELAY_MS",
    ]);
    expect(WORKER_ENV_VARIABLES).toEqual(Object.keys(workerEnvSchema.shape));
  });

  it("needs no web secret and keeps nothing it does not name", () => {
    const web = { SESSION_SECRET: "s".repeat(20), STORAGE_SIGNING_SECRET: "t".repeat(20), VIDEO_PROVIDER: "wavespeed" };
    const loaded = loadWorkerEnv({ ...production, ...web });
    expect(loaded).toEqual({ ok: true, env: { ...production, ...NUMBERS, LOG_LEVEL: "info" } });
  });

  it("requires the pass's numbers and the six lease and retry settings in production alone, with no default", () => {
    expect(WORKER_REQUIRED_NUMBERS).toEqual(Object.keys(NUMBERS));
    expect(WORKER_REQUIRED_NUMBERS.slice(3)).toEqual([...WORKER_WORK_SETTINGS]);
    const { NODE_ENV: _nodeEnv, ...rest } = production;
    const none = Object.fromEntries(Object.entries(rest).filter(([name]) => !(name in NUMBERS)));
    expect(loadWorkerEnv({ NODE_ENV: "production", ...none })).toEqual({
      ok: false,
      nodeEnv: "production",
      variables: [...WORKER_REQUIRED_NUMBERS],
    });
    const outside = loadWorkerEnv({ NODE_ENV: "test" });
    expect(outside.ok && WORKER_REQUIRED_NUMBERS.map((name) => outside.env[name])).toEqual(
      WORKER_REQUIRED_NUMBERS.map(() => undefined),
    );
  });

  it("reads each number from decimal digits alone, refusing it by its name and never its value (S14)", () => {
    const refused = ["", " ", "0", "00", "07", "-7", "+7", "7 ", " 7", "0x7", "0b1", "0o7", "7e3", "7.0", "7_000"];
    for (const name of WORKER_REQUIRED_NUMBERS) {
      for (const value of refused) {
        const loaded = loadWorkerEnv({ ...production, [name]: value });
        expect(loaded).toEqual({ ok: false, nodeEnv: "production", variables: [name] });
      }
      expect(loadWorkerEnv({ NODE_ENV: "test", [name]: "Infinity" })).toMatchObject({ ok: false, variables: [name] });
      const longest = loadWorkerEnv({ ...production, [name]: String(Number.MAX_SAFE_INTEGER) });
      expect(longest.ok && longest.env[name]).toBe(Number.MAX_SAFE_INTEGER);
    }
  });

  it("keeps the storage pair's rules and the production address's TLS rule", () => {
    const issues = (settings: Record<string, string>) => {
      const result = workerEnvSchema.safeParse(settings);
      return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
    };
    expect(issues({ ...production, GOOGLE_CLOUD_STORAGE_ENDPOINT: "http://127.0.0.1:4443" })).toEqual([
      "GOOGLE_CLOUD_STORAGE_ENDPOINT",
    ]);
    expect(issues({ GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects" })).toEqual(["GOOGLE_CLOUD_STORAGE_ENDPOINT"]);
    expect(issues({ GOOGLE_CLOUD_STORAGE_ENDPOINT: "http://127.0.0.1:4443" })).toEqual(["GOOGLE_CLOUD_STORAGE_BUCKET"]);
    expect(issues({ ...production, DATABASE_URL: "postgresql://worker@db.internal:5432/vtv" })).toEqual([
      "DATABASE_URL",
      "DATABASE_URL",
      "DATABASE_URL",
    ]);
    expect(issues({ DATABASE_URL: "postgresql://worker@localhost:5432/vtv" })).toEqual([]);
  });
});

describe("loadWorkerEnv", () => {
  it("runs the trust-widening rule on the raw environment, in production alone, naming none of its settings", () => {
    const widening = Object.fromEntries(TRUST_WIDENING_SETTINGS.map((name) => [name, "x"]));
    expect(trustWideningProblems({ NODE_ENV: "production", ...widening }).map((p) => p.name)).toEqual([
      ...TRUST_WIDENING_SETTINGS,
    ]);
    expect(loadWorkerEnv({ ...production, ...widening })).toEqual({
      ok: false,
      nodeEnv: "production",
      variables: [],
    });
    expect(loadWorkerEnv({ ...widening }).ok).toBe(true);
  });

  it("reports the names of refused settings, never a value or a message", () => {
    const loaded = loadWorkerEnv({
      ...production,
      DATABASE_URL: "postgresql://worker@db.internal:5432/never-shown",
      GOOGLE_CLOUD_STORAGE_ENDPOINT: "http://127.0.0.1:4443",
      NODE_OPTIONS: "--require /tmp/x.js",
    });
    expect(loaded).toEqual({
      ok: false,
      nodeEnv: "production",
      variables: ["DATABASE_URL", "GOOGLE_CLOUD_STORAGE_ENDPOINT"],
    });
    expect(JSON.stringify(loaded)).not.toMatch(/never-shown|127\.0\.0\.1|require/);
  });

  it("reads the configured NODE_ENV alone where it can, and never one it cannot", () => {
    expect(loadWorkerEnv({ NODE_ENV: "test", LOG_LEVEL: "loud" })).toEqual({
      ok: false,
      nodeEnv: "test",
      variables: ["LOG_LEVEL"],
    });
    expect(loadWorkerEnv({ NODE_ENV: "prod" })).toEqual({ ok: false, nodeEnv: null, variables: ["NODE_ENV"] });
  });
});
