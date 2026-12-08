import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_DEPLOYMENT_CHECKS } from "./checks";
import type { Environment } from "./gate";
import {
  runFirstDeploymentChecks,
  strayFailure,
  type CheckResult,
  type Connected,
  type FirstDeploymentCheck,
} from "./runner";

/**
 * The run against a stand-in store on this machine (ADR-0225). No test here
 * opens the `google` target: its refusals are given a `connect` that counts
 * its calls, and a run sends nothing but through what `connect` builds.
 */

const BUCKET = "vtavision-unit";
const RUN = "0123456789abcdef";
/** The stand-in metadata server's token shape (`tests/production/metadata-server.mjs`). */
const STAND_IN_TOKEN = `rd11-fake-${"ab".repeat(16)}`;
const UPLOAD_URL = "https://storage.googleapis.com/upload/storage/v1/b/b/o?uploadType=resumable&upload_id=SECRETID";

let store: { origin: string; seen: string[] };
let closeStore: () => void;

beforeEach(async () => {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      seen.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  store = { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
  closeStore = () => {
    server.closeAllConnections();
    server.close();
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  closeStore();
});

const emulator = (): Environment => ({
  FIRST_DEPLOYMENT_CHECK_TARGET: "emulator",
  GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET,
  GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: store.origin,
});

/** A check that writes its first key, and reports what it is given to. */
function writing(id: string, result: Awaited<ReturnType<FirstDeploymentCheck["run"]>>): FirstDeploymentCheck {
  return {
    id,
    facts: { status: "number", stored: "boolean", reason: ["conditionNotMet", "other"] },
    run: vi.fn(async (context) => {
      await context.storage.putObject(context.key(0), new Uint8Array([1]));
      return result;
    }),
  };
}

async function runOf(argv: string[], env: Environment, checks: FirstDeploymentCheck[], connect?: () => Connected) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runFirstDeploymentChecks(argv, env, {
    checks,
    stdout: { write: (text: string) => out.push(text) },
    stderr: { write: (text: string) => err.push(text) },
    randomHex: (bytes) => (bytes === 8 ? RUN : "00".repeat(bytes)),
    ...(connect === undefined ? {} : { connect }),
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("a refused start", () => {
  it("prints why, exits 2, runs no check and sends no request", async () => {
    const google = {
      FIRST_DEPLOYMENT_CHECK_TARGET: "google",
      GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET,
      NODE_ENV: "production",
      CLOUD_RUN_JOB: "vtv-checks-job",
      CLOUD_RUN_EXECUTION: "e-1",
    };
    for (const [argv, env, reasons] of [
      [[], { ...emulator(), FIRST_DEPLOYMENT_CHECK_TARGET: undefined }, ["off"]],
      [["--go"], emulator(), ["argument"]],
      [[], { ...emulator(), GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: "http://example.invalid:4443" }, ["emulator-endpoint"]],
      [[], { ...google, CI: "true" }, ["ci"]],
      [[], { ...google, CLOUD_RUN_JOB: undefined }, ["not-check-job"]],
      [[], { ...google, NODE_OPTIONS: "--require=x" }, ["trust-widening"]],
    ] as const) {
      const check = writing("PT1", { outcome: "pass", facts: {} });
      const connect = vi.fn((): Connected => {
        throw new Error("never built");
      });
      expect(await runOf([...argv], env, [check], connect)).toEqual({
        code: 2,
        out: `${JSON.stringify({ refused: reasons })}\n`,
        err: "",
      });
      expect([connect.mock.calls.length, vi.mocked(check.run).mock.calls.length]).toEqual([0, 0]);
    }
    expect(store.seen).toEqual([]);
  });
});

describe("an open run", () => {
  it("runs each check on the run's own keys, prints its line and the summary, and exits by the outcomes", async () => {
    const checks = [
      writing("PT1", { outcome: "pass", facts: { status: 412, stored: false, reason: "conditionNotMet" } }),
      writing("RP1b", { outcome: "observed", facts: { reason: "other" } }),
      writing("LP1", { outcome: "not-measurable", facts: {} }),
    ];
    const { code, out, err } = await runOf([], emulator(), checks);
    const line = (check: string, outcome: string, facts: object) =>
      JSON.stringify({ check, target: "emulator", runtime: "other", outcome, facts });
    expect([code, err]).toEqual([0, ""]);
    expect(out.split("\n")).toEqual([
      line("PT1", "pass", { status: 412, stored: false, reason: "conditionNotMet" }),
      line("RP1b", "observed", { reason: "other" }),
      line("LP1", "not-measurable", {}),
      JSON.stringify({ summary: { pass: 1, fail: 0, observed: 1, "not-measurable": 1, "not-run": 0, error: 0 } }),
      "",
    ]);
    expect(store.seen).toEqual(
      ["PT1", "RP1b", "LP1"].map(
        (id) =>
          `POST /upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=` +
          encodeURIComponent(`g1-checks/${RUN}/${id}/0`),
      ),
    );
    for (const outcome of ["fail", "error"] as const) {
      expect((await runOf([], emulator(), [writing("PT1", { outcome, facts: {} })])).code).toBe(1);
    }
  });

  it("refuses a key outside the run's prefix, on each of the thirteen methods, before anything is sent", async () => {
    const outside = "org/org_1/properties/prp_1/assets/ast_1/original.jpg";
    const data = new Uint8Array([1]);
    const input = { bucket: BUCKET, key: outside, expectedBucketOwner: undefined };
    const upload = { ...input, uploadId: "u" };
    const attempts: Array<(context: Parameters<FirstDeploymentCheck["run"]>[0]) => Promise<unknown>> = [
      (c) => c.storage.putObject(outside, data),
      (c) => c.storage.putObjectIfAbsent(outside, data),
      (c) => c.storage.getObject(outside),
      (c) => c.storage.readObject(`g1-checks/${RUN}/../../${outside}`, null),
      (c) => c.storage.deleteObject(`g1-checks/fedcba9876543210/PT1/0`),
      (c) => c.storage.exists(outside),
      (c) => c.objectClient.getObject(input),
      (c) => c.objectClient.putObjectIfAbsent({ ...input, localPath: "/dev/null", contentType: "text/plain" }),
      (c) => c.objectClient.createMultipartUpload(input),
      (c) => c.objectClient.uploadPart({ ...upload, partNumber: 1, body: data, checksumSha256Base64: "" }),
      (c) => c.objectClient.completeMultipartUpload({ ...upload, parts: [], ifNoneMatch: "*" }),
      (c) => c.objectClient.abortMultipartUpload(upload),
      (c) => c.probe.reasonOf412(outside, data),
      async (c) => c.key(-1),
    ];
    for (const attempt of attempts) {
      const check: FirstDeploymentCheck = {
        id: "CL1",
        facts: {},
        run: async (context) => {
          await attempt(context);
          return { outcome: "pass", facts: {} };
        },
      };
      const { code, out } = await runOf([], emulator(), [check]);
      expect([code, out.split("\n")[0]]).toEqual([
        1,
        JSON.stringify({
          check: "CL1",
          target: "emulator",
          runtime: "other",
          outcome: "error",
          facts: { code: "INTERNAL_ERROR" },
        }),
      ]);
    }
    expect(store.seen).toEqual([]);
  });

  it("prints no fact outside the check's declared keys and words: no bucket, project or token", async () => {
    for (const facts of [
      { reason: BUCKET },
      { reason: "vtv-staging-123456" },
      { reason: STAND_IN_TOKEN },
      { status: Number.NaN },
      { status: Number.POSITIVE_INFINITY },
      { status: "412" },
      { stored: { bucket: BUCKET } },
      { bucket: BUCKET },
      { extra: 412 },
      { constructor: 1 },
    ]) {
      const { code, out } = await runOf([], emulator(), [writing("PT1", { outcome: "pass", facts })]);
      expect([code, JSON.parse(out.split("\n")[0] ?? "")]).toEqual([
        1,
        expect.objectContaining({ outcome: "error", facts: { code: "FACTS_REFUSED" } }),
      ]);
      expect(out).not.toMatch(new RegExp(`${BUCKET}|vtv-staging|rd11-fake`));
    }
    const unlisted = writing("PT1", { outcome: "passed" as "pass", facts: {} });
    expect(JSON.parse((await runOf([], emulator(), [unlisted])).out.split("\n")[0] ?? "")).toMatchObject({
      outcome: "error",
      facts: { code: "FACTS_REFUSED" },
    });
  });

  it("holds a returned `error` to a listed code alone, not to the check's own facts", async () => {
    for (const [facts, printed] of [
      [{ code: "STORAGE_FORBIDDEN" }, { code: "STORAGE_FORBIDDEN" }],
      [{ code: "NOT_LISTED" }, { code: "FACTS_REFUSED" }],
      [{ code: BUCKET }, { code: "FACTS_REFUSED" }],
      [{ status: 403 }, { code: "FACTS_REFUSED" }],
    ] as const) {
      const { out } = await runOf([], emulator(), [writing("PT1", { outcome: "error", facts })]);
      expect(JSON.parse(out.split("\n")[0] ?? "")).toMatchObject({ outcome: "error", facts: printed });
    }
  });

  it("prints a defective result as that check's `error` line, and runs the next check", async () => {
    const throwing = Object.defineProperty({}, "status", {
      enumerable: true,
      get: () => {
        throw Object.assign(new Error(BUCKET), { code: "ECONNRESET" });
      },
    });
    const defective = [undefined, null, 412, { outcome: "pass", facts: throwing }];
    const checks = defective.map(
      (result, n): FirstDeploymentCheck => ({
        id: `PT${n + 1}`,
        facts: { status: "number" },
        run: async () => result as CheckResult,
      }),
    );
    const { code, out, err } = await runOf([], emulator(), [...checks, writing("LP1", { outcome: "pass", facts: {} })]);
    const lines = out.split("\n").slice(0, 5).map((line) => JSON.parse(line) as { outcome: string; facts: object });
    expect([code, err, lines.map(({ outcome, facts }) => [outcome, facts])]).toEqual([
      1,
      "",
      [
        ...Array.from({ length: 3 }, () => ["error", { code: "FACTS_REFUSED" }]),
        ["error", { code: "ECONNRESET" }],
        ["pass", {}],
      ],
    ]);
  });
});

describe("a failure", () => {
  /** A transport's error as gaxios shapes one: the request it failed, its token and session address included. */
  const carrying = () =>
    Object.assign(new Error(`request to ${UPLOAD_URL} failed, Bearer ${STAND_IN_TOKEN}`), {
      code: STAND_IN_TOKEN,
      config: { url: UPLOAD_URL, headers: { authorization: `Bearer ${STAND_IN_TOKEN}` } },
      stack: `Error: ${UPLOAD_URL}`,
      cause: { code: "ECONNRESET", url: UPLOAD_URL },
    });
  const secrets = /rd11-fake|upload_id|SECRETID|googleapis/;

  it("of a check is its line, `error`, with a listed code alone", async () => {
    const check: FirstDeploymentCheck = {
      id: "RP1",
      facts: {},
      run: async () => {
        throw carrying();
      },
    };
    const { code, out, err } = await runOf([], emulator(), [check]);
    expect([code, err, JSON.parse(out.split("\n")[0] ?? "")]).toEqual([
      1,
      "",
      expect.objectContaining({ outcome: "error", facts: { code: "other" } }),
    ]);
    expect(out).not.toMatch(secrets);
  });

  it("of the run itself prints one fixed line on standard error, and nothing of the error", async () => {
    const throwing = (): Connected => {
      throw carrying();
    };
    const pass = { outcome: "pass", facts: {} } as const;
    const defect = '{"error":"INTERNAL_ERROR"}\n';
    for (const [connect, checks, line] of [
      [throwing, [writing("PT1", pass)], '{"error":"other"}\n'],
      [undefined, [writing("PT1", pass), writing("PT1", pass)], defect],
      [undefined, [writing("pt1", pass)], defect],
      [undefined, [{ ...writing("PT1", pass), facts: { k: [BUCKET, "a b"] } }], defect],
      [undefined, [{ ...writing("PT1", pass), facts: { "bad key": "number" } }], defect],
    ] as const) {
      expect(await runOf([], emulator(), [...checks], connect)).toEqual({ code: 1, out: "", err: line });
    }
    expect(store.seen).toEqual([]);
  });

  it("that nothing awaits, uncaught or a stray rejection, prints the same one line and exits 1 at once", () => {
    let err = "";
    const exits: number[] = [];
    const stray = strayFailure({ write: (text: string) => (err += text) }, (code) => exits.push(code));
    stray(carrying());
    stray(Object.assign(new Error("stray"), { code: "ECONNRESET" }));
    expect([err, exits]).toEqual(['{"error":"other"}\n{"error":"ECONNRESET"}\n', [1, 1]]);
  });
});

describe("the entry (ADR-0227)", () => {
  const ops = join(__dirname, "..", "..");
  const entry = join(ops, "src", "bin", "first-deployment-checks.ts");

  it("sends both kinds of stray failure to the one crash line before the run starts", () => {
    const text = readFileSync(entry, "utf8");
    const at = (line: string): number => text.indexOf(line);
    const handlers = ['process.on("uncaughtException", stray);', 'process.on("unhandledRejection", stray);'];
    expect(handlers.map((line) => at(line) > 0 && at(line) < at("await runFirstDeploymentChecks("))).toEqual([
      true,
      true,
    ]);
  });

  const run = (argv: readonly string[], env: Environment) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const options = { cwd: ops, env: { PATH: process.env.PATH, ...env } };
      execFile(process.execPath, ["--import", "tsx", entry, ...argv], options, (error, stdout, stderr) =>
        resolve({ status: error === null ? 0 : typeof error.code === "number" ? error.code : null, stdout, stderr }),
      );
    });
  /** An emulator held open that ends each connection at once: an opened gate never waits on it. */
  let connections = 0;
  const server = createServer().on("connection", (socket) => {
    connections += 1;
    socket.destroy();
  });
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const ending = (): Environment => {
    const { port } = server.address() as AddressInfo;
    return { ...emulator(), GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: `http://127.0.0.1:${port}` };
  };

  it("refuses on its own arguments and environment before anything is sent", async () => {
    const env = ending();
    const before = connections;
    for (const [argv, given, reasons] of [
      [[], { GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: env.GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT }, ["off"]],
      [["--go"], env, ["argument"]],
      [[], { ...env, GOOGLE_CLOUD_STORAGE_BUCKET: "B" }, ["bucket"]],
    ] as const) {
      const { status, stdout, stderr } = await run(argv, given);
      const refused = `${JSON.stringify({ refused: reasons })}\n`;
      expect({ status, stdout, stderr }).toEqual({ status: 2, stdout: refused, stderr: "" });
    }
    expect(connections - before).toBe(0);
  });

  it("runs every listed check, in order, when the gate opens", async () => {
    const before = connections;
    const { status, stdout, stderr } = await run([], ending());
    const ids = stdout
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { check?: string }).check ?? "summary");
    expect({ status, stderr, ids }).toEqual({
      status: 1,
      stderr: "",
      ids: [...FIRST_DEPLOYMENT_CHECKS.map((check) => check.id), "summary"],
    });
    expect(connections - before).toBeGreaterThan(0);
  });
});
