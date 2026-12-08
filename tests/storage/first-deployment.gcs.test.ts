import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createGoogleCloudStorage } from "@app/storage/google-cloud-storage";
import {
  FIRST_DEPLOYMENT_CHECKS,
  STREAMED_BYTES,
  resolverFacts,
} from "../../apps/ops/src/first-deployment/checks";
import { runFirstDeploymentChecks } from "../../apps/ops/src/first-deployment/runner";
import { createEmulatorBucket, emulatorEndpoint, emulatorObjectNames } from "./emulator";

/**
 * The first-deployment checks of PT-11a2 to PT-11a4b against the
 * emulator: the CI column of the plan's section 4, as the CTO's decisions for
 * PT-11 amend it. The `emulator` target alone; nothing here names Google's
 * store or a token, and the metadata server is never asked.
 */

const RUN = "0123456789abcdef";
const EARLIER = "g1-checks/fedcba9876543210/PT1/0";
const APPLICATION_KEY = "org/org_1/properties/prp_1/assets/ast_1/original.jpg";

let endpoint: string;
let bucket: string;

beforeAll(() => {
  endpoint = emulatorEndpoint();
  // A proxy that is not there: the adapter's requests go straight to the emulator, never through one (ADR-0158).
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) vi.stubEnv(name, "http://127.0.0.1:9");
  for (const name of ["NO_PROXY", "no_proxy"]) vi.stubEnv(name, "");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  bucket = await createEmulatorBucket(endpoint);
});

async function run(): Promise<{ code: number; lines: unknown[]; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runFirstDeploymentChecks(
    [],
    {
      FIRST_DEPLOYMENT_CHECK_TARGET: "emulator",
      GOOGLE_CLOUD_STORAGE_BUCKET: bucket,
      GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT: endpoint,
    },
    {
      checks: FIRST_DEPLOYMENT_CHECKS,
      stdout: { write: (text: string) => out.push(text) },
      stderr: { write: (text: string) => err.push(text) },
      randomHex: (bytes) => (bytes === 8 ? RUN : "00".repeat(bytes)),
    },
  );
  const lines = out
    .join("")
    .split("\n")
    .filter((line) => line !== "")
    .map((line): unknown => JSON.parse(line));
  return { code, lines, err: err.join("") };
}

/** Some bytes and not all: the change was made after the first chunk, before the read had every byte. */
const firstChunk = expect.toSatisfy((at: unknown) => typeof at === "number" && at > 0 && at < STREAMED_BYTES);

const line = (check: string, outcome: string, facts: Record<string, unknown>) => ({
  check,
  target: "emulator",
  runtime: "other",
  outcome,
  facts,
});

describe("the first-deployment checks on the emulator", () => {
  it("prints the CI column, outcome by outcome, exits 0 and leaves the prefix empty", async () => {
    // This machine's resolver, as TK3 must read it: counts alone, whatever the machine.
    const resolver = resolverFacts(await readFile("/etc/resolv.conf", "utf8").catch(() => null));
    expect(await run()).toEqual({
      code: 0,
      lines: [
        line("CL0", "observed", { leftovers: 0 }),
        // No IAM (ADR-0156): the permission test is answered 404, and the bucket's metadata read 200.
        line("LP1", "not-measurable", { status: 404, asked: 64 }),
        line("LP2", "not-measurable", { status: 200, code: "none", reason: "none" }),
        line("LP3", "pass", { absent: true }),
        line("LP4", "pass", {}),
        line("PT1", "pass", { first: "CREATED", second: 412, reason: "conditionNotMet", kept: "first" }),
        line("PT2", "observed", { first: "CREATED", second: "CREATED", kept: "second" }),
        line("WF1", "pass", { created: 1, existing: 7, transport: 0, other: 0, kept: "winner" }),
        // The emulator ignores the hash (ADR-0160), and answers a create-only write to a stored key after its
        // request has read the whole 8 MiB body.
        line("WF2", "not-measurable", { status: 200, stored: true }),
        line("WF3", "observed", { status: 412, early: "false" }),
        // ADR-0161's gate, through the staging sink's client: each first part goes before either upload completes.
        // A, refused, is sent the client's cancel, answered 499, which on the emulator cancels nothing (ADR-0161).
        line("RP1", "pass", {
          location: true,
          bLast: "stored",
          aLast: "lost",
          kept: "b",
          cancelled: 1,
          uncancelled: 0,
        }),
        line("RP1b", "pass", {
          location: true,
          written: "CREATED",
          aLast: "lost",
          kept: "write",
          cancelled: 1,
          uncancelled: 0,
        }),
        line("RP2", "observed", { start: 200, location: true }),
        // The emulator ignores the hash (ADR-0160): a last chunk with a wrong MD5 is stored.
        line("RP3", "not-measurable", { location: true, last: 200, stored: true }),
        // A status query finishes the object, its `Range` naming one byte more than the 262,144 kept.
        line("RP4", "not-measurable", { location: true, status: 200, range: true, kept: 262145, stored: true }),
        line("RP5", "not-measurable", { location: true, status: 308, kept: 1000 }),
        // A cancel is answered 499 and cancels nothing (ADR-0161): the later last chunk stores.
        line("RP6", "not-measurable", { location: true, cancel: 499, later: 200, stored: true }),
        line("RP6b", "observed", { location: true, written: "CREATED", last: 412, cancel: 499 }),
        // A generation written over is answered 404 (ADR-0157).
        line("SR1", "pass", { status: 404, read: "absent" }),
        // The emulator streams the old bytes to the end; where the first chunk ends varies from run to run.
        line("SR2", "pass", {
          overwrite: "whole",
          overwriteAt: firstChunk,
          delete: "whole",
          deleteAt: firstChunk,
        }),
        // `fields` is not applied: the answer names 15 keys beyond the three asked (it names no `contentEncoding`).
        line("SR3", "not-measurable", { trimmed: false, others: 15 }),
        line("SR4", "observed", { status: 206, start: 100, end: 199, size: 1000, length: 100, same: true }),
        // No token and no metadata server: the list is answered with none, and the token's facts are not asked.
        line("TK1", "not-measurable", { status: 200 }),
        line("TK2", "not-measurable", {}),
        line("TK3", "observed", resolver),
        // A wait as long as a token's life is never run (B-8).
        line("TK4", "not-run", {}),
        // RP2's and RP5's sessions, the two the probe holds open; answered 499 as above.
        line("CL1", "pass", { cancelled: 2, uncancelled: 0, deleted: 15, left: 0 }),
        { summary: { pass: 9, fail: 0, observed: 7, "not-measurable": 10, "not-run": 1, error: 0 } },
      ],
      err: "",
    });
    expect(await emulatorObjectNames(endpoint, bucket)).toEqual([]);
  });

  it("counts an earlier run's object in CL0, and CL1 deletes this run's alone", async () => {
    const store = createGoogleCloudStorage({ bucket, endpoint, secret: "first-deployment-gcs-secret" });
    await store.putObject(EARLIER, Uint8Array.of(9));
    await store.putObject(APPLICATION_KEY, Uint8Array.of(8));
    const { code, lines } = await run();
    expect(code).toBe(0);
    expect(lines[0]).toEqual(line("CL0", "observed", { leftovers: 1 }));
    expect(lines[26]).toEqual(line("CL1", "pass", { cancelled: 2, uncancelled: 0, deleted: 15, left: 0 }));
    expect(await emulatorObjectNames(endpoint, bucket)).toEqual([EARLIER, APPLICATION_KEY].sort());
    expect(await store.getObject(EARLIER)).toEqual(Uint8Array.of(9));
  });
});
