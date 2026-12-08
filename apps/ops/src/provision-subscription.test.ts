import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  OrganizationSubscription,
  ProvisionSubscriptionInput,
  ProvisionSubscriptionOutcome,
  SalesContractProvisioning,
} from "@app/domain";
import {
  CREDENTIAL_REFUSAL,
  MONTHLY_AMOUNT_REFUSAL,
  USAGE,
  disconnectFailed,
  notCompleted,
  parseFailure,
  parseProvisionArguments,
  provisionAndReport,
  runProvisionSubscription,
  startProblems,
  type ProvisionResult,
} from "./provision-subscription";

/**
 * The operator command that gives an organization its contract's plan (UP-1,
 * ADR-0066 Decisions 1 and 2): every option required, the start an explicit
 * instant, and each outcome said plainly with the right exit code.
 */

const VALID = [
  "--organization",
  "org_1",
  "--plan",
  "premium",
  "--starts",
  "2026-11-01T00:00:00+09:00",
  "--contract",
  "VT-2026-001",
  "--operator",
  "Aoi Tanaka",
  "--reason",
  "Signed order 12",
];

function without(option: string): string[] {
  const index = VALID.indexOf(option);
  return [...VALID.slice(0, index), ...VALID.slice(index + 2)];
}

function replacing(option: string, value: string): string[] {
  const args = [...VALID];
  args[args.indexOf(option) + 1] = value;
  return args;
}

function errorOf(argv: readonly string[]): string {
  const parsed = parseProvisionArguments(argv);
  if (parsed.ok) throw new Error("expected a refusal");
  return parsed.error;
}

describe("reading the command line", () => {
  it("reads every option, trimmed, and the start as the instant it names", () => {
    expect(parseProvisionArguments(replacing("--operator", "  Aoi Tanaka  "))).toEqual({
      ok: true,
      value: {
        organizationId: "org_1",
        planKey: "premium",
        startsAt: new Date("2026-10-31T15:00:00.000Z"),
        contractReference: "VT-2026-001",
        agreedMonthlyAmountYenExTax: null,
        operator: { name: "Aoi Tanaka", reason: "Signed order 12" },
      },
    });
  });

  it.each(["standard", "premium"])("accepts the %s plan", (plan) => {
    const parsed = parseProvisionArguments(replacing("--plan", plan));
    expect(parsed.ok && parsed.value.planKey).toBe(plan);
  });

  it("accepts the enterprise plan with its agreed monthly amount, and only with it (ADR-0208)", () => {
    const parsed = parseProvisionArguments([...replacing("--plan", "enterprise"), "--monthly-amount-yen", "298000"]);
    expect(parsed.ok && [parsed.value.planKey, parsed.value.agreedMonthlyAmountYenExTax]).toEqual([
      "enterprise",
      298_000,
    ]);
    expect(errorOf(replacing("--plan", "enterprise"))).toBe("--monthly-amount-yen is required for --plan enterprise");
  });

  it.each(["--organization", "--plan", "--starts", "--contract", "--operator", "--reason"])(
    "requires %s",
    (option) => {
      expect(errorOf(without(option))).toContain(option);
    },
  );

  it.each(["--organization", "--contract", "--operator", "--reason"])("refuses a blank %s", (option) => {
    expect(errorOf(replacing(option, "   "))).toBe(`${option} is required`);
  });

  it.each([
    ["--organization", 100],
    ["--contract", 200],
    ["--operator", 200],
    ["--reason", 500],
  ] as const)("refuses %s longer than %i characters, and accepts exactly that many", (option, limit) => {
    expect(errorOf(replacing(option, "x".repeat(limit + 1)))).toBe(
      `${option} is longer than ${limit} characters`,
    );
    expect(parseProvisionArguments(replacing(option, "x".repeat(limit))).ok).toBe(true);
  });

  it.each(["free", "Premium", "", "self-service"])("refuses the plan %j", (plan) => {
    expect(errorOf(replacing("--plan", plan))).toBe("--plan must be standard, premium or enterprise");
  });

  it.each([
    "2026-11-01",
    "2026-11-01T00:00:00",
    "next month",
    "2026-13-01T00:00:00Z",
    "2026-00-01T00:00:00Z",
    "2026-11-01T00:00:00 JST",
    "2026-02-29T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-04-31T00:00:00+09:00",
    "2026-11-00T00:00:00Z",
    "2026-11-01T24:00:00Z",
    "2026-11-01T23:60:00Z",
    "2026-11-01T23:59:60Z",
    "2026-11-01T00:00:00+24:00",
    "2026-11-01T00:00:00+09:60",
  ])(
    "refuses the start %j, which is not an instant with a time zone",
    (starts) => {
      expect(errorOf(replacing("--starts", starts))).toContain("--starts must be an ISO 8601 instant with a time zone");
    },
  );

  it.each([
    ["2026-11-01T00:00Z", "2026-11-01T00:00:00.000Z"],
    ["2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"],
    ["2026-11-01T09:00:00+09:00", "2026-11-01T00:00:00.000Z"],
    ["2028-02-29T23:59:59-05:30", "2028-03-01T05:29:59.000Z"],
    ["2026-12-31T23:59:59.999Z", "2026-12-31T23:59:59.999Z"],
  ])("accepts the start %j as %s", (starts, instant) => {
    const parsed = parseProvisionArguments(replacing("--starts", starts));
    expect(parsed.ok && parsed.value.startsAt.toISOString()).toBe(instant);
  });

  it("refuses an unknown option or a stray argument", () => {
    expect(errorOf([...VALID, "--channel", "SELF_SERVICE"])).toContain("--channel");
    expect(parseProvisionArguments([...VALID, "extra"]).ok).toBe(false);
  });

  it("reports every problem at once", () => {
    const error = errorOf(["--plan", "free"]);
    for (const option of ["--organization", "--contract", "--operator", "--reason", "--plan", "--starts"]) {
      expect(error).toContain(option);
    }
  });
});

