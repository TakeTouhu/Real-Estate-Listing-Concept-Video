import { parseArgs, type ParseArgsConfig } from "node:util";
import {
  AGREED_MONTHLY_AMOUNT_YEN,
  provisionFromSalesContract,
  type CustomerPlanKey,
  type SalesContractProvisioning,
  type SubscriptionRepository,
} from "@app/domain";
import { databaseTlsProblems, trustWideningProblems } from "@app/shared";
import { parseInstant } from "./instant";

/**
 * The operator command that gives an organization the plan its sales contract
 * names (ADR-0066 Decisions 1 and 2).
 *
 * It runs outside the web app, with the database credentials of whoever runs
 * it, which is the privilege. It reads no customer content, and it records who
 * ran it and why in the audit entry. It writes only a `SALES_ASSISTED`
 * subscription: a self-service one comes from its payment processor.
 */

export const USAGE = [
  "Usage: provision-subscription \\",
  "  --organization <organization id> \\",
  "  --plan standard|premium|enterprise \\",
  "  [--monthly-amount-yen <agreed monthly amount, whole yen, tax-exclusive; Enterprise only, and required>] \\",
  "  --starts <contract start, ISO 8601 with a time zone, e.g. 2026-11-01T00:00:00+09:00> \\",
  "  --contract <contract number> \\",
  "  --operator <your name> \\",
  "  --reason <why, e.g. the order it fulfils>",
].join("\n");

const PLAN_KEYS: readonly CustomerPlanKey[] = ["standard", "premium", "enterprise"];

const LIMITS = { organization: 100, contract: 200, operator: 200, reason: 500 } as const;

const OPTIONS = {
  organization: { type: "string" },
  plan: { type: "string" },
  starts: { type: "string" },
  contract: { type: "string" },
  operator: { type: "string" },
  reason: { type: "string" },
  "monthly-amount-yen": { type: "string" },
} as const;

/**
 * A user or a password inside an address, in any argument (ADR-0205 Decision 1). It is
 * looked for in the raw arguments, before anything reads them, and is never shown.
 */
const CREDENTIAL = [/[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/i, /\b(password|passwd|pwd|sslpassword)=/i] as const;

/** Whether any raw argument holds a user or a password inside an address; the listing (ADR-0248) asks it too. */
export function holdsCredential(argv: readonly string[]): boolean {
  return argv.some((argument) => CREDENTIAL.some((pattern) => pattern.test(argument)));
}

export const CREDENTIAL_REFUSAL = "An argument holds an address with a user or password; it is not shown.";

/** Control characters, the two Unicode line separators and the bidirectional controls. */
export const NOT_ALLOWED = /[\p{Cc}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

/** An organization id holds only letters, digits, `_` and `-` (ADR-0205 Decision 1). */
export const ORGANIZATION_ID = /^[A-Za-z0-9_-]+$/;

export type ParsedArguments =
  | { readonly ok: true; readonly value: SalesContractProvisioning }
  | { readonly ok: false; readonly error: string };

function text(values: Record<string, unknown>, name: keyof typeof LIMITS): string | string[] {
  const raw = values[name];
  const given = typeof raw === "string" ? raw : "";
  if (NOT_ALLOWED.test(given)) return [`--${name} holds a character that is not allowed`];
  const value = given.trim();
  if (value === "") return [`--${name} is required`];
  if (value.length > LIMITS[name]) return [`--${name} is longer than ${LIMITS[name]} characters`];
  if (name === "organization" && !ORGANIZATION_ID.test(value)) {
    return ['--organization may hold only letters, digits, "_" and "-"'];
  }
  return value;
}

type Options = NonNullable<ParseArgsConfig["options"]>;

function optionTokens(argv: readonly string[], options: Options) {
  const args = [...argv];
  const { tokens } = parseArgs({ args, options, strict: false, allowPositionals: true, tokens: true });
  return tokens.flatMap((token) => (token.kind === "option" ? [token] : []));
}

/**
 * Node's own message quotes the argument it could not read, so it is never shown: each
 * failure becomes fixed text that names at most an option (ADR-0205 Decision 1).
 * Exported for its tests and for the listing (ADR-0248), which passes its own options.
 */
export function parseFailure(error: unknown, argv: readonly string[], options: Options = OPTIONS): string {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  const known: ReadonlySet<string> = new Set(Object.keys(options));
  switch (code) {
    case "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL":
      return "Positional arguments are not accepted.";
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION": {
      const name = optionTokens(argv, options).find((token) => !known.has(token.name))?.rawName ?? "";
      return /^--[a-z-]+$/.test(name) ? `An unknown option was given: ${name}.` : "An unknown option was given.";
    }
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE": {
      const missing = optionTokens(argv, options).find(
        (token) =>
          known.has(token.name) &&
          // Node's rule: a value is missing when it is longer than one character and starts with "-".
          (token.value === undefined ||
            (!token.inlineValue && token.value.length > 1 && token.value.startsWith("-"))),
      );
      return missing === undefined ? "Unreadable arguments." : `--${missing.name} needs a value.`;
    }
    default:
      return "Unreadable arguments.";
  }
}

