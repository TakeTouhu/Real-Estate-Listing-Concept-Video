import { randomBytes } from "node:crypto";
import { AppError } from "@app/shared";
import type { ObjectStorage } from "@app/domain";
import {
  createGoogleCloudStorageViews,
  type GoogleCloudStorageObjectClient,
} from "@app/storage/google-cloud-storage";
import {
  FIRST_DEPLOYMENT_KEY_ROOT,
  createGoogleCloudStorageProbe,
  isFirstDeploymentKey,
  type GoogleCloudStorageProbe,
} from "@app/storage/google-cloud-storage/probe";
import { gateOf, type Environment, type Gate, type Target } from "./gate";
import {
  CHECK_ID,
  ERROR_FACTS,
  OUTCOMES,
  allowedFacts,
  crashLine,
  errorCodeOf,
  exitCodeOf,
  isFactSchema,
  summaryOf,
  type CheckLine,
  type FactSchema,
  type Outcome,
} from "./report";

/** Google's 256 KiB rule for each chunk of a resumable upload but its last: the adapter's value, for the checks. */
export { GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES } from "@app/storage/google-cloud-storage";

/** The bucket-scope permissions the probe's test asks (S16): the probe's list, for LP1's count. */
export { BUCKET_PERMISSIONS } from "@app/storage/google-cloud-storage/probe";

/**
 * The first-deployment run (ADR-0225): the gate, then each check in turn
 * against the target's store, every line printed as it ends. Nothing is
 * built and nothing is sent before the gate opens. One handler turns any
 * failure of the run itself into one fixed line on standard error.
 */

/** The store as a check sees it: no signed link, and only its own run's keys. */
export type CheckStorage = Pick<
  ObjectStorage,
  "putObject" | "putObjectIfAbsent" | "getObject" | "readObject" | "deleteObject" | "exists"
>;

export interface CheckContext {
  readonly target: Target;
  /** The bucket a worker's request names, as the object client requires; never a fact. */
  readonly bucket: string;
  readonly storage: CheckStorage;
  readonly objectClient: GoogleCloudStorageObjectClient;
  readonly probe: GoogleCloudStorageProbe;
  /** The check's `n`th key: `g1-checks/<run>/<check>/<n>`. */
  key(n: number): string;
}

export interface CheckResult {
  readonly outcome: Outcome;
  readonly facts: Readonly<Record<string, unknown>>;
}

export interface FirstDeploymentCheck {
  readonly id: string;
  readonly facts: FactSchema;
  run(context: CheckContext): Promise<CheckResult>;
}

/** What a run sends its requests through. */
export interface Connected {
  readonly storage: ObjectStorage;
  readonly objectClient: GoogleCloudStorageObjectClient;
  readonly probe: GoogleCloudStorageProbe;
}

export type OpenGate = Extract<Gate, { readonly kind: "open" }>;

export interface RunDeps {
  readonly checks: readonly FirstDeploymentCheck[];
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  /** Builds the views and the probe; the adapter's own by default. */
  readonly connect?: (gate: OpenGate, run: string) => Connected;
  readonly randomHex?: (bytes: number) => string;
}

const hex = (bytes: number): string => randomBytes(bytes).toString("hex");

/** The adapter's views, with a signing secret of this run's own that nothing prints, and the probe. */
function connectToStore(gate: OpenGate, run: string): Connected {
  const { bucket, endpoint } = gate;
  const { objectStorage, objectClient } = createGoogleCloudStorageViews({ bucket, endpoint, secret: hex(32) });
  return { storage: objectStorage, objectClient, probe: createGoogleCloudStorageProbe({ bucket, endpoint, run }) };
}