/** The refusal, asserted to hold none of `secret`: what is printed may reach a job's log (ADR-0205). */
function refusalWithout(argv: readonly string[], secret: string): string {
  const error = errorOf(argv);
  expect(`${error}\n${USAGE}`).not.toContain(secret);
  return error;
}

describe("refusing input without showing it (ADR-0205 Decision 1)", () => {
  it.each([
    ["a stray argument", [...VALID, "postgresql://u:s3cr3t@db.internal/d"]],
    ["an unquoted reason", [...replacing("--reason", "Order"), "postgresql://u:s3cr3t@db.internal/d"]],
    ["an option made of it", [...VALID, "--postgresql://u:s3cr3t@db.internal/d"]],
    ["an upper-case scheme", replacing("--reason", "POSTGRESQL://U:S3CR3T@DB.INTERNAL/D")],
    ["a user alone", replacing("--contract", "https://s3cr3t@db.internal")],
    ["an inline value", [...without("--reason"), "--reason=x://u:s3cr3t@db.internal"]],
    ["a password key", replacing("--reason", "db.internal/d?sslmode=require&password=s3cr3t")],
    ["a pwd key", replacing("--operator", "host=db.internal;PWD=s3cr3t")],
    ["a passwd key", replacing("--organization", "x?passwd=s3cr3t")],
    ["an sslpassword key", replacing("--reason", "x&sslpassword=s3cr3t")],
    ["a password key at the start", replacing("--contract", "password=s3cr3t")],
    ["a keyword/value string", replacing("--reason", "host=db.internal password=s3cr3t")],
    ["an inline contract", [...without("--contract"), "--contract=password=s3cr3t"]],
    ["an inline operator", [...without("--operator"), "--operator=pwd=s3cr3t"]],
    ["a comma-joined key", replacing("--reason", "host=db.internal,password=s3cr3t")],
  ])("refuses an address with a user or password in %s, before reading anything", (_, argv) => {
    expect(refusalWithout(argv, "s3cr3t")).toBe(CREDENTIAL_REFUSAL);
    expect(errorOf(argv).toLowerCase()).not.toContain("db.internal");
  });

  it("accepts a password key's name inside a longer word", () => {
    expect(parseProvisionArguments(replacing("--reason", "Reset newpassword=pending")).ok).toBe(true);
  });

  it("accepts an address with no user or password, as a reason may cite an order", () => {
    expect(parseProvisionArguments(replacing("--reason", "Order https://example.com/orders/12")).ok).toBe(true);
  });

  it("says a stray argument is not accepted, without quoting it", () => {
    expect(refusalWithout([...VALID, "stray-s3cr3t-value"], "s3cr3t")).toBe("Positional arguments are not accepted.");
    expect(refusalWithout([...VALID, "--", "s3cr3t"], "s3cr3t")).toBe("Positional arguments are not accepted.");
  });

  it("names an unknown option only when it reads as an option name", () => {
    expect(errorOf([...VALID, "--channel", "x"])).toBe("An unknown option was given: --channel.");
    for (const option of ["--S3cr3t", "--s3cr3t=1", "-Q", "--s3cr3t_x", "--x.s3cr3t"]) {
      expect(refusalWithout([...VALID, option], option)).toBe("An unknown option was given.");
    }
  });

  it("names an option given no value, and never the argument that followed it", () => {
    expect(errorOf([...without("--reason"), "--reason"])).toBe("--reason needs a value.");
    expect(refusalWithout([...without("--reason"), "--reason", "-s3cr3t"], "s3cr3t")).toBe("--reason needs a value.");
    // A lone "-" is a value to Node, so the option missing one is the last.
    expect(errorOf(replacing("--contract", "-").slice(0, -1))).toBe("--reason needs a value.");
  });

  it("falls back to fixed text, never Node's message, when no option can be named", () => {
    const failure = (code: string) => Object.assign(new Error("s3cr3t-message"), { code });
    for (const message of [
      parseFailure(failure("ERR_SOMETHING_NEW"), VALID),
      parseFailure(failure("ERR_PARSE_ARGS_INVALID_OPTION_VALUE"), VALID),
      parseFailure("s3cr3t-message", VALID),
    ]) {
      expect(message).toBe("Unreadable arguments.");
    }
  });

  // C0 and C1 controls with DEL between them, the two line separators, then the bidirectional controls.
  it.each([
    ...[0x0a, 0x0d, 0x09, 0x00, 0x1b, 0x7f, 0x85, 0x9b, 0x2028, 0x2029],
    ...[0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069],
  ].map((point) => [point.toString(16).toUpperCase().padStart(4, "0"), String.fromCodePoint(point)]))(
    "refuses U+%s in every free-text option",
    (_, character) => {
      for (const option of ["--organization", "--contract", "--operator", "--reason"]) {
        const value = `org_1${character}Provisioned`;
        expect(refusalWithout(replacing(option, value), value)).toBe(`${option} holds a character that is not allowed`);
        expect(errorOf(replacing(option, value))).not.toContain("Provisioned");
      }
    },
  );

  it("refuses a line break at either end too, which trimming would otherwise drop", () => {
    expect(errorOf(replacing("--reason", "Signed order 12\n"))).toBe("--reason holds a character that is not allowed");
  });

  it.each(["org/1", "../org_1", "org 1", "org.1", "org_1é"])("refuses the organization id %j", (organization) => {
    expect(refusalWithout(replacing("--organization", organization), organization)).toBe(
      '--organization may hold only letters, digits, "_" and "-"',
    );
  });

  it("accepts an organization id of letters, digits, _ and -", () => {
    expect(parseProvisionArguments(replacing("--organization", "  cmA1-b_2  ")).ok).toBe(true);
  });

  it("names the command, not one way of running it", () => {
    expect(USAGE.split("\n")[0]).toBe("Usage: provision-subscription \\");
  });
});

