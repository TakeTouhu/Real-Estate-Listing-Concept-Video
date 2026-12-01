import { describe, expect, it } from "vitest";
import type {
  OrganizationSubscription,
  ProvisionSubscriptionInput,
  ProvisionSubscriptionOutcome,
  SalesContractProvisioning,
} from "@app/domain";
import {
  CREDENTIAL_REFUSAL,
  USAGE,
  parseFailure,
  parseProvisionArguments,
  runProvisionSubscription,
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
        operator: { name: "Aoi Tanaka", reason: "Signed order 12" },
      },
    });
  });

  it.each(["standard", "premium", "enterprise"])("accepts the %s plan", (plan) => {
    const parsed = parseProvisionArguments(replacing("--plan", plan));
    expect(parsed.ok && parsed.value.planKey).toBe(plan);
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
        actorUserId: null,
        operator: { name: "Aoi Tanaka", reason: "Signed order 12" },
      },
    ]);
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
