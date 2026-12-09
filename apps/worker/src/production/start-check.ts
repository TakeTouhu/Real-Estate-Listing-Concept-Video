import type { Logger } from "@app/observability";
import type { WorkerEnv, WorkerEnvResult, WorkerEnvVariable } from "@app/shared";
import { disclosureLayersAreReviewed } from "@app/storage/disclosure-check";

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

/** What a refused start reports: closed codes, and the names of the settings refused; never a value. */
export interface WorkerStartRefusal {
  readonly problems: readonly WorkerStartProblem[];
  readonly variables: readonly WorkerEnvVariable[];
}

/**
 * Why this start of the production worker is refused, or none. The configured `NODE_ENV` comes through the schema;
 * the ambient one is the process's own, read here and never passed in, so neither can vouch for the other. Where the
 * environment does not parse, the configured value counts only if it can be read alone, and a rule that needs a
 * parsed setting is not judged.
 */
export function workerStartProblems(loaded: WorkerEnvResult, disclosureAssetsReviewed: boolean): WorkerStartRefusal {
  const problems: WorkerStartProblem[] = [];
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
  }
  if (PRODUCTION_ROUTES.length === 0) problems.push("NO_PRODUCTION_ROUTE");
  if (!disclosureAssetsReviewed) problems.push("DISCLOSURE_ASSETS_INVALID");
  return { problems, variables: loaded.ok ? [] : loaded.variables };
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
  logger.error("worker start refused", { problems: [...refusal.problems], variables: [...refusal.variables] });
}

/** How the start check reads its environment, and how a refused start is reported and ended. */
export interface WorkerStart {
  readonly loadEnv: () => WorkerEnvResult;
  readonly report: (refusal: WorkerStartRefusal) => void;
  readonly exit: (code: WorkerExitCode) => void;
}

/**
 * Check this start of the production worker. A refused start is reported once and ended with exit code 4, and
 * nothing is returned; an accepted one returns its parsed environment. The disclosure images are checked by the
 * composer's own check (ADR-0075). The directory is for tests.
 */
export async function checkWorkerStart(
  start: WorkerStart,
  disclosureDirectory: string = WORKER_DISCLOSURE_DIRECTORY,
): Promise<WorkerEnv | null> {
  const loaded = start.loadEnv();
  const refusal = workerStartProblems(loaded, await disclosureLayersAreReviewed(disclosureDirectory));
  if (refusal.problems.length === 0 && loaded.ok) return loaded.env;
  start.report(refusal);
  start.exit(WORKER_EXIT_CODES.notStarted);
  return null;
}