describe("the agreed monthly amount (ADR-0208)", () => {
  const enterprise = (amount: string) => [...replacing("--plan", "enterprise"), "--monthly-amount-yen", amount];

  it("reads whole yen in digits, trimmed, from 1 to the column's limit", () => {
    for (const [given, amount] of [
      ["1", 1],
      [" 298000 ", 298_000],
      ["0298000", 298_000],
      ["2147483647", 2_147_483_647],
    ] as const) {
      const parsed = parseProvisionArguments(enterprise(given));
      expect(parsed.ok && parsed.value.agreedMonthlyAmountYenExTax).toBe(amount);
    }
    const inline = parseProvisionArguments([...replacing("--plan", "enterprise"), "--monthly-amount-yen=5"]);
    expect(inline.ok && inline.value.agreedMonthlyAmountYenExTax).toBe(5);
  });

  // Given inline, so Node reads "-1" as a value; the refusal is one fixed line, so it shows none of them.
  it.each(["0", "000", "2147483648", "99999999999", "-1", "+1", "1.5", "1e6", "298,000", "¥298000", "", "  ", "x"])(
    "refuses %j with a fixed line",
    (amount) => {
      expect(errorOf([...replacing("--plan", "enterprise"), `--monthly-amount-yen=${amount}`])).toBe(
        MONTHLY_AMOUNT_REFUSAL,
      );
    },
  );

  it("refuses a value with anything but digits, never showing it", () => {
    expect(refusalWithout(enterprise("1\ns3cr3t"), "s3cr3t")).toBe(MONTHLY_AMOUNT_REFUSAL);
    expect(refusalWithout(enterprise("s3cr3t"), "s3cr3t")).toBe(MONTHLY_AMOUNT_REFUSAL);
    expect(MONTHLY_AMOUNT_REFUSAL).toBe("--monthly-amount-yen must be whole yen in digits, from 1 to 2147483647");
  });

  // Only spaces are trimmed (ADR-0208 Decision 1), so other whitespace at either end is refused.
  it.each(["1\n", "298000\r\n", "\t298000", "\u3000298000", "\uFEFF1", "1\u2028", "\u00A01"])(
    "refuses %j, whose ends are not spaces",
    (amount) => {
      expect(errorOf(enterprise(amount))).toBe(MONTHLY_AMOUNT_REFUSAL);
    },
  );

  it.each(["standard", "premium"])("is refused for the %s plan, whatever its value", (plan) => {
    for (const amount of ["298000", "s3cr3t"]) {
      expect(refusalWithout([...replacing("--plan", plan), "--monthly-amount-yen", amount], "s3cr3t")).toBe(
        "--monthly-amount-yen is accepted only with --plan enterprise",
      );
    }
  });

  it("is reported with every other problem at once", () => {
    const error = errorOf(["--plan", "enterprise", "--monthly-amount-yen", "0"]);
    expect(error).toContain(MONTHLY_AMOUNT_REFUSAL);
    expect(error).toContain("--organization is required");
  });

  it("needs a value, like every option", () => {
    expect(errorOf([...replacing("--plan", "enterprise"), "--monthly-amount-yen"])).toBe(
      "--monthly-amount-yen needs a value.",
    );
  });

  it("is in the usage, as Enterprise's alone", () => {
    expect(USAGE).toContain("--monthly-amount-yen <agreed monthly amount, whole yen, tax-exclusive; Enterprise only");
  });
});