export const MONTHLY_AMOUNT_REFUSAL =
  `--monthly-amount-yen must be whole yen in digits, from ${AGREED_MONTHLY_AMOUNT_YEN.min} to ` +
  `${AGREED_MONTHLY_AMOUNT_YEN.max}`;

/**
 * The agreed monthly amount, required for Enterprise and refused for the other plans (ADR-0208). Its
 * refusals are fixed lines that never repeat the value; the lowest amount is the domain's (ADR-0207 Q2(b)).
 */
function monthlyAmount(values: Record<string, unknown>, planKey: CustomerPlanKey | undefined): number | null | string {
  const raw = values["monthly-amount-yen"];
  if (raw === undefined) {
    return planKey === "enterprise" ? "--monthly-amount-yen is required for --plan enterprise" : null;
  }
  if (planKey !== undefined && planKey !== "enterprise") {
    return "--monthly-amount-yen is accepted only with --plan enterprise";
  }
  // Only spaces are trimmed: a line break, a tab or any other character leaves it not digits, so refused.
  const digits = typeof raw === "string" ? raw.replace(/^ +| +$/g, "") : "";
  const amount = /^[0-9]{1,10}$/.test(digits) ? Number(digits) : Number.NaN;
  return amount >= AGREED_MONTHLY_AMOUNT_YEN.min && amount <= AGREED_MONTHLY_AMOUNT_YEN.max
    ? amount
    : MONTHLY_AMOUNT_REFUSAL;
}

/**
 * Read and validate the command line. Every option is required, except the agreed monthly amount, which
 * Enterprise alone requires (ADR-0208); nothing is defaulted.
 */
export function parseProvisionArguments(argv: readonly string[]): ParsedArguments {
  if (holdsCredential(argv)) {
    return { ok: false, error: CREDENTIAL_REFUSAL };
  }
  let values: Record<string, unknown>;
  try {
    ({ values } = parseArgs({ args: [...argv], strict: true, allowPositionals: false, options: OPTIONS }));
  } catch (error) {
    return { ok: false, error: parseFailure(error, argv) };
  }

  const errors: string[] = [];
  const organizationId = text(values, "organization");
  const contractReference = text(values, "contract");
  const operatorName = text(values, "operator");
  const reason = text(values, "reason");
  for (const field of [organizationId, contractReference, operatorName, reason]) {
    if (Array.isArray(field)) errors.push(...field);
  }

  const plan = typeof values.plan === "string" ? values.plan.trim() : "";
  const planKey = PLAN_KEYS.find((key) => key === plan);
  if (planKey === undefined) errors.push("--plan must be standard, premium or enterprise");
  const agreedMonthlyAmountYenExTax = monthlyAmount(values, planKey);
  if (typeof agreedMonthlyAmountYenExTax === "string") errors.push(agreedMonthlyAmountYenExTax);

  const startsAt = parseInstant(typeof values.starts === "string" ? values.starts.trim() : "");
  if (startsAt === null) {
    errors.push("--starts must be an ISO 8601 instant with a time zone, e.g. 2026-11-01T00:00:00+09:00");
  }

  if (
    errors.length > 0 ||
    planKey === undefined ||
    startsAt === null ||
    typeof agreedMonthlyAmountYenExTax === "string" ||
    Array.isArray(organizationId) ||
    Array.isArray(contractReference) ||
    Array.isArray(operatorName) ||
    Array.isArray(reason)
  ) {
    return { ok: false, error: errors.join("\n") };
  }
  return {
    ok: true,
    value: {
      organizationId,
      planKey,
      startsAt,
      contractReference,
      agreedMonthlyAmountYenExTax,
      operator: { name: operatorName, reason },
    },
  };
}

