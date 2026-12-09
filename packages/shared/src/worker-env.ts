import { z } from "zod";
import {
  cloudStorageIssues,
  databaseAddressIssues,
  serverEnvSchema,
  trustWideningProblems,
  type TrustWideningSetting,
} from "./env";

/**
 * The worker's own environment (ADR-0237): the web app's field definitions for the settings the worker reads, taken
 * from its schema rather than copied, and the same rules for them. No session, health or signing secret, and nothing
 * of a provider: the worker is never given what it does not use.
 */
const web = serverEnvSchema.shape;

/**
 * A whole number written in decimal digits alone (S14): no sign, exponent, base prefix, fraction, blank, padding or
 * leading zero, so the number judged is the one written. Its range is judged by the start check, never here.
 */
const wholeNumber = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number)
  .optional();

/**
 * The lease and the retry delay, in milliseconds, of each step that holds a lease (ADR-0242): media validation,
 * composition and the final validation, in that order. Each range is its runner's own validator's.
 */
export const WORKER_WORK_SETTINGS = [
  "MEDIA_VALIDATION_LEASE_MS",
  "MEDIA_VALIDATION_RETRY_DELAY_MS",
  "COMPOSITION_LEASE_MS",
  "COMPOSITION_RETRY_DELAY_MS",
  "DELIVERABLE_VALIDATION_LEASE_MS",
  "DELIVERABLE_VALIDATION_RETRY_DELAY_MS",
] as const;

export type WorkerWorkSetting = (typeof WORKER_WORK_SETTINGS)[number];

/**
 * The settings with no default that a production worker must be given: the reconciliation policy's two numbers and
 * the pass size (ADR-0241), and the six lease and retry settings (ADR-0242). No value for any of them is written in
 * code; the owner's are set where the job is declared.
 */
export const WORKER_REQUIRED_NUMBERS = [
  "RECONCILIATION_WINDOW_MS",
  "STALE_SUBMITTING_AFTER_MS",
  "WORKER_PASS_ITEMS",
  ...WORKER_WORK_SETTINGS,
] as const;

export const workerEnvSchema = z
  .object({
    NODE_ENV: web.NODE_ENV,
    DATABASE_URL: web.DATABASE_URL,
    GOOGLE_CLOUD_STORAGE_BUCKET: web.GOOGLE_CLOUD_STORAGE_BUCKET,
    GOOGLE_CLOUD_STORAGE_ENDPOINT: web.GOOGLE_CLOUD_STORAGE_ENDPOINT,
    LOG_LEVEL: web.LOG_LEVEL,
    RECONCILIATION_WINDOW_MS: wholeNumber,
    STALE_SUBMITTING_AFTER_MS: wholeNumber,
    WORKER_PASS_ITEMS: wholeNumber,
    MEDIA_VALIDATION_LEASE_MS: wholeNumber,
    MEDIA_VALIDATION_RETRY_DELAY_MS: wholeNumber,
    COMPOSITION_LEASE_MS: wholeNumber,
    COMPOSITION_RETRY_DELAY_MS: wholeNumber,
    DELIVERABLE_VALIDATION_LEASE_MS: wholeNumber,
    DELIVERABLE_VALIDATION_RETRY_DELAY_MS: wholeNumber,
  })
  .superRefine((env, ctx) => {
    for (const issue of [...cloudStorageIssues(env), ...databaseAddressIssues(env)]) {
      ctx.addIssue({ code: "custom", path: [issue.name], message: issue.message });
    }
    if (env.NODE_ENV !== "production") return;
    for (const name of WORKER_REQUIRED_NUMBERS) {
      if (env[name] === undefined) ctx.addIssue({ code: "custom", path: [name], message: `${name} is required` });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/**
 * The settings the trust-widening rule reads (ADR-0184). The worker runs that rule on its raw environment, as the ops
 * command does (ADR-0205 Decision 4), since its schema does not name them; a refusal never names them either.
 */
export const TRUST_WIDENING_SETTINGS = [
  "NODE_DEBUG",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_OPTIONS",
  "NODE_USE_SYSTEM_CA",
  "OPENSSL_CONF",
] as const satisfies readonly TrustWideningSetting[];

/**
 * A name a refused worker environment may report: one of the worker schema's keys, and nothing else (C-1). A refused
 * trust-widening setting refuses the environment without being named.
 */
export type WorkerEnvVariable = keyof WorkerEnv;

/** Every name {@link WorkerEnvVariable} allows, in the order a refusal lists them. */
export const WORKER_ENV_VARIABLES: readonly WorkerEnvVariable[] = Object.keys(
  workerEnvSchema.shape,
) as (keyof WorkerEnv)[];

/**
 * The worker's environment as read: the parsed settings, or the names of those refused and the configured `NODE_ENV`
 * when that one alone can be read. Never a value, a message or the schema's text.
 */
export type WorkerEnvResult =
  | { readonly ok: true; readonly env: WorkerEnv }
  | {
      readonly ok: false;
      readonly nodeEnv: WorkerEnv["NODE_ENV"] | null;
      readonly variables: readonly WorkerEnvVariable[];
    };

/**
 * Read the worker's environment from `source`. Nothing is cached and nothing is thrown: a refusal is the names of the
 * refused settings, only ever names from {@link WORKER_ENV_VARIABLES}.
 */
export function loadWorkerEnv(source: Readonly<Record<string, string | undefined>> = process.env): WorkerEnvResult {
  const parsed = workerEnvSchema.safeParse(source);
  const refused = new Set<string>(trustWideningProblems(source).map((problem) => problem.name));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) refused.add(String(issue.path[0]));
  }
  if (parsed.success && refused.size === 0) return { ok: true, env: parsed.data };
  const nodeEnv = web.NODE_ENV.safeParse(source.NODE_ENV);
  return {
    ok: false,
    nodeEnv: nodeEnv.success ? nodeEnv.data : null,
    variables: WORKER_ENV_VARIABLES.filter((name) => refused.has(name)),
  };
}
