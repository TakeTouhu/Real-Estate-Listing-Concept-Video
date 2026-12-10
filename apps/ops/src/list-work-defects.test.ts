import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ListedWorkDefect, WorkDefectListing, WorkDefectListingRequest } from "@app/domain";
import {
  USAGE,
  defectLine,
  listAndReport,
  listStartProblems,
  parseListArguments,
  runListWorkDefects,
} from "./list-work-defects";
import { CREDENTIAL_REFUSAL } from "./provision-subscription";

/**
 * The operator's listing of work defects (PT-16c, ADR-0248): its arguments refused without being shown, its start
 * check, its lines, and nothing printed but a code when the read or its audit fails.
 */

const SECRET = "s3cr3t";
const VALID = ["--since", "2026-12-01T00:00:00+09:00", "--operator", "Aoi Tanaka", "--reason", "Held deliverables"];
const REQUEST: WorkDefectListingRequest = {
  since: new Date("2026-11-30T15:00:00.000Z"),
  organizationId: null,
  operator: { name: "Aoi Tanaka", reason: "Held deliverables" },
};

function without(option: string): string[] {
  const index = VALID.indexOf(option);
  return [...VALID.slice(0, index), ...VALID.slice(index + 2)];
}

function replacing(option: string, value: string): string[] {
  const args = [...VALID];
  args[args.indexOf(option) + 1] = value;
  return args;
}

/** `argv` with `option`'s value replaced, every option given, `--organization` among them. */
function everyWith(option: string, value: string): string[] {
  const args = [...VALID, "--organization", "org_1"];
  args[args.indexOf(option) + 1] = value;
  return args;
}

function errorOf(argv: readonly string[]): string {
  const parsed = parseListArguments(argv);
  if (parsed.ok) throw new Error("expected a refusal");
  expect(parsed.error).not.toContain(SECRET);
  return parsed.error;
}

describe("reading the command line", () => {
  it("reads every option, trimmed, the instant as it names it, and every organization by default", () => {
    expect(parseListArguments(replacing("--operator", "  Aoi Tanaka  "))).toEqual({ ok: true, value: REQUEST });
    expect(parseListArguments([...VALID, "--organization", " org_A-1 "])).toEqual({
      ok: true,
      value: { ...REQUEST, organizationId: "org_A-1" },
    });
  });

  it.each(["--since", "--operator", "--reason"])("requires %s", (option) => {
    expect(errorOf(without(option))).toContain(option);
  });

  it.each(["--operator", "--reason"])("says %s is required when it is not given", (option) => {
    expect(errorOf(without(option))).toBe(`${option} is required`);
  });

  it.each(["--operator", "--reason", "--organization"])("refuses a blank %s", (option) => {
    expect(errorOf(everyWith(option, " "))).toBe(`${option} needs a value that is not blank`);
  });

  it.each([
    ["--organization", 100],
    ["--operator", 200],
    ["--reason", 500],
  ] as const)("refuses %s longer than %i characters, and accepts exactly that many", (option, limit) => {
    expect(errorOf(everyWith(option, "x".repeat(limit + 1)))).toBe(`${option} is longer than ${limit} characters`);
    expect(parseListArguments(everyWith(option, "x".repeat(limit))).ok).toBe(true);
  });

  it("refuses --since without a time zone or off the calendar, repeating neither", () => {
    for (const since of ["2026-12-01T00:00:00", "2026-02-30T00:00:00Z", `${SECRET}`]) {
      expect(errorOf(replacing("--since", since))).toBe(
        "--since must be an ISO 8601 instant with a time zone, e.g. 2026-12-01T00:00:00+09:00",
      );
    }
  });

  it("refuses an organization id outside letters, digits, _ and -, without showing it", () => {
    expect(errorOf([...VALID, "--organization", `org ${SECRET}`])).toBe(
      '--organization may hold only letters, digits, "_" and "-"',
    );
  });

  it("refuses a line break or a bidirectional control in a free-text option, without showing it", () => {
    for (const character of ["\n", "\r", "\u2028", "\u202e"]) {
      for (const option of ["--operator", "--reason"]) {
        expect(errorOf(replacing(option, `${SECRET}${character}`))).toBe(
          `${option} holds a character that is not allowed`,
        );
      }
    }
  });

  it("refuses an address with a user or password in any argument, before reading the options", () => {
    for (const argv of [
      replacing("--reason", `see postgresql://ops:${SECRET}@db/vt`),
      [...VALID, `--x=password=${SECRET}`],
      [`postgresql://ops:${SECRET}@db/vt`],
    ]) {
      expect(errorOf(argv)).toBe(CREDENTIAL_REFUSAL);
    }
  });

  it("names an unknown option only when it reads as an option name, and never a value", () => {
    expect(errorOf([...VALID, "--from", SECRET])).toBe("An unknown option was given: --from.");
    expect(errorOf([...VALID, `--from=${SECRET}`])).toBe("An unknown option was given: --from.");
    for (const option of [`--${SECRET}`, "-Q", "--S3CR3T", "--x_y"]) {
      expect(errorOf([...VALID, option])).toBe("An unknown option was given.");
    }
    expect(errorOf([...VALID, SECRET])).toBe("Positional arguments are not accepted.");
    expect(errorOf([...without("--reason"), "--reason"])).toBe("--reason needs a value.");
  });

  it("reports every problem at once", () => {
    const error = errorOf(["--organization", "a b"]);
    for (const option of ["--since", "--organization", "--operator", "--reason"]) expect(error).toContain(option);
  });

  it("shows a usage that names every option", () => {
    for (const option of ["--since", "--organization", "--operator", "--reason"]) expect(USAGE).toContain(option);
  });
});

