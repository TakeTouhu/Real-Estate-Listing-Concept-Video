import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRUST_WIDENING_SETTINGS } from "@app/shared";

const TLS = "?sslmode=require&sslaccept=strict&sslcert=/etc/ssl/ca.pem";
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: `postgresql://worker@db.internal:5432/never-shown${TLS}`,
  GOOGLE_CLOUD_STORAGE_BUCKET: "vtavision-objects",
  // The pass's settings and the lease and retry settings, as fixtures: no value here is the owner's (ADR-0241,
  // ADR-0242).
  RECONCILIATION_WINDOW_MS: "3600000",
  STALE_SUBMITTING_AFTER_MS: "900000",
  WORKER_PASS_ITEMS: "3",
  MEDIA_VALIDATION_LEASE_MS: "600000",
  MEDIA_VALIDATION_RETRY_DELAY_MS: "60000",
  COMPOSITION_LEASE_MS: "3600000",
  COMPOSITION_RETRY_DELAY_MS: "120000",
  DELIVERABLE_VALIDATION_LEASE_MS: "1200000",
  DELIVERABLE_VALIDATION_RETRY_DELAY_MS: "180000",
};

let lines: string[] = [];
let argv: string[] = [];
let exitCode: typeof process.exitCode;

/** Runs `main.ts` once, as `node main.ts ...words` would, and gives back the lines it wrote and its exit code. */
async function run(...words: string[]): Promise<{ lines: string[]; exitCode: typeof process.exitCode }> {
  process.argv = [argv[0] ?? "node", "main.ts", ...words];
  process.exitCode = undefined;
  vi.resetModules();
  await import("./main");
  return { lines, exitCode: process.exitCode };
}

/** A complete production environment, with nothing else of the test process's own that the schema reads. */
function stubProduction(): void {
  for (const name of [...TRUST_WIDENING_SETTINGS, "GOOGLE_CLOUD_STORAGE_ENDPOINT", "LOG_LEVEL"]) {
    vi.stubEnv(name, undefined);
  }
  for (const [name, value] of Object.entries(PRODUCTION)) vi.stubEnv(name, value);
}

beforeEach(() => {
  lines = [];
  argv = process.argv;
  exitCode = process.exitCode;
  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit was called");
  });
});

afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.doUnmock("./production/start-check");
  vi.doUnmock("@app/storage/disclosure-check");
});

describe("the worker's start file", () => {
  it("refuses a bare run with one constant line and exit code 2, and checks nothing", async () => {
    stubProduction();
    const result = await run();
    expect(result.exitCode).toBe(2);
    expect(result.lines).toHaveLength(1);
    const line = JSON.parse(result.lines[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(line)).toEqual(["severity", "time", "message"]);
    expect([line.severity, line.message]).toEqual(["ERROR", "worker arguments refused"]);
  });

  it.each([["start"], ["dev"], ["--help"], ["pass", "--once"], ["pass", "pass"], ["PASS"], ["never-shown"]])(
    "refuses %j the same way, echoing none of it",
    async (...words: string[]) => {
      const result = await run(...words);
      expect(result.exitCode).toBe(2);
      expect(result.lines).toHaveLength(1);
      expect(JSON.parse(result.lines[0] ?? "{}")).toMatchObject({ message: "worker arguments refused" });
      for (const word of words) expect(result.lines[0]).not.toContain(word);
    },
  );

  it("runs the start check on `pass`, which refuses a complete production start with exit code 4", async () => {
    stubProduction();
    // The images are judged absent here, whatever this machine holds at /app/assets/disclosure, and main.ts must ask
    // for that default directory, since it cannot name another.
    const reviewed = vi.fn<(directory: string) => Promise<boolean>>(() => Promise.resolve(false));
    vi.doMock("@app/storage/disclosure-check", () => ({ disclosureLayersAreReviewed: reviewed }));
    const result = await run("pass");
    expect(reviewed.mock.calls).toEqual([["/app/assets/disclosure"]]);
    expect(result.exitCode).toBe(4);
    expect(result.lines).toHaveLength(1);
    const line = JSON.parse(result.lines[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(line)).toEqual(["severity", "time", "message", "problems", "variables"]);
    expect([line.message, line.problems, line.variables]).toEqual([
      "worker start refused",
      ["NO_PRODUCTION_ROUTE", "DISCLOSURE_ASSETS_INVALID"],
      [],
    ]);
    expect(result.lines[0]).not.toMatch(/never-shown|db\.internal|vtavision-objects|sslmode/);
  });

  it("refuses a start outside production, naming no value", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("LOG_LEVEL", "never-shown");
    const result = await run("pass");
    expect(result.exitCode).toBe(4);
    expect(result.lines).toHaveLength(1);
    const line = JSON.parse(result.lines[0] ?? "{}") as { problems: string[]; variables: string[] };
    expect(line.problems.slice(0, 2)).toEqual(["NOT_PRODUCTION", "ENVIRONMENT_INVALID"]);
    expect(line.variables).toContain("LOG_LEVEL");
    expect(result.lines[0]).not.toContain("never-shown");
  });

  it("writes a constant line and exit code 4 when the check itself throws, never the error or its stack", async () => {
    vi.doMock("./production/start-check", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./production/start-check")>()),
      checkWorkerStart: () => Promise.reject(new Error("never-shown failure at /secret/path")),
    }));
    const result = await run("pass");
    expect(result.exitCode).toBe(4);
    expect(result.lines).toHaveLength(1);
    const line = JSON.parse(result.lines[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(line)).toEqual(["severity", "time", "message"]);
    expect(line.message).toBe("worker start refused");
    expect(result.lines[0]).not.toMatch(/never-shown|secret|Error|stack|at /);
  });
});

describe("main.ts as written (C-2, C-5, S10)", () => {
  const text = readFileSync(join(__dirname, "main.ts"), "utf8");

  it("imports the start check, its loader and the logger, and nothing else", () => {
    const imports = [...text.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    expect(imports).toEqual(["@app/observability", "@app/shared", "./production/start-check"]);
    expect(text.match(/^\s*import\b/gm)).toHaveLength(imports.length);
    expect(text).not.toMatch(/import\s*["'`(]|require\(/);
  });

  it("sets the exit code and never ends the process itself, nor writes outside the logger", () => {
    expect(text).not.toMatch(/process\.exit\(|process\.exitCode|console\.|process\.std(out|err)/);
    expect(text).not.toMatch(/process\.env/);
  });
});