/**
 * A code taken from an error is letters, digits and "_" (Prisma's `P1001`, Node.js's `ECONNREFUSED`), so it
 * cannot carry an address or a sentence; anything else is passed over.
 */
const ERROR_CODE = /^[A-Za-z0-9_]{1,64}$/;

/**
 * What a thrown value is reduced to before anything is printed (ADR-0205 Decision 3): never its message or
 * stack, which can name the database's host. The first of its `errorCode` (Prisma's initialization errors),
 * its `.code` (Prisma's known request errors), its class name if that is letters only, or `UNKNOWN`.
 */
export function reducedCode(error: unknown): string {
  try {
    if (typeof error !== "object" || error === null) return "UNKNOWN";
    const candidates = ["errorCode" in error ? error.errorCode : undefined, "code" in error ? error.code : undefined];
    const code = candidates.find((value) => typeof value === "string" && ERROR_CODE.test(value));
    if (typeof code === "string") return code;
    // Any object's class, as the ADR says; one with no constructor (a null prototype) has none.
    const className = typeof error.constructor === "function" ? error.constructor.name : "";
    return /^[A-Za-z]+$/.test(className) ? className : "UNKNOWN";
  } catch {
    return "UNKNOWN";
  }
}

/** The line for a run that threw: exit 3 (ADR-0205 Decision 2). */
export function notCompleted(error: unknown): string {
  return (
    `Not completed (${reducedCode(error)}): whether anything was written is not known. ` +
    "Run it again with the same arguments: a replay writes nothing."
  );
}

/** The line added when the client cannot be let go after a printed result (ADR-0205 Decision 3). */
export function disconnectFailed(error: unknown): string {
  return `Disconnect failed (${reducedCode(error)}); the result above stands.`;
}

/**
 * Why this environment must not start the command, one line each, or none (ADR-0205 Decision 4): in
 * production a setting that widens what Node.js trusts, as the web app refuses it, and an address that does
 * not verify the database server (C-10), and whatever the environment, no database address. A
 * misconfiguration check, not a control; no value is repeated.
 */
export function startProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  return environmentProblems(env).map(
    (problem) =>
      `Not started: ${problem}. Nothing was written; the job's configuration must change before it is run again.`,
  );
}

/** The problems alone, which the listing (ADR-0248) words as its own refusal. */
export function environmentProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  const problems = trustWideningProblems(env).map((problem) => problem.message);
  const address = env.DATABASE_URL ?? "";
  if (address.trim() === "") problems.push("DATABASE_URL is not set");
  else if (env.NODE_ENV === "production") problems.push(...databaseTlsProblems(address));
  return problems;
}