const INPUT: SalesContractProvisioning = {
  organizationId: "org_1",
  planKey: "premium",
  startsAt: new Date("2026-10-31T15:00:00.000Z"),
  contractReference: "VT-2026-001",
  operator: { name: "Aoi Tanaka", reason: "Signed order 12" },
};

function repository(outcome: ProvisionSubscriptionOutcome, existing: OrganizationSubscription | null = null) {
  const provisioned: ProvisionSubscriptionInput[] = [];
  return {
    provisioned,
    subscriptions: {
      provision: async (input: ProvisionSubscriptionInput) => {
        provisioned.push(input);
        return outcome;
      },
      findByOrganization: async () => existing,
    },
  };
}

const SUBSCRIPTION: OrganizationSubscription = {
  id: "sub_org_1",
  organizationId: "org_1",
  planKey: "premium",
  channel: "SALES_ASSISTED",
  anchorAt: INPUT.startsAt,
  commercialReference: "VT-2026-001",
  createdAt: new Date("2026-10-16T00:00:00.000Z"),
};

describe("running it", () => {
  it("provisions a sales-assisted subscription and says so, naming the operator", async () => {
    const { provisioned, subscriptions } = repository({ kind: "PROVISIONED", subscription: SUBSCRIPTION });
    expect(await runProvisionSubscription(subscriptions, INPUT)).toEqual({
      exitCode: 0,
      message:
        "Provisioned organization org_1: Premium, invoice-paid, from 2026-10-31T15:00:00.000Z, contract VT-2026-001. Audited with operator Aoi Tanaka.",
    });
    expect(provisioned).toEqual([
      {
        id: "sub_org_1",
        organizationId: "org_1",
        planKey: "premium",
        channel: "SALES_ASSISTED",
        anchorAt: INPUT.startsAt,
        commercialReference: "VT-2026-001",
        agreedMonthlyAmountYenExTax: null,
        actorUserId: null,
        operator: { name: "Aoi Tanaka", reason: "Signed order 12" },
      },
    ]);
  });

  it("provisions Enterprise with its agreed monthly amount, and says the amount", async () => {
    const enterprise = { ...INPUT, planKey: "enterprise", agreedMonthlyAmountYenExTax: 1_298_000 } as const;
    const { provisioned, subscriptions } = repository({ kind: "PROVISIONED", subscription: SUBSCRIPTION });
    expect((await runProvisionSubscription(subscriptions, enterprise)).message).toBe(
      "Provisioned organization org_1: Enterprise, invoice-paid, ¥1,298,000 a month tax-exclusive, " +
        "from 2026-10-31T15:00:00.000Z, contract VT-2026-001. Audited with operator Aoi Tanaka.",
    );
    expect(provisioned[0]).toMatchObject({ planKey: "enterprise", agreedMonthlyAmountYenExTax: 1_298_000 });
  });

  it("says whether an Enterprise plan has an amount when refusing, never the stored figure", async () => {
    const enterprise = { ...INPUT, planKey: "enterprise", agreedMonthlyAmountYenExTax: 1 } as const;
    for (const [stored, said] of [
      [298_000, "Enterprise, invoice-paid, an agreed monthly amount, from"],
      [null, "Enterprise, invoice-paid, no agreed monthly amount, from"],
    ] as const) {
      const existing = { ...SUBSCRIPTION, planKey: "enterprise", agreedMonthlyAmountYenExTax: stored } as const;
      const { subscriptions } = repository({ kind: "CONFLICT" }, existing);
      const { message } = await runProvisionSubscription(subscriptions, enterprise);
      expect(message).toContain(`already has ${said}`);
      expect(message).not.toMatch(/298|¥/);
    }
  });

  it("treats running it again with the same contract as done, writing nothing", async () => {
    const { subscriptions } = repository({ kind: "ALREADY_PROVISIONED", subscription: SUBSCRIPTION });
    expect(await runProvisionSubscription(subscriptions, INPUT)).toEqual({
      exitCode: 0,
      message:
        "Organization org_1 already has exactly this plan (Premium, invoice-paid, from 2026-10-31T15:00:00.000Z, contract VT-2026-001). Nothing was written.",
    });
  });

  it("refuses an organization that already has a different plan, and shows it", async () => {
    const { subscriptions } = repository(
      { kind: "CONFLICT" },
      { ...SUBSCRIPTION, planKey: "standard", commercialReference: "VT-2025-009" },
    );
    expect(await runProvisionSubscription(subscriptions, INPUT)).toEqual({
      exitCode: 1,
      message:
        "Refused: organization org_1 already has Standard, invoice-paid, from 2026-10-31T15:00:00.000Z, reference VT-2025-009. This command does not change a plan. Nothing was written.",
    });
  });

  it("names a card-paid plan as such when refusing", async () => {
    const { subscriptions } = repository(
      { kind: "CONFLICT" },
      { ...SUBSCRIPTION, channel: "SELF_SERVICE", commercialReference: "stripe-sub-1" },
    );
    expect((await runProvisionSubscription(subscriptions, INPUT)).message).toContain(
      "already has Premium, card-paid, from 2026-10-31T15:00:00.000Z, reference stripe-sub-1.",
    );
  });

  it("refuses a conflict it cannot describe without guessing", async () => {
    const { subscriptions } = repository({ kind: "CONFLICT" }, null);
    const result = await runProvisionSubscription(subscriptions, INPUT);
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain("already has a different subscription");
  });

  it("refuses an organization that does not exist", async () => {
    const { subscriptions } = repository({ kind: "ORGANIZATION_NOT_FOUND" });
    expect(await runProvisionSubscription(subscriptions, INPUT)).toEqual({
      exitCode: 1,
      message: "Refused: there is no organization org_1. Nothing was written.",
    });
  });

  it.each(["INVALID_SUBSCRIPTION", "CHANNEL_NOT_OFFERED"] as const)("refuses %s", async (kind) => {
    const { subscriptions } = repository({ kind });
    expect(await runProvisionSubscription(subscriptions, INPUT)).toEqual({
      exitCode: 1,
      message: `Refused as invalid (${kind}). Nothing was written.`,
    });
  });
});

