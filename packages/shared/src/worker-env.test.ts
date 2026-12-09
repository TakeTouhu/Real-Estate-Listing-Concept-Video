import { describe, expect, it } from "vitest";
import { trustWideningProblems } from "./env";
import { loadWorkerEnv, TRUST_WIDENING_SETTINGS, WORKER_ENV_VARIABLES, workerEnvSchema } from "./worker-env";

const ADDRESS = "postgresql://worker@db.internal:5432/vtv?sslmode=require&sslaccept=strict&sslcert=/etc/ssl/ca.pem";
const production = { NODE_ENV: "production", DATABASE_URL: ADDRESS, GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects" };

describe("workerEnvSchema (ADR-0237)", () => {
  it("names the worker's settings alone", () => {
    expect(Object.keys(workerEnvSchema.shape)).toEqual([
      "NODE_ENV",
      "DATABASE_URL",
      "GOOGLE_CLOUD_STORAGE_BUCKET",
      "GOOGLE_CLOUD_STORAGE_ENDPOINT",
      "LOG_LEVEL",
    ]);
    expect(WORKER_ENV_VARIABLES).toEqual([...Object.keys(workerEnvSchema.shape), ...TRUST_WIDENING_SETTINGS]);
  });

  it("needs no web secret and keeps nothing it does not name", () => {
    const web = { SESSION_SECRET: "s".repeat(20), STORAGE_SIGNING_SECRET: "t".repeat(20), VIDEO_PROVIDER: "wavespeed" };
    const loaded = loadWorkerEnv({ ...production, ...web });
    expect(loaded).toEqual({ ok: true, env: { ...production, LOG_LEVEL: "info" } });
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
  it("runs the trust-widening rule on the raw environment, in production alone", () => {
    const widening = Object.fromEntries(TRUST_WIDENING_SETTINGS.map((name) => [name, "x"]));
    expect(trustWideningProblems({ NODE_ENV: "production", ...widening }).map((p) => p.name)).toEqual([
      ...TRUST_WIDENING_SETTINGS,
    ]);
    expect(loadWorkerEnv({ ...production, ...widening })).toEqual({
      ok: false,
      nodeEnv: "production",
      variables: TRUST_WIDENING_SETTINGS,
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
      variables: ["DATABASE_URL", "GOOGLE_CLOUD_STORAGE_ENDPOINT", "NODE_OPTIONS"],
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