export interface RunOutput {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

/**
 * Run it, print how it ended, then let the database client go, and return the exit code (ADR-0205
 * Decisions 2 and 3): the result's 0 or 1, or 3 when the run threw. The result is printed first, so a
 * failure to disconnect only adds a line; when the run threw, its "Not completed" line is the result.
 */
export async function provisionAndReport(
  run: () => Promise<ProvisionResult>,
  disconnect: () => Promise<void>,
  output: RunOutput,
): Promise<0 | 1 | 3> {
  let result: { readonly exitCode: 0 | 1 | 3; readonly message: string };
  try {
    result = await run();
  } catch (error) {
    result = { exitCode: 3, message: notCompleted(error) };
  }
  if (result.exitCode === 0) output.out(result.message);
  else output.err(result.message);
  try {
    await disconnect();
  } catch (error) {
    output.err(disconnectFailed(error));
  }
  return result.exitCode;
}

export interface ProvisionResult {
  /** 0 when the organization has this plan afterwards, 1 when it was refused. */
  readonly exitCode: 0 | 1;
  readonly message: string;
}

const PLAN_NAMES: Record<CustomerPlanKey, string> = {
  standard: "Standard",
  premium: "Premium",
  enterprise: "Enterprise",
};

/** Whole yen, grouped by thousands, as `¥298,000`; written out, so no locale chooses it. */
function yen(amount: number): string {
  return `¥${String(amount).replace(/\B(?=(\d{3})+$)/g, ",")}`;
}

/** An Enterprise plan's agreed monthly amount as a receipt states it (ADR-0208); nothing for the other plans. */
function agreedAmount(planKey: CustomerPlanKey, amount: number | null | undefined): string {
  if (planKey !== "enterprise") return "";
  return amount == null ? ", no agreed monthly amount" : `, ${yen(amount)} a month tax-exclusive`;
}

/**
 * What a conflict says of the stored amount: only whether one is recorded, never its figure, so a mistyped
 * organization id prints no other organization's price (ADR-0208 "Accepted cost").
 */
function heldAmount(planKey: CustomerPlanKey, amount: number | null | undefined): string {
  if (planKey !== "enterprise") return "";
  return amount == null ? ", no agreed monthly amount" : ", an agreed monthly amount";
}

/** Provision, and say plainly what happened. */
export async function runProvisionSubscription(
  subscriptions: Pick<SubscriptionRepository, "provision" | "findByOrganization">,
  input: SalesContractProvisioning,
): Promise<ProvisionResult> {
  const outcome = await provisionFromSalesContract(subscriptions, input);
  const amount = agreedAmount(input.planKey, input.agreedMonthlyAmountYenExTax);
  const facts =
    `${PLAN_NAMES[input.planKey]}, invoice-paid${amount}, from ${input.startsAt.toISOString()}, ` +
    `contract ${input.contractReference}`;
  switch (outcome.kind) {
    case "PROVISIONED":
      return {
        exitCode: 0,
        message: `Provisioned organization ${input.organizationId}: ${facts}. Audited with operator ${input.operator.name}.`,
      };
    case "ALREADY_PROVISIONED":
      return {
        exitCode: 0,
        message: `Organization ${input.organizationId} already has exactly this plan (${facts}). Nothing was written.`,
      };
    case "CONFLICT": {
      const existing = await subscriptions.findByOrganization(input.organizationId);
      const held =
        existing === null
          ? "a different subscription"
          : `${PLAN_NAMES[existing.planKey]}, ${existing.channel === "SALES_ASSISTED" ? "invoice-paid" : "card-paid"}` +
            `${heldAmount(existing.planKey, existing.agreedMonthlyAmountYenExTax)}, ` +
            `from ${existing.anchorAt.toISOString()}, reference ${existing.commercialReference}`;
      return {
        exitCode: 1,
        message: `Refused: organization ${input.organizationId} already has ${held}. This command does not change a plan. Nothing was written.`,
      };
    }
    case "ORGANIZATION_NOT_FOUND":
      return { exitCode: 1, message: `Refused: there is no organization ${input.organizationId}. Nothing was written.` };
    case "CHANNEL_NOT_OFFERED":
    case "INVALID_SUBSCRIPTION":
      return {
        exitCode: 1,
        message: `Refused as invalid (${outcome.kind}). Nothing was written.`,
      };
  }
}
