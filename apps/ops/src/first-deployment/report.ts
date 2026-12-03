import type { Runtime, Target } from "./gate";

/**
 * What a first-deployment run prints (ADR-0225): one JSON line per check on
 * standard output, then one summary line. A check declares its facts' keys
 * and, for each, `number`, `boolean` or its own list of words; a value is a
 * finite number, a boolean or one of those words, and nothing else is
 * printed. A crash prints one fixed line on standard error.
 */

export const OUTCOMES = ["pass", "fail", "observed", "not-measurable", "not-run", "error"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type FactRule = "number" | "boolean" | readonly string[];
export type FactSchema = Readonly<Record<string, FactRule>>;
export type FactValue = number | boolean | string;

/**
 * The codes an `error` line or a crash may name: the adapter's and the
 * probe's own, the transport codes listed here, the two application codes a
 * refusal of a key or a setting carries, `FACTS_REFUSED` for a check whose
 * result is not its declared shape, and `other` for anything else.
 */
export const ERROR_CODES = [
  "STORAGE_TIMEOUT",
  "STORAGE_CREDENTIAL_UNAVAILABLE",
  "STORAGE_FORBIDDEN",
  "STORAGE_RATE_LIMITED",
  "STORAGE_UNAVAILABLE",
  "STORAGE_BUCKET_MISSING",
  "STORAGE_OBJECT_CHANGED",
  "STORAGE_REFUSED",
  "STORAGE_UNEXPECTED_ANSWER",
  "STORAGE_BODY_CANCELLED",
  "STORAGE_FILE_CHANGED",
  "STORAGE_PRECONDITION_FAILED",
  "STORAGE_UNKNOWN_UPLOAD",
  "STORAGE_UPLOAD_BUSY",
  "STORAGE_UPLOAD_FAILED",
  "STORAGE_PART_REFUSED",
  "STORAGE_UNREACHABLE",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "CONFIGURATION_ERROR",
  "INTERNAL_ERROR",
  "FACTS_REFUSED",
  "other",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** The facts of an `error` line. */
export const ERROR_FACTS: FactSchema = { code: ERROR_CODES };

/** A check's id, such as `RP1` or `RP1b`; a fact's key; one of a check's words. */
export const CHECK_ID = /^[A-Z]{2}[0-9]{1,2}[a-z]?$/;
const FACT_KEY = /^[a-z][A-Za-z0-9]{0,31}$/;
const WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;

/** The listed code an error carries, read from its own `code` alone; never its message, cause or anything else. */
export function errorCodeOf(error: unknown): ErrorCode {
  try {
    const code: unknown = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
    return ERROR_CODES.find((listed) => listed === code) ?? "other";
  } catch {
    // An error whose code cannot be read names nothing.
    return "other";
  }
}

/** Whether a declared schema is one: keys and words of the listed shapes. */
export function isFactSchema(schema: FactSchema): boolean {
  return Object.entries(schema).every(
    ([key, rule]) =>
      FACT_KEY.test(key) &&
      (rule === "number" ||
        rule === "boolean" ||
        (Array.isArray(rule) && rule.length > 0 && rule.every((word) => WORD.test(word)))),
  );
}

/** `facts`, when every key is declared and every value meets its key's rule; `null` otherwise. */
export function allowedFacts(schema: FactSchema, facts: unknown): Readonly<Record<string, FactValue>> | null {
  if (typeof facts !== "object" || facts === null || Array.isArray(facts)) return null;
  const allowed: Record<string, FactValue> = {};
  for (const [key, value] of Object.entries(facts)) {
    const rule = Object.hasOwn(schema, key) ? schema[key] : undefined;
    const fits =
      rule === "number"
        ? typeof value === "number" && Number.isFinite(value)
        : rule === "boolean"
          ? typeof value === "boolean"
          : rule !== undefined && typeof value === "string" && rule.includes(value);
    if (!fits) return null;
    allowed[key] = value as FactValue;
  }
  return allowed;
}

export interface CheckLine {
  readonly check: string;
  readonly target: Target;
  readonly runtime: Runtime;
  readonly outcome: Outcome;
  readonly facts: Readonly<Record<string, FactValue>>;
}

export function summaryOf(outcomes: readonly Outcome[]): Readonly<Record<Outcome, number>> {
  const counts = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0])) as Record<Outcome, number>;
  for (const outcome of outcomes) counts[outcome] += 1;
  return counts;
}

/** 0 when no check failed or erred, 1 otherwise. A refused start is 2, before any check. */
export function exitCodeOf(outcomes: readonly Outcome[]): 0 | 1 {
  return outcomes.some((outcome) => outcome === "fail" || outcome === "error") ? 1 : 0;
}

/** The one line a crash prints on standard error. */
export function crashLine(error: unknown): string {
  return `${JSON.stringify({ error: errorCodeOf(error) })}\n`;
}