const ADDRESS = `postgresql://ops:${SECRET}@db.internal.example:5432/vt`;
const END = "Nothing was listed or audited; the environment must change first.";

describe("refusing to start in a misconfigured environment (ADR-0205 Decision 4)", () => {
  it("starts with a database address, and verifies it in production", () => {
    expect(listStartProblems({ DATABASE_URL: ADDRESS })).toEqual([]);
    const verified = `${ADDRESS}?sslmode=require&sslaccept=strict&sslcert=/run/ca.pem`;
    expect(listStartProblems({ NODE_ENV: "production", DATABASE_URL: verified })).toEqual([]);
  });

  it("refuses no address, an unverified one in production and a setting widening trust, naming no value", () => {
    expect(listStartProblems({})).toEqual([`Not started: DATABASE_URL is not set. ${END}`]);
    const lines = listStartProblems({ NODE_ENV: "production", DATABASE_URL: ADDRESS, NODE_OPTIONS: ADDRESS });
    expect(lines[0]).toMatch(/^Not started: NODE_OPTIONS must not be set in production: /);
    expect(lines.slice(1).map((line) => line.split(" in production:")[0])).toEqual([
      "Not started: DATABASE_URL must hold sslmode=require",
      "Not started: DATABASE_URL must hold sslaccept=strict",
      "Not started: DATABASE_URL must hold sslcert naming an absolute path",
    ]);
    for (const line of lines) {
      expect(line.endsWith(` ${END}`)).toBe(true);
      expect(line).not.toContain(SECRET);
      expect(line).not.toContain("db.internal");
    }
  });
});

const defect = (createdAt: string, organizationId: string, code = "CLEAN_MASTER_MISSING"): ListedWorkDefect =>
  ({
    createdAt: new Date(createdAt),
    organizationId,
    step: "COMPOSITION",
    subjectId: `ver_${organizationId}`,
    family: "COMPOSITION_EXECUTION",
    code,
  }) as ListedWorkDefect;

function listing(defects: readonly ListedWorkDefect[]) {
  const requests: WorkDefectListingRequest[] = [];
  const port: WorkDefectListing = {
    listForOperator: (request) => {
      requests.push(request);
      return Promise.resolve(defects);
    },
  };
  return { port, requests };
}

describe("the lines", () => {
  it("prints one line per record, as returned, then the count, and passes the request on unchanged", async () => {
    const { port, requests } = listing([
      defect("2026-12-01T00:00:00.000Z", "org_a"),
      defect("2026-12-02T03:04:05.006Z", "org_b", "COMPOSITION_BLOCK_CONFLICT"),
      defect("2026-12-03T00:00:00.000Z", "org_a"),
    ]);
    expect(await runListWorkDefects(port, REQUEST)).toEqual([
      "2026-12-01T00:00:00.000Z org_a COMPOSITION ver_org_a COMPOSITION_EXECUTION CLEAN_MASTER_MISSING",
      "2026-12-02T03:04:05.006Z org_b COMPOSITION ver_org_b COMPOSITION_EXECUTION COMPOSITION_BLOCK_CONFLICT",
      "2026-12-03T00:00:00.000Z org_a COMPOSITION ver_org_a COMPOSITION_EXECUTION CLEAN_MASTER_MISSING",
      "3 work defects of 2 organizations listed; each organization listed was audited.",
    ]);
    expect(requests).toEqual([REQUEST]);
  });

  it("prints neither the operator nor the reason, and counts one in the singular", async () => {
    const lines = await runListWorkDefects(listing([defect("2026-12-01T00:00:00.000Z", "org_a")]).port, REQUEST);
    expect(lines.at(-1)).toBe("1 work defect of 1 organization listed; each organization listed was audited.");
    for (const line of lines) {
      expect(line).not.toContain("Aoi");
      expect(line).not.toContain("Held");
    }
  });

  it("says plainly that nothing was listed or audited when there is nothing", async () => {
    expect(await runListWorkDefects(listing([]).port, REQUEST)).toEqual([
      "No work defect was recorded at or after --since. Nothing was listed or audited.",
    ]);
  });

  it("says the empty result is --organization's alone when one was named, naming no value", async () => {
    expect(await runListWorkDefects(listing([]).port, { ...REQUEST, organizationId: "org_a" })).toEqual([
      "No work defect of --organization was recorded at or after --since. Nothing was listed or audited.",
    ]);
  });

  it("writes each field in its order", () => {
    expect(defectLine(defect("2026-12-01T00:00:00.000Z", "org_a")).split(" ")).toHaveLength(6);
  });
});

