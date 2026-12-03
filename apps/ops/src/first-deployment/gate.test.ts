import { describe, expect, it } from "vitest";
import { gateOf, runtimeOf, type Environment } from "./gate";

/** The gate on its own: a pure reading of the environment and the arguments, nothing built or sent (ADR-0225). */

const BUCKET = "vtavision-unit";
const GOOGLE: Environment = {
  FIRST_DEPLOYMENT_CHECK_TARGET: "google",
  GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET,
  NODE_ENV: "production",
  CLOUD_RUN_JOB: "vtv-checks-job",
  CLOUD_RUN_EXECUTION: "vtv-checks-job-abcde",
};
const EMULATOR: Environment = {
  FIRST_DEPLOYMENT_CHECK_TARGET: "emulator",
  GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET,
  GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: "http://127.0.0.1:4443",
};

describe("the first-deployment gate", () => {
  it("is off unless a target is named, whatever else is set", () => {
    for (const named of [undefined, ""]) {
      const env = { ...GOOGLE, FIRST_DEPLOYMENT_CHECK_TARGET: named };
      expect(gateOf(env, ["--anything"])).toEqual({ kind: "refused", reasons: ["off"] });
    }
    expect(gateOf({ ...EMULATOR, FIRST_DEPLOYMENT_CHECK_TARGET: "Google" }, [])).toEqual({
      kind: "refused",
      reasons: ["target"],
    });
  });

  it("opens `google` only when every condition holds, on Google's origin", () => {
    expect(gateOf(GOOGLE, [])).toEqual({
      kind: "open",
      target: "google",
      runtime: "cloud-run-job",
      bucket: BUCKET,
      endpoint: "https://storage.googleapis.com",
    });
  });

  it("refuses `google` for each condition that does not hold, alone", () => {
    for (const [change, argv, reason] of [
      [{ NODE_ENV: "test" }, [], "not-production"],
      [{ NODE_ENV: undefined }, [], "not-production"],
      [{ GOOGLE_CLOUD_STORAGE_ENDPOINT: "" }, [], "endpoint-set"],
      [{ GOOGLE_CLOUD_STORAGE_ENDPOINT: "http://127.0.0.1:4443" }, [], "endpoint-set"],
      [{ CI: "true" }, [], "ci"],
      [{ CI: "" }, [], "ci"],
      [{ GITHUB_ACTIONS: "true" }, [], "ci"],
      [{ CLOUD_RUN_JOB: undefined }, [], "not-check-job"],
      [{ CLOUD_RUN_JOB: "vtv-ops-job" }, [], "not-check-job"],
      [{ CLOUD_RUN_EXECUTION: undefined }, [], "no-execution"],
      [{ CLOUD_RUN_EXECUTION: "" }, [], "no-execution"],
      [{ NODE_DEBUG: "http" }, [], "trust-widening"],
      [{ NODE_TLS_REJECT_UNAUTHORIZED: "0" }, [], "trust-widening"],
      [{ NODE_OPTIONS: "--require=/tmp/x.js" }, [], "trust-widening"],
      [{ NODE_USE_SYSTEM_CA: "1" }, [], "trust-widening"],
      [{ OPENSSL_CONF: "/tmp/openssl.cnf" }, [], "trust-widening"],
      [{ GOOGLE_CLOUD_STORAGE_BUCKET: undefined }, [], "bucket"],
      [{ GOOGLE_CLOUD_STORAGE_BUCKET: "Not_A_Bucket" }, [], "bucket"],
      [{}, ["--bucket=other"], "argument"],
      [{}, [""], "argument"],
    ] as const) {
      expect(gateOf({ ...GOOGLE, ...change }, argv)).toEqual({ kind: "refused", reasons: [reason] });
    }
  });

  it("names every reason at once, in a fixed order", () => {
    const env = { ...GOOGLE, NODE_ENV: "test", CI: "true", CLOUD_RUN_JOB: undefined, CLOUD_RUN_EXECUTION: "" };
    expect(gateOf(env, ["x"])).toEqual({
      kind: "refused",
      reasons: ["argument", "not-production", "ci", "not-check-job", "no-execution"],
    });
  });

  it("opens `emulator` on an http origin of this machine alone, in CI too", () => {
    for (const endpoint of ["http://127.0.0.1:4443", "http://localhost:4443/", "http://[::1]:4443"]) {
      expect(gateOf({ ...EMULATOR, CI: "true", GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: endpoint }, [])).toMatchObject({
        kind: "open",
        target: "emulator",
        runtime: "other",
        endpoint: new URL(endpoint).origin,
      });
    }
    for (const endpoint of [undefined, "", "https://127.0.0.1:4443", "http://storage.googleapis.com", "not a url"]) {
      expect(gateOf({ ...EMULATOR, GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: endpoint }, [])).toEqual({
        kind: "refused",
        reasons: ["emulator-endpoint"],
      });
    }
    expect(gateOf(EMULATOR, ["--endpoint"])).toEqual({ kind: "refused", reasons: ["argument"] });
    for (const bucket of [undefined, "Not_A_Bucket"]) {
      expect(gateOf({ ...EMULATOR, GOOGLE_CLOUD_STORAGE_BUCKET: bucket }, [])).toEqual({
        kind: "refused",
        reasons: ["bucket"],
      });
    }
    expect(gateOf({ ...EMULATOR, NODE_ENV: "production", NODE_OPTIONS: "--inspect" }, [])).toEqual({
      kind: "refused",
      reasons: ["trust-widening"],
    });
  });

  it("reads the runtime as a Cloud Run job only from both of the job's names", () => {
    expect(runtimeOf(GOOGLE)).toBe("cloud-run-job");
    expect(runtimeOf({ ...GOOGLE, CLOUD_RUN_JOB: "vtv-ops-job" })).toBe("other");
    expect(runtimeOf({ ...GOOGLE, CLOUD_RUN_EXECUTION: "" })).toBe("other");
    expect(runtimeOf({})).toBe("other");
  });
});