/** The views as a check is given them: a key outside the run's prefix is refused before anything is sent. */
function confined(connected: Connected, run: string): Pick<CheckContext, "storage" | "objectClient" | "probe"> {
  const own = (key: string): void => {
    if (!isFirstDeploymentKey(run, key)) {
      throw new AppError("INTERNAL_ERROR", "A first-deployment check may name only its own run's keys");
    }
  };
  const { storage: s, objectClient: c, probe } = connected;
  const byKey =
    <A extends unknown[], R>(call: (key: string, ...rest: A) => Promise<R>) =>
    async (key: string, ...rest: A): Promise<R> => {
      own(key);
      return call(key, ...rest);
    };
  const byInput =
    <I extends { readonly key: string }, R>(call: (input: I) => Promise<R>) =>
    async (input: I): Promise<R> => {
      own(input.key);
      return call(input);
    };
  return {
    storage: {
      putObject: byKey((key, data: Uint8Array) => s.putObject(key, data)),
      putObjectIfAbsent: byKey((key, data: Uint8Array) => s.putObjectIfAbsent(key, data)),
      getObject: byKey((key) => s.getObject(key)),
      readObject: byKey((key, range: Parameters<ObjectStorage["readObject"]>[1]) => s.readObject(key, range)),
      deleteObject: byKey((key) => s.deleteObject(key)),
      exists: byKey((key) => s.exists(key)),
    },
    objectClient: {
      getObject: byInput((input) => c.getObject(input)),
      putObjectIfAbsent: byInput((input) => c.putObjectIfAbsent(input)),
      createMultipartUpload: byInput((input) => c.createMultipartUpload(input)),
      uploadPart: byInput((input) => c.uploadPart(input)),
      completeMultipartUpload: byInput((input) => c.completeMultipartUpload(input)),
      abortMultipartUpload: byInput((input) => c.abortMultipartUpload(input)),
    },
    probe,
  };
}

/**
 * Each check's line: its result when it has its declared shape, else `error`
 * with a listed code. The result is read inside the `try`, so a defective
 * one is that check's own line and the run goes on.
 */
async function lineOf(check: FirstDeploymentCheck, context: CheckContext, gate: OpenGate): Promise<CheckLine> {
  const { target, runtime } = gate;
  let outcome: Outcome | undefined;
  let facts: ReturnType<typeof allowedFacts>;
  try {
    const result: unknown = await check.run(context);
    const read: { readonly outcome?: unknown; readonly facts?: unknown } =
      typeof result === "object" && result !== null ? result : {};
    const said = read.outcome;
    outcome = OUTCOMES.find((listed) => listed === said);
    facts = allowedFacts(said === "error" ? ERROR_FACTS : check.facts, read.facts);
  } catch (error) {
    return { check: check.id, target, runtime, outcome: "error", facts: { code: errorCodeOf(error) } };
  }
  if (outcome === undefined || facts === null) {
    return { check: check.id, target, runtime, outcome: "error", facts: { code: "FACTS_REFUSED" } };
  }
  return { check: check.id, target, runtime, outcome, facts };
}

/**
 * What the entry gives an uncaught exception and a rejection nothing awaits
 * (ADR-0227): the one crash line, then exit 1 at once, so Node.js never
 * prints a stack, which can carry a request.
 */
export function strayFailure(stderr: RunDeps["stderr"], exit: (code: 1) => void): (error: unknown) => void {
  return (error) => {
    stderr.write(crashLine(error));
    exit(1);
  };
}

/**
 * The command: exit 2 when the gate refuses, having printed why and sent
 * nothing; else 0 or 1 by the checks' outcomes. `argv` is what follows the
 * script. Any failure of the run itself prints one fixed line on standard
 * error and exits 1.
 */
export async function runFirstDeploymentChecks(
  argv: readonly string[],
  env: Environment,
  deps: RunDeps,
): Promise<0 | 1 | 2> {
  try {
    const ids = new Set(deps.checks.map((check) => check.id));
    if (ids.size !== deps.checks.length || !deps.checks.every((c) => CHECK_ID.test(c.id) && isFactSchema(c.facts))) {
      throw new AppError("INTERNAL_ERROR", "A first-deployment check is not declared as listed");
    }
    const gate = gateOf(env, argv);
    if (gate.kind === "refused") {
      deps.stdout.write(`${JSON.stringify({ refused: gate.reasons })}\n`);
      return 2;
    }
    const run = (deps.randomHex ?? hex)(8);
    const views = confined((deps.connect ?? connectToStore)(gate, run), run);
    const outcomes: Outcome[] = [];
    for (const check of deps.checks) {
      const key = (n: number): string => {
        if (!Number.isSafeInteger(n) || n < 0) throw new AppError("INTERNAL_ERROR", "A key's number is a count");
        return `${FIRST_DEPLOYMENT_KEY_ROOT}/${run}/${check.id}/${n}`;
      };
      const line = await lineOf(check, { target: gate.target, bucket: gate.bucket, ...views, key }, gate);
      outcomes.push(line.outcome);
      deps.stdout.write(`${JSON.stringify(line)}\n`);
    }
    deps.stdout.write(`${JSON.stringify({ summary: summaryOf(outcomes) })}\n`);
    return exitCodeOf(outcomes);
  } catch (error) {
    deps.stderr.write(crashLine(error));
    return 1;
  }
}