describe("how a run ends (ADR-0205 Decisions 2 and 3)", () => {
  const LEAKY = Object.assign(new Error(`insert failed at ${ADDRESS}`), { code: "P2003" });

  async function ended(run: () => Promise<readonly string[]>, disconnect: () => Promise<void>) {
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await listAndReport(run, disconnect, { out: (l) => out.push(l), err: (l) => err.push(l) });
    for (const line of [...out, ...err]) expect(line).not.toContain(SECRET);
    return { exitCode, out, err };
  }

  it("prints the lines, then lets the client go, and exits 0", async () => {
    const order: string[] = [];
    const exitCode = await listAndReport(
      () => Promise.resolve(["a", "b"]),
      () => {
        order.push("disconnect");
        return Promise.resolve();
      },
      { out: (line) => order.push(line), err: (line) => order.push(`err ${line}`) },
    );
    expect({ exitCode, order }).toEqual({ exitCode: 0, order: ["a", "b", "disconnect"] });
  });

  it("prints nothing of the listing and a code alone when the read or its audit throws, and exits 3", async () => {
    expect(await ended(() => Promise.reject(LEAKY), () => Promise.resolve())).toEqual({
      exitCode: 3,
      out: [],
      err: ["Not completed (P2003): nothing was listed, and whether its audit entries were written is not known."],
    });
  });

  it("adds a line when the client cannot be let go, keeping the exit code", async () => {
    const failing = () => Promise.reject(LEAKY);
    expect(await ended(() => Promise.resolve(["a"]), failing)).toEqual({
      exitCode: 0,
      out: ["a"],
      err: ["Disconnect failed (P2003); the result above stands."],
    });
    expect((await ended(failing, failing)).exitCode).toBe(3);
  });
});

describe("the command itself", () => {
  const OPS = join(__dirname, "..");
  const BIN = join(OPS, "src", "bin", "list-work-defects.ts");

  function command(argv: readonly string[], env: Record<string, string>) {
    const run = spawnSync(join(OPS, "node_modules", ".bin", "tsx"), [BIN, ...argv], {
      cwd: OPS,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    expect(`${run.stdout}${run.stderr}`).not.toContain(SECRET);
    return { status: run.status, out: run.stdout, err: run.stderr };
  }

  it("checks the environment after the arguments and before it makes a database client", () => {
    const source = readFileSync(BIN, "utf8").replace(/\/\/[^\n]*/g, " ");
    const parse = source.indexOf("parseListArguments(process.argv.slice(2))");
    const check = source.indexOf("listStartProblems(process.env)");
    expect(parse).toBeGreaterThan(0);
    expect(source.indexOf("process.exit(2)")).toBeGreaterThan(parse);
    expect(check).toBeGreaterThan(source.indexOf("process.exit(2)"));
    expect(source.indexOf("process.exit(4)")).toBeGreaterThan(check);
    expect(source.indexOf("getPrismaClient()")).toBeGreaterThan(source.indexOf("process.exit(4)"));
  });

  it("exits 2 on an unusable argument and 4 with no database address, printing nothing to standard output", () => {
    expect(command([...VALID, "--to", SECRET], { DATABASE_URL: ADDRESS })).toEqual({
      status: 2,
      out: "",
      err: `An unknown option was given: --to.\n${USAGE}\n`,
    });
    expect(command(VALID, { NODE_ENV: "production" })).toEqual({
      status: 4,
      out: "",
      err: `Not started: DATABASE_URL is not set. ${END}\n`,
    });
  });
});
