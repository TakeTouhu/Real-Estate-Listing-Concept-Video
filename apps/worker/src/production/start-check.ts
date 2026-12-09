import {
  validateCompositionLeaseMs,
  validateCompositionRetryDelayMs,
  validateDeliverableValidationLeaseMs,
  validateDeliverableValidationRetryDelayMs,
  validateMediaValidationLeaseMs,
  validateMediaValidationRetryDelayMs,
  validateReconciliationPolicy,
  type ReconciliationPolicy,
  type ReconciliationPolicyFailure,
  type ReconciliationPolicyResult,
} from "@app/domain";
import type { Logger } from "@app/observability";
import {
  WORKER_REQUIRED_NUMBERS,
  type WorkerEnv,
  type WorkerEnvResult,
  type WorkerEnvVariable,
  type WorkerWorkSetting,
} from "@app/shared";
import { disclosureLayersAreReviewed } from "@app/storage/disclosure-check";
import { WORKER_PASS_ITEMS_CEILING } from "./context";

/**
 * The production worker's start check (ADR-0237). It reads the worker's configuration and the image's own disclosure
 * images, and nothing else: no database, store or provider is asked, no process is launched and no adapter is built.
 * A refused start writes one line of closed codes and variable names and sets exit code 4.
 */

/** Why a production start of the worker is refused, one closed code each, in the order they are reported. */
export const WORKER_START_PROBLEMS = [
  "NOT_PRODUCTION",
  "NODE_ENV_MISMATCH",
  "ENVIRONMENT_INVALID",
  "DATABASE_URL_UNSET",
  "STORAGE_NOT_GOOGLE",
  "RECONCILIATION_POLICY_INVALID",
  "PASS_ITEMS_INVALID",
  "WORK_VALUES_INVALID",
  "NO_PRODUCTION_ROUTE",
  "DISCLOSURE_ASSETS_INVALID",
] as const;

export type WorkerStartProblem = (typeof WORKER_START_PROBLEMS)[number];

/** A video route a production worker may run; none exists until a route is verified and activated. */
export type WorkerProductionRoute = never;

/**
 * The production routes. Empty, in code, and read from nothing configurable: no setting, file or argument lifts the
 * refusal it makes. A static test pins this line.
 */
export const PRODUCTION_ROUTES: readonly WorkerProductionRoute[] = [];

/** Where the image puts the committed disclosure images (ADR-0176 Decision 4). */
export const WORKER_DISCLOSURE_DIRECTORY = "/app/assets/disclosure";

/**
 * What a refused start reports: closed codes, the names of the settings refused and, with
 * `RECONCILIATION_POLICY_INVALID` alone, the domain validator's closed reason, and with `WORK_VALUES_INVALID` alone,
 * the names of the lease and retry settings their runners' validators refuse; never a value.
 */
export interface WorkerStartRefusal {
  readonly problems: readonly WorkerStartProblem[];
  readonly variables: readonly WorkerEnvVariable[];
  readonly policyReason?: ReconciliationPolicyFailure;
  readonly workSettings?: readonly WorkerWorkSetting[];
}

/** A lease and a retry delay, in milliseconds, each as its runner's own validator took it (ADR-0242). */
export interface WorkerStartWorkValue {
  readonly leaseMs: number;
  readonly retryDelayMs: number;
}

/** The three steps that hold a lease, by the names the assembly's `work` takes. */
const WORK_STEPS = ["mediaValidation", "composition", "deliverableValidation"] as const;

/** The lease and retry values of the three steps that hold a lease, in the shape the assembly's `work` takes. */
export type WorkerStartWork = { readonly [step in (typeof WORK_STEPS)[number]]: WorkerStartWorkValue };

/**
 * A start the check accepts: its parsed environment, the validated policy and the pass size (ADR-0241), and the six
 * lease and retry values (ADR-0242).
 */
export interface WorkerStartAccepted {
  readonly env: WorkerEnv;
  readonly policy: ReconciliationPolicy;
  readonly passItems: number;
  readonly work: WorkerStartWork;
}

/** A lease or retry setting, and the validator of the runner it is given to: imported, its range never copied. */
type WorkSetting = readonly [WorkerWorkSetting, (value: number) => number];