/** A host and a password a real error's message can carry; no printed line may hold either. */
const HOST = "db-7.internal.example:5432";
const PASSWORD = "Hunter2-pass";
const LEAKY = `Can't reach database server at ${HOST} (postgresql://ops:${PASSWORD}@${HOST}/vt)`;

function holdsNothingOf(lines: readonly string[]): void {
  for (const line of lines) {
    expect(line).not.toContain("db-7");
    expect(line).not.toContain(PASSWORD);
  }
}

class PrismaClientInitializationError extends Error {
  readonly errorCode = "P1001";
}

class PrismaClientKnownRequestError extends Error {
  readonly code = "P2024";
}

const RETRY =
  "whether anything was written is not known. Run it again with the same arguments: a replay writes nothing.";

describe("saying a run did not complete, by a code alone (ADR-0205 Decisions 2 and 3)", () => {
  it("names an initialization error by its errorCode", () => {
    const line = notCompleted(new PrismaClientInitializationError(LEAKY));
    expect(line).toBe(`Not completed (P1001): ${RETRY}`);
    holdsNothingOf([line]);
  });

  it("names a known request error by its .code", () => {
    const line = notCompleted(new PrismaClientKnownRequestError(LEAKY));
    expect(line).toBe(`Not completed (P2024): ${RETRY}`);
    holdsNothingOf([line]);
  });

  it("takes errorCode before .code, and passes over one that is not code-shaped", () => {
    expect(notCompleted(Object.assign(new Error(LEAKY), { errorCode: "P1001", code: "P2024" }))).toContain("(P1001)");
    const shaped = Object.assign(new TypeError(LEAKY), { errorCode: LEAKY, code: `postgresql://u:${PASSWORD}@h` });
    expect(notCompleted(shaped)).toBe(`Not completed (TypeError): ${RETRY}`);
    holdsNothingOf([notCompleted(shaped)]);
  });

  it("names any other error by its class, if that is letters only", () => {
    expect(notCompleted(new RangeError(LEAKY))).toBe(`Not completed (RangeError): ${RETRY}`);
    class Http2Failure extends Error {}
    expect(notCompleted(new Http2Failure(LEAKY))).toBe(`Not completed (UNKNOWN): ${RETRY}`);
  });

  it("names a thrown object that is not an Error by its class too, as the ADR says", () => {
    expect(notCompleted({ message: LEAKY })).toBe(`Not completed (Object): ${RETRY}`);
    class Rejection {
      constructor(readonly message: string) {}
    }
    expect(notCompleted(new Rejection(LEAKY))).toBe(`Not completed (Rejection): ${RETRY}`);
    holdsNothingOf([notCompleted({ message: LEAKY }), notCompleted(new Rejection(LEAKY))]);
  });

  it("says UNKNOWN for a thrown string or anything else", () => {
    const bare = Object.assign(Object.create(null) as object, { message: LEAKY });
    const lines = [LEAKY, undefined, null, 42, bare].map(notCompleted);
    expect(lines).toEqual(Array(5).fill(`Not completed (UNKNOWN): ${RETRY}`));
    const hostile = Object.defineProperty(new Error(LEAKY), "errorCode", {
      get: () => {
        throw new Error(LEAKY);
      },
    });
    expect(notCompleted(hostile)).toBe(`Not completed (UNKNOWN): ${RETRY}`);
  });

  it("says a failure to disconnect by its code alone", () => {
    const line = disconnectFailed(new PrismaClientKnownRequestError(LEAKY));
    expect(line).toBe("Disconnect failed (P2024); the result above stands.");
    holdsNothingOf([line]);
  });
});

