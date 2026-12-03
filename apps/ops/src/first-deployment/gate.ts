import { GOOGLE_CLOUD_STORAGE_ORIGIN, isCloudStorageBucketName, trustWideningProblems } from "@app/shared";

/**
 * Whether the first-deployment checks may run, and against what (ADR-0225).
 * Read from the environment and the arguments alone, before anything is built
 * or sent; off unless `FIRST_DEPLOYMENT_CHECK_TARGET` names a target.
 */

/** The one Cloud Run job the `google` target runs in. */
export const FIRST_DEPLOYMENT_CHECK_JOB = "vtv-checks-job";

export type Target = "emulator" | "google";
export type Runtime = "cloud-run-job" | "other";

/** Why a start is refused, in this order; `off` is said alone. */
export const REFUSALS = [
  "off",
  "target",
  "argument",
  "trust-widening",
  "bucket",
  "emulator-endpoint",
  "not-production",
  "endpoint-set",
  "ci",
  "not-check-job",
  "no-execution",
] as const;
export type Refusal = (typeof REFUSALS)[number];

export type Gate =
  | { readonly kind: "refused"; readonly reasons: readonly Refusal[] }
  | {
      readonly kind: "open";
      readonly target: Target;
      readonly runtime: Runtime;
      readonly bucket: string;
      /** The store's origin: Google's own, or the emulator's on this machine. */
      readonly endpoint: string;
    };

export type Environment = Readonly<Record<string, string | undefined>>;

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

/** `cloud-run-job` when Cloud Run's job names say this is an execution of the check job, else `other`. */
export function runtimeOf(env: Environment): Runtime {
  return env.CLOUD_RUN_JOB === FIRST_DEPLOYMENT_CHECK_JOB && (env.CLOUD_RUN_EXECUTION ?? "") !== ""
    ? "cloud-run-job"
    : "other";
}

/** The emulator's origin: `http` on this machine, the rule of the `test:gcs` suites; `null` otherwise. */
function emulatorOrigin(raw: string | undefined): string | null {
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    return null;
  }
  return url.protocol === "http:" && LOOPBACK.includes(url.hostname) ? url.origin : null;
}

/**
 * The gate. `argv` is what follows the script: any argument refuses. A name
 * that must be unset is refused when present at all, even empty.
 */
export function gateOf(env: Environment, argv: readonly string[]): Gate {
  const named = env.FIRST_DEPLOYMENT_CHECK_TARGET ?? "";
  if (named === "") return { kind: "refused", reasons: ["off"] };
  const reasons = new Set<Refusal>();
  const target = named === "emulator" || named === "google" ? named : null;
  if (target === null) reasons.add("target");
  if (argv.length > 0) reasons.add("argument");
  if (trustWideningProblems(env).length > 0) reasons.add("trust-widening");
  const bucket = env.GOOGLE_CLOUD_STORAGE_BUCKET ?? "";
  if (!isCloudStorageBucketName(bucket)) reasons.add("bucket");
  const emulator = emulatorOrigin(env.GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT);
  if (target === "emulator" && emulator === null) reasons.add("emulator-endpoint");
  if (target === "google") {
    if (env.NODE_ENV !== "production") reasons.add("not-production");
    if (env.GOOGLE_CLOUD_STORAGE_ENDPOINT !== undefined) reasons.add("endpoint-set");
    // A GitHub runner is never Google's runtime.
    if (env.CI !== undefined || env.GITHUB_ACTIONS !== undefined) reasons.add("ci");
    if (env.CLOUD_RUN_JOB !== FIRST_DEPLOYMENT_CHECK_JOB) reasons.add("not-check-job");
    if ((env.CLOUD_RUN_EXECUTION ?? "") === "") reasons.add("no-execution");
  }
  const endpoint = target === "google" ? GOOGLE_CLOUD_STORAGE_ORIGIN : emulator;
  if (target === null || endpoint === null || reasons.size > 0) {
    return { kind: "refused", reasons: REFUSALS.filter((reason) => reasons.has(reason)) };
  }
  return { kind: "open", target, runtime: runtimeOf(env), bucket, endpoint };
}