/** Where each of the six settings goes in the assembly's `work`, and which runner's validator judges it. */
const WORK_SETTINGS: { readonly [step in keyof WorkerStartWork]: Record<keyof WorkerStartWorkValue, WorkSetting> } = {
  mediaValidation: {
    leaseMs: ["MEDIA_VALIDATION_LEASE_MS", validateMediaValidationLeaseMs],
    retryDelayMs: ["MEDIA_VALIDATION_RETRY_DELAY_MS", validateMediaValidationRetryDelayMs],
  },
  composition: {
    leaseMs: ["COMPOSITION_LEASE_MS", validateCompositionLeaseMs],
    retryDelayMs: ["COMPOSITION_RETRY_DELAY_MS", validateCompositionRetryDelayMs],
  },
  deliverableValidation: {
    leaseMs: ["DELIVERABLE_VALIDATION_LEASE_MS", validateDeliverableValidationLeaseMs],
    retryDelayMs: ["DELIVERABLE_VALIDATION_RETRY_DELAY_MS", validateDeliverableValidationRetryDelayMs],
  },
};

/**
 * A lease or retry value as its runner's validator takes it, never defaulted or clamped; `null` where it is unset,
 * which the schema refuses in production, or refused. Nothing of the validator's error is kept.
 */
function workValueOf(env: WorkerEnv, [name, validate]: WorkSetting): number | null {
  const value = env[name];
  if (value === undefined) return null;
  try {
    return validate(value);
  } catch {
    return null;
  }
}

/** The six settings set but refused by their runners' own validators, in the order the schema lists them. */
function refusedWorkSettings(env: WorkerEnv): WorkerWorkSetting[] {
  const settings = WORK_STEPS.flatMap((step) => [WORK_SETTINGS[step].leaseMs, WORK_SETTINGS[step].retryDelayMs]);
  const refused = settings.filter((setting) => env[setting[0]] !== undefined && workValueOf(env, setting) === null);
  return refused.map(([name]) => name);
}

/** The six values in the assembly's shape, each taken by its runner's validator; `null` where any is not. */
function workOf(env: WorkerEnv): WorkerStartWork | null {
  const step = (name: keyof WorkerStartWork): WorkerStartWorkValue | null => {
    const leaseMs = workValueOf(env, WORK_SETTINGS[name].leaseMs);
    const retryDelayMs = workValueOf(env, WORK_SETTINGS[name].retryDelayMs);
    return leaseMs === null || retryDelayMs === null ? null : { leaseMs, retryDelayMs };
  };
  const [mediaValidation, composition, deliverableValidation] = WORK_STEPS.map(step);
  if (!mediaValidation || !composition || !deliverableValidation) return null;
  return { mediaValidation, composition, deliverableValidation };
}

/**
 * The reconciliation policy as the domain's own validator judges the two settings (ADR-0241), never defaulted or
 * clamped; `null` where either is unset, which the schema refuses in production.
 */
function policyOf(env: WorkerEnv): ReconciliationPolicyResult | null {
  const { RECONCILIATION_WINDOW_MS: windowMs, STALE_SUBMITTING_AFTER_MS: staleMs } = env;
  if (windowMs === undefined || staleMs === undefined) return null;
  return validateReconciliationPolicy({ reconciliationWindowMs: windowMs, staleSubmittingAfterMs: staleMs });
}

/** Whether every one of the eight steps takes `items` in one call: from 1 to the smallest of their own ceilings. */
export function passItemsAccepted(items: number): boolean {
  return Number.isSafeInteger(items) && items >= 1 && items <= WORKER_PASS_ITEMS_CEILING;
}

/**
 * What a start with no problem is given (ADR-0241 Decision 4, ADR-0242): its parsed environment, the policy the
 * domain's validator takes, the pass size and the six lease and retry values; `null` where any setting is unset or
 * refused.
 */
export function acceptedWorkerStart(env: WorkerEnv): WorkerStartAccepted | null {
  const policy = policyOf(env);
  const passItems = env.WORKER_PASS_ITEMS;
  const work = workOf(env);
  if (policy?.ok !== true || passItems === undefined || !passItemsAccepted(passItems) || work === null) return null;
  return { env, policy: policy.policy, passItems, work };
}

/**
 * Why this start of the production worker is refused, or none. The configured `NODE_ENV` comes through the schema;
 * the ambient one is the process's own, read here and never passed in, so neither can vouch for the other. Where the
 * environment does not parse, the configured value counts only if it can be read alone, and a rule that needs a
 * parsed setting is not judged.
 */
