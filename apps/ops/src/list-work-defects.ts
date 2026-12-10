import { parseArgs } from "node:util";
import type { ListedWorkDefect, WorkDefectListing, WorkDefectListingRequest } from "@app/domain";
import { parseInstant } from "./instant";
import {
  CREDENTIAL_REFUSAL,
  NOT_ALLOWED,
  ORGANIZATION_ID,
  disconnectFailed,
  environmentProblems,
  holdsCredential,
  parseFailure,
  reducedCode,
  type RunOutput,
} from "./provision-subscription";

/**
 * The operator command that lists work defects (PT-16c, ADR-0248), in the invoicing export's shape (ADR-0069).
 *
 * It reads the records made at or after `--since`, of every organization or of `--organization`'s alone, and writes
 * nothing to them. Like the other operator commands, it runs with the database credentials of whoever runs it, which
 * is the privilege; every organization listed is audited with the declared operator, the reason and how many of its
 * records were listed, in the read's own transaction, and nothing is printed before that commits. Until the listing
 * has a role, grants, secret and job of its own (C-22), it runs against development and CI databases only.
 */

export const USAGE = [
  "Usage: pnpm --filter @app/ops list-work-defects \\",
  "  --since <first instant, inclusive, e.g. 2026-12-01T00:00:00+09:00> \\",
  "  [--organization <organization id: its records alone>] \\",
  "  --operator <your name> \\",
  "  --reason <why, e.g. finding the held deliverables>",
].join("\n");

const OPTIONS = {
  since: { type: "string" },
  organization: { type: "string" },
  operator: { type: "string" },
  reason: { type: "string" },
} as const;

/** The limits of `provision-subscription` and `export-unit-purchases` (ADR-0205 Decision 1, ADR-0069). */
const LIMITS = { organization: 100, operator: 200, reason: 500 } as const;

export type ParsedListArguments =
  | { readonly ok: true; readonly value: WorkDefectListingRequest }
  | { readonly ok: false; readonly error: string };

/** A free-text value, refused as provisioning refuses its own (ADR-0205 Decision 1), in a line repeating none of it. */
function text(raw: unknown, name: keyof typeof LIMITS, errors: string[]): string {
  const given = typeof raw === "string" ? raw : "";
  const value = given.trim();
  if (raw === undefined) errors.push(`--${name} is required`);
  else if (NOT_ALLOWED.test(given)) errors.push(`--${name} holds a character that is not allowed`);
  else if (value === "") errors.push(`--${name} needs a value that is not blank`);
  else if (value.length > LIMITS[name]) errors.push(`--${name} is longer than ${LIMITS[name]} characters`);
  else if (name === "organization" && !ORGANIZATION_ID.test(value)) {
    errors.push('--organization may hold only letters, digits, "_" and "-"');
  }
  return value;
}

/** Read and validate the command line. Every option but `--organization` is required; nothing is defaulted. */
export function parseListArguments(argv: readonly string[]): ParsedListArguments {
  if (holdsCredential(argv)) return { ok: false, error: CREDENTIAL_REFUSAL };
  let values: Record<string, unknown>;
  try {
    ({ values } = parseArgs({ args: [...argv], strict: true, allowPositionals: false, options: OPTIONS }));
  } catch (error) {
    return { ok: false, error: parseFailure(error, argv, OPTIONS) };
  }

  const errors: string[] = [];
  const since = parseInstant(typeof values.since === "string" ? values.since.trim() : "");
  if (since === null) {
    errors.push("--since must be an ISO 8601 instant with a time zone, e.g. 2026-12-01T00:00:00+09:00");
  }
  const organizationId = values.organization === undefined ? null : text(values.organization, "organization", errors);
  const name = text(values.operator, "operator", errors);
  const reason = text(values.reason, "reason", errors);
  if (errors.length > 0 || since === null) return { ok: false, error: errors.join("\n") };
  return { ok: true, value: { since, organizationId, operator: { name, reason } } };
}

/**
 * Why this environment must not start the listing, one line each, or none: provisioning's rule (ADR-0205 Decision 4),
 * checked before any database client exists. No value is repeated.
 */
export function listStartProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  return environmentProblems(env).map(
    (problem) => `Not started: ${problem}. Nothing was listed or audited; the environment must change first.`,
  );
}

/** One record's line: when it was recorded, its organization, step, subject, family and code. */
export function defectLine(defect: ListedWorkDefect): string {
  const { createdAt, organizationId, step, subjectId, family, code } = defect;
  return [createdAt.toISOString(), organizationId, step, subjectId, family, code].join(" ");
}

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** List, audited, and the lines to print: one per record, oldest first, then the count. */
export async function runListWorkDefects(
  listing: WorkDefectListing,
  request: WorkDefectListingRequest,
): Promise<readonly string[]> {
  const defects = await listing.listForOperator(request);
  if (defects.length === 0) {
    const whose = request.organizationId === null ? "" : " of --organization";
    return [`No work defect${whose} was recorded at or after --since. Nothing was listed or audited.`];
  }
  const organizations = new Set(defects.map((defect) => defect.organizationId)).size;
  return [
    ...defects.map(defectLine),
    `${counted(defects.length, "work defect")} of ${counted(organizations, "organization")} listed; ` +
      "each organization listed was audited.",
  ];
}

/** The line for a run that threw: exit 3, the error reduced to a code (ADR-0205 Decision 3). */
export function notListed(error: unknown): string {
  return (
    `Not completed (${reducedCode(error)}): nothing was listed, ` +
    "and whether its audit entries were written is not known."
  );
}

/**
 * Run it, print its lines once it has returned, then let the database client go, and return the exit code: 0, or 3
 * when the run threw, which prints nothing of the listing (ADR-0205 Decisions 2 and 3). A failure to disconnect
 * after the lines only adds a line.
 */
export async function listAndReport(
  run: () => Promise<readonly string[]>,
  disconnect: () => Promise<void>,
  output: RunOutput,
): Promise<0 | 3> {
  let lines: readonly string[] | null = null;
  try {
    lines = await run();
  } catch (error) {
    output.err(notListed(error));
  }
  for (const line of lines ?? []) output.out(line);
  try {
    await disconnect();
  } catch (error) {
    output.err(disconnectFailed(error));
  }
  return lines === null ? 3 : 0;
}
