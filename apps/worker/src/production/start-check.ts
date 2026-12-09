import {
  validateReconciliationPolicy,
  type ReconciliationPolicy,
  type ReconciliationPolicyFailure,
  type ReconciliationPolicyResult,
} from "@app/domain";
import type { Logger } from "@app/observability";
import { WORKER_REQUIRED_NUMBERS, type WorkerEnv, type WorkerEnvResult, type WorkerEnvVariable } from "@app/shared";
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
 * `RECONCILIATION_POLICY_INVALID` alone, the domain validator's closed reason; never a value.
 */
export interface WorkerStartRefusal {
  readonly problems: readonly WorkerStartProblem[];
  readonly variables: readonly WorkerEnvVariable[];
  readonly policyReason?: ReconciliationPolicyFailure;
}

/** A start the check accepts: its parsed environment, the validated policy and the pass size (ADR-0241). */
export interface WorkerStartAccepted {
  readonly env: WorkerEnv;
  readonly policy: ReconciliationPolicy;
  readonly passItems: number;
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
 * What a start with no problem is given (ADR-0241 Decision 4): its parsed environment, the policy the domain's
 * validator takes and the pass size; `null` where either setting is unset or refused.
 */
export function acceptedWorkerStart(env: WorkerEnv): WorkerStartAccepted | null {
  const policy = policyOf(env);
  const passItems = env.WORKER_PASS_ITEMS;
  if (policy?.ok !== true || passItems === undefined || !passItemsAccepted(passItems)) return null;
  return { env, policy: policy.policy, passItems };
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
  }
  if (PRODUCTION_ROUTES.length === 0) problems.push("NO_PRODUCTION_ROUTE");
  if (!disclosureAssetsReviewed) problems.push("DISCLOSURE_ASSETS_INVALID");
  const variables = loaded.ok ? [] : loaded.variables;
  return policyReason === undefined ? { problems, variables } : { problems, variables, policyReason };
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
  const { problems, variables, policyReason } = refusal;
  const reason = policyReason === undefined ? {} : { policyReason };
  logger.error("worker start refused", { problems: [...problems], variables: [...variables], ...reason });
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
 * production assembly takes and the pass size. The disclosure images are checked by the composer's own check
 * (ADR-0075). The directory is for tests.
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
    // Not reached while the schema requires the three in production; an unset one is named, never left unsaid.
    const unset = WORKER_REQUIRED_NUMBERS.filter((name) => loaded.env[name] === undefined);
    refusal = { problems: ["ENVIRONMENT_INVALID"], variables: unset };
  }
  start.report(refusal);
  start.exit(WORKER_EXIT_CODES.notStarted);
  return null;
}