export function workerStartProblems(loaded: WorkerEnvResult, disclosureAssetsReviewed: boolean): WorkerStartRefusal {
  const problems: WorkerStartProblem[] = [];
  let policyReason: ReconciliationPolicyFailure | undefined;
  let workSettings: WorkerWorkSetting[] = [];
  const ambient = process.env.NODE_ENV === "production";
  const configuredNodeEnv = loaded.ok ? loaded.env.NODE_ENV : loaded.nodeEnv;
  const configured = configuredNodeEnv === null ? null : configuredNodeEnv === "production";
  if (!ambient && configured !== true) problems.push("NOT_PRODUCTION");
  else if (configured !== null && ambient !== configured) problems.push("NODE_ENV_MISMATCH");
  if (!loaded.ok) problems.push("ENVIRONMENT_INVALID");
  else {
    if (loaded.env.DATABASE_URL === undefined) problems.push("DATABASE_URL_UNSET");
    const { GOOGLE_CLOUD_STORAGE_BUCKET: bucket, GOOGLE_CLOUD_STORAGE_ENDPOINT: endpoint } = loaded.env;
    if (bucket === undefined || endpoint !== undefined) problems.push("STORAGE_NOT_GOOGLE");
    const policy = policyOf(loaded.env);
    if (policy?.ok === false) {
      problems.push("RECONCILIATION_POLICY_INVALID");
      policyReason = policy.reason;
    }
    const items = loaded.env.WORKER_PASS_ITEMS;
    if (items !== undefined && !passItemsAccepted(items)) problems.push("PASS_ITEMS_INVALID");
    workSettings = refusedWorkSettings(loaded.env);
    if (workSettings.length > 0) problems.push("WORK_VALUES_INVALID");
  }
  if (PRODUCTION_ROUTES.length === 0) problems.push("NO_PRODUCTION_ROUTE");
  if (!disclosureAssetsReviewed) problems.push("DISCLOSURE_ASSETS_INVALID");
  const variables = loaded.ok ? [] : loaded.variables;
  const reason = policyReason === undefined ? {} : { policyReason };
  return { problems, variables, ...reason, ...(workSettings.length === 0 ? {} : { workSettings }) };
}

/** The worker's exit codes, as the ops command's (ADR-0205 Decision 2). */
export const WORKER_EXIT_CODES = { done: 0, argumentsRefused: 2, passStopped: 3, notStarted: 4 } as const;

export type WorkerExitCode = (typeof WORKER_EXIT_CODES)[keyof typeof WORKER_EXIT_CODES];

/** Ends the worker with `code` once its output is written: the exit code is set, and the process is never cut off. */
export function setWorkerExitCode(code: WorkerExitCode): void {
  process.exitCode = code;
}

/** Writes a refused start's one line through `logger`, its message a constant (ADR-0182): codes and names alone. */
export function reportWorkerStartRefusal(logger: Pick<Logger, "error">, refusal: WorkerStartRefusal): void {
  const { problems, variables, policyReason, workSettings } = refusal;
  const reason = policyReason === undefined ? {} : { policyReason };
  const work = workSettings === undefined ? {} : { workSettings: [...workSettings] };
  const names = { problems: [...problems], variables: [...variables] };
  logger.error("worker start refused", { ...names, ...reason, ...work });
}

/** How the start check reads its environment, and how a refused start is reported and ended. */
export interface WorkerStart {
  readonly loadEnv: () => WorkerEnvResult;
  readonly report: (refusal: WorkerStartRefusal) => void;
  readonly exit: (code: WorkerExitCode) => void;
}

/**
 * Check this start of the production worker. A refused start is reported once and ended with exit code 4, and
 * nothing is returned; an accepted one returns its parsed environment, the validated reconciliation policy the
 * production assembly takes, the pass size and the six lease and retry values in the shape its `work` takes. The
 * disclosure images are checked by the composer's own check (ADR-0075). The directory is for tests.
 */
export async function checkWorkerStart(
  start: WorkerStart,
  disclosureDirectory: string = WORKER_DISCLOSURE_DIRECTORY,
): Promise<WorkerStartAccepted | null> {
  const loaded = start.loadEnv();
  let refusal = workerStartProblems(loaded, await disclosureLayersAreReviewed(disclosureDirectory));
  if (refusal.problems.length === 0 && loaded.ok) {
    const accepted = acceptedWorkerStart(loaded.env);
    if (accepted !== null) return accepted;
    // Not reached while the schema requires every WORKER_REQUIRED_NUMBERS setting in production; an unset one is
    // named, never left unsaid.
    const unset = WORKER_REQUIRED_NUMBERS.filter((name) => loaded.env[name] === undefined);
    refusal = { problems: ["ENVIRONMENT_INVALID"], variables: unset };
  }
  start.report(refusal);
  start.exit(WORKER_EXIT_CODES.notStarted);
  return null;
}