describe("how a run ends (ADR-0205 Decisions 2 and 3)", () => {
  async function ended(run: () => Promise<ProvisionResult>, disconnect: () => Promise<void> = async () => {}) {
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await provisionAndReport(run, disconnect, {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    holdsNothingOf([...out, ...err]);
    return { exitCode, out, err };
  }
  const refused: ProvisionResult = { exitCode: 1, message: "Refused: there is no organization org_1." };

  it("prints the result, then lets the client go", async () => {
    const calls: string[] = [];
    const end = await ended(
      async () => {
        calls.push("run");
        return { exitCode: 0, message: "Provisioned." };
      },
      async () => {
        calls.push("disconnect");
      },
    );
    expect(end).toEqual({ exitCode: 0, out: ["Provisioned."], err: [] });
    expect(calls).toEqual(["run", "disconnect"]);
    expect(await ended(async () => refused)).toEqual({ exitCode: 1, out: [], err: [refused.message] });
  });

  it("exits 3 when the run throws, synchronously too, and still lets the client go", async () => {
    let disconnected = 0;
    const end = await ended(
      () => Promise.reject(new PrismaClientInitializationError(LEAKY)),
      async () => {
        disconnected += 1;
      },
    );
    expect(end).toEqual({ exitCode: 3, out: [], err: [`Not completed (P1001): ${RETRY}`] });
    expect(disconnected).toBe(1);
    const thrown = await ended(() => {
      throw new TypeError(LEAKY);
    });
    expect(thrown).toEqual({ exitCode: 3, out: [], err: [`Not completed (TypeError): ${RETRY}`] });
  });

  it("keeps a printed result's exit code when the disconnect fails, adding one line", async () => {
    const failing = () => Promise.reject(new PrismaClientKnownRequestError(LEAKY));
    expect(await ended(async () => refused, failing)).toEqual({
      exitCode: 1,
      out: [],
      err: [refused.message, "Disconnect failed (P2024); the result above stands."],
    });
    expect(await ended(async () => ({ exitCode: 0, message: "Provisioned." }), failing)).toEqual({
      exitCode: 0,
      out: ["Provisioned."],
      err: ["Disconnect failed (P2024); the result above stands."],
    });
  });

  it("exits 3 when the disconnect fails with no result, the run having thrown", async () => {
    const end = await ended(
      () => Promise.reject(LEAKY),
      () => Promise.reject(new PrismaClientKnownRequestError(LEAKY)),
    );
    expect(end).toEqual({
      exitCode: 3,
      out: [],
      err: [`Not completed (UNKNOWN): ${RETRY}`, "Disconnect failed (P2024); the result above stands."],
    });
  });
});

describe("refusing to start in a misconfigured job (ADR-0205 Decisions 2 and 4)", () => {
  const ADDRESS = `postgresql://ops:${PASSWORD}@${HOST}/vt?sslmode=require&sslaccept=strict&sslcert=/run/ca.pem`;
  const END = "Nothing was written; the job's configuration must change before it is run again.";
  const REASONS = {
    NODE_DEBUG: "Node.js would write requests, their tokens included, to the error output",
    NODE_TLS_REJECT_UNAUTHORIZED: "Node.js would let a connection skip checking the server's certificate",
    NODE_OPTIONS: "Node.js would take command-line options from it, some of which widen what it trusts",
    NODE_USE_SYSTEM_CA: "Node.js would trust the system's certificate store as well as its own",
    OPENSSL_CONF: "Node.js would load an OpenSSL configuration file at start",
  };

  it("starts with a database address and none of the five settings", () => {
    expect(startProblems({ NODE_ENV: "production", DATABASE_URL: ADDRESS })).toEqual([]);
    expect(startProblems({ DATABASE_URL: ADDRESS })).toEqual([]);
  });

  it("refuses each of the five in production, naming it and ADR-0184's reason, never its value", () => {
    for (const [name, reason] of Object.entries(REASONS)) {
      const lines = startProblems({ NODE_ENV: "production", DATABASE_URL: ADDRESS, [name]: ADDRESS });
      expect(lines).toEqual([`Not started: ${name} must not be set in production: ${reason}. ${END}`]);
      holdsNothingOf(lines);
      for (const NODE_ENV of ["development", "test", undefined]) {
        expect(startProblems({ NODE_ENV, DATABASE_URL: ADDRESS, [name]: "x" })).toEqual([]);
      }
      expect(startProblems({ NODE_ENV: "production", DATABASE_URL: ADDRESS, [name]: "" })).toEqual([]);
    }
  });

  it("refuses in production an address that does not verify the server, naming the condition alone (C-10)", () => {
    const plain = `postgresql://ops:${PASSWORD}@${HOST}/vt?sslmode=require&sslaccept=strict&sslcert=ca.pem`;
    const lines = startProblems({ NODE_ENV: "production", DATABASE_URL: plain });
    expect(lines).toEqual([
      "Not started: DATABASE_URL must hold sslcert naming an absolute path in production: the authority " +
        `the server's certificate is checked against. ${END}`,
    ]);
    holdsNothingOf(lines);
    expect(lines.join("\n")).not.toContain("ca.pem");
    expect(startProblems({ NODE_ENV: "production", DATABASE_URL: `${ADDRESS}&sslmode=disable` })).toEqual([
      `Not started: DATABASE_URL must hold sslmode once: a repeated key may not be read as this rule reads it. ${END}`,
    ]);
    for (const NODE_ENV of ["development", "test", undefined]) {
      expect(startProblems({ NODE_ENV, DATABASE_URL: plain })).toEqual([]);
    }
  });

  it("refuses a missing or empty DATABASE_URL whatever NODE_ENV is, and lists every problem", () => {
    const missing = `Not started: DATABASE_URL is not set. ${END}`;
    for (const DATABASE_URL of [undefined, "", "  "]) {
      expect(startProblems({ DATABASE_URL })).toEqual([missing]);
      expect(startProblems({ NODE_ENV: "production", DATABASE_URL })).toEqual([missing]);
    }
    const lines = startProblems({ NODE_ENV: "production", NODE_OPTIONS: ADDRESS, OPENSSL_CONF: ADDRESS });
    expect(lines).toEqual([
      `Not started: NODE_OPTIONS must not be set in production: ${REASONS.NODE_OPTIONS}. ${END}`,
      `Not started: OPENSSL_CONF must not be set in production: ${REASONS.OPENSSL_CONF}. ${END}`,
      missing,
    ]);
    holdsNothingOf(lines);
  });
});

describe("the command itself (ADR-0205 Decisions 2 and 4)", () => {
  const OPS = join(__dirname, "..");
  const BIN = join(OPS, "src", "bin", "provision-subscription.ts");
  const END = "Nothing was written; the job's configuration must change before it is run again.";

  function command(env: Record<string, string>) {
    const run = spawnSync(join(OPS, "node_modules", ".bin", "tsx"), [BIN, ...VALID], {
      cwd: OPS,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    holdsNothingOf([run.stdout, run.stderr]);
    return { status: run.status, out: run.stdout, err: run.stderr };
  }

  it("checks the job's settings before it makes a database client", () => {
    const source = readFileSync(BIN, "utf8").replace(/\/\/[^\n]*/g, " ");
    const check = source.indexOf("startProblems(process.env)");
    expect(check).toBeGreaterThan(0);
    expect(source.indexOf("process.exit(4)")).toBeGreaterThan(check);
    expect(source.indexOf("getPrismaClient()")).toBeGreaterThan(source.indexOf("process.exit(4)"));
  });

  it("exits 4 with no database address, and with a setting that widens trust in production", () => {
    expect(command({ NODE_ENV: "production" })).toEqual({
      status: 4,
      out: "",
      err: `Not started: DATABASE_URL is not set. ${END}\n`,
    });
    const widened = command({
      NODE_ENV: "production",
      NODE_OPTIONS: "--no-warnings",
      DATABASE_URL: `postgresql://ops:${PASSWORD}@${HOST}/vt?sslmode=require&sslaccept=strict&sslcert=/run/ca.pem`,
    });
    expect(widened.status).toBe(4);
    expect(widened.out).toBe("");
    expect(widened.err).toMatch(/^Not started: NODE_OPTIONS must not be set in production: [^\n]+\n$/);
    expect(widened.err.endsWith(` ${END}\n`)).toBe(true);
  });

  it("exits 4 in production with an address that does not verify the server, naming each condition (C-10)", () => {
    const plain = command({ NODE_ENV: "production", DATABASE_URL: `postgresql://ops:${PASSWORD}@${HOST}/vt` });
    expect(plain.status).toBe(4);
    expect(plain.out).toBe("");
    const lines = plain.err.split("\n").filter((line) => line !== "");
    expect(lines.map((line) => line.split(" in production:")[0])).toEqual([
      "Not started: DATABASE_URL must hold sslmode=require",
      "Not started: DATABASE_URL must hold sslaccept=strict",
      "Not started: DATABASE_URL must hold sslcert naming an absolute path",
    ]);
  });
});
