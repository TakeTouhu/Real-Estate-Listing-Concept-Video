import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ERROR_CODES, errorCodeOf } from "./report";
import type { CheckContext, CheckResult, FirstDeploymentCheck } from "./runner";

/**
 * The first-deployment checks of PT-11a2 (ADR-0225's frame; the CTO's
 * decisions for PT-11, section 2): a count of earlier runs' objects, a
 * missing object read and deleted, a second create-only write to a stored
 * key, a write after a delete, eight racing first-wins writes from files, and
 * the run's own objects deleted. Each names only its own run's keys, and the
 * runner refuses any other before anything is sent.
 *
 * PT-11a3 adds ADR-0161's gate before CL1: two resumable sessions on one key,
 * each with bytes kept before either ends (RP1); a session with bytes kept
 * when a create-only write stores its key (RP1b); a start against a stored
 * key (RP2); a write with a wrong MD5 (WF2); and whether a lost race is
 * answered before its body is sent (WF3). CL1 then cancels every session the
 * run's probe left open.
 */

const KINDS = ["CREATED", "ALREADY_EXISTS"] as const;

/** The transport codes the report lists: a request that ended before it was answered. */
const TRANSPORT_CODES: readonly string[] = ERROR_CODES.filter((code) => /^E[A-Z_]+$/.test(code));

const same = (a: Uint8Array | null, b: Uint8Array): boolean =>
  a !== null && a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

/** Which of `candidates` the stored bytes are, by name; `absent` when nothing is stored, `other` when none. */
function keptOf<W extends string>(stored: Uint8Array | null, candidates: ReadonlyArray<readonly [W, Uint8Array]>) {
  if (stored === null) return "absent";
  return candidates.find(([, bytes]) => same(stored, bytes))?.[0] ?? "other";
}

/** The bytes of each part a session sends: a whole number of 256 KiB, Google's rule for all but the last. */
const PART = 256 * 1024;

const part = (fill: number): Uint8Array => new Uint8Array(PART).fill(fill);
function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  const both = new Uint8Array(a.byteLength + b.byteLength);
  both.set(a);
  both.set(b, a.byteLength);
  return both;
}
const finished = (status: number): boolean => status === 200 || status === 201;

/** CL0 (S15): how many objects earlier runs left under `g1-checks/`, counted before this run writes any. */
export const CL0: FirstDeploymentCheck = {
  id: "CL0",
  facts: { leftovers: "number" },
  async run(context) {
    return { outcome: "observed", facts: { leftovers: await context.probe.countUnderRoot() } };
  },
};

/** LP3: a key never written is read as absent: the first read's `404`, then the list that proves the bucket. */
export const LP3: FirstDeploymentCheck = {
  id: "LP3",
  facts: { absent: "boolean" },
  async run(context) {
    const absent = (await context.storage.getObject(context.key(0))) === null;
    return { outcome: absent ? "pass" : "fail", facts: { absent } };
  },
};

/** LP4: deleting a key never written ends without a throw. */
export const LP4: FirstDeploymentCheck = {
  id: "LP4",
  facts: {},
  async run(context) {
    await context.storage.deleteObject(context.key(0));
    return { outcome: "pass", facts: {} };
  },
};

/**
 * PT1: a second create-only write to a stored key, sent by the probe as the
 * adapter sends it, is refused `412` for `conditionNotMet`, and the first
 * bytes stay. Anything else is `fail`, an organization policy's reason
 * included: an `error` line carries a code alone (ADR-0225 Decision 3), and
 * this line keeps the reason.
 */
export const PT1: FirstDeploymentCheck = {
  id: "PT1",
  facts: {
    first: KINDS,
    second: "number",
    reason: ["conditionNotMet", "orgPolicyConstraintFailed", "other", "none"],
    kept: ["first", "second", "other", "absent"],
  },
  async run(context) {
    const key = context.key(0);
    const [a, b] = [Uint8Array.of(1, 1, 1), Uint8Array.of(2, 2, 2)];
    const first = (await context.storage.putObjectIfAbsent(key, a)).kind;
    const second = await context.probe.reasonOf412(key, b);
    const kept = keptOf(await context.storage.getObject(key), [["first", a], ["second", b]] as const);
    const pass = first === "CREATED" && second.status === 412 && second.reason === "conditionNotMet";
    return {
      outcome: pass && kept === "first" ? "pass" : "fail",
      facts: { first, second: second.status, reason: second.reason ?? "none", kept },
    };
  },
};

/** PT2 (observed): a key written, deleted, then written create-only; whether the last write stores. */
export const PT2: FirstDeploymentCheck = {
  id: "PT2",
  facts: { first: KINDS, second: KINDS, kept: ["first", "second", "other", "absent"] },
  async run(context) {
    const key = context.key(0);
    const [a, b] = [Uint8Array.of(3, 3), Uint8Array.of(4, 4)];
    const first = (await context.storage.putObjectIfAbsent(key, a)).kind;
    await context.storage.deleteObject(key);
    const second = (await context.storage.putObjectIfAbsent(key, b)).kind;
    const kept = keptOf(await context.storage.getObject(key), [["first", a], ["second", b]] as const);
    return { outcome: "observed", facts: { first, second, kept } };
  },
};

/** How one racing writer ended: stored, already stored, a transport code (F22), or anything else. */
type Ending = "created" | "existing" | "transport" | "other";

async function race(context: CheckContext, folder: string, files: readonly Uint8Array[]): Promise<Ending[]> {
  const written = files.map((data, n) => ({ data, localPath: join(folder, String(n)) }));
  await Promise.all(written.map(({ data, localPath }) => writeFile(localPath, data)));
  const target = { bucket: context.bucket, key: context.key(0), expectedBucketOwner: undefined };
  const contentType = "application/octet-stream";
  // Every write is started here, before any is awaited.
  const settled = await Promise.allSettled(
    written.map(({ localPath }) => context.objectClient.putObjectIfAbsent({ ...target, localPath, contentType })),
  );
  return settled.map((result) => {
    if (result.status === "fulfilled") return result.value.kind === "CREATED" ? "created" : "existing";
    return TRANSPORT_CODES.includes(errorCodeOf(result.reason)) ? "transport" : "other";
  });
}

/**
 * WF1 (F22): eight create-only writes of different files to one key, through
 * the worker's object client, all started together. Exactly one stores, every
 * other ends already stored or with a transport code, and the stored bytes
 * are the one stored write's.
 */
export const WF1: FirstDeploymentCheck = {
  id: "WF1",
  facts: {
    created: "number",
    existing: "number",
    transport: "number",
    other: "number",
    kept: ["winner", "loser", "other", "absent"],
  },
  async run(context) {
    const files = Array.from({ length: 8 }, (_, n) => new Uint8Array(16).fill(n + 1));
    const folder = await mkdtemp(join(tmpdir(), "g1-checks-"));
    let endings: Ending[];
    try {
      endings = await race(context, folder, files);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    const count = (ending: Ending): number => endings.filter((each) => each === ending).length;
    const winner = endings.indexOf("created");
    const stored = await context.storage.getObject(context.key(0));
    // Every file's bytes differ, so the stored bytes name one writer at most.
    const kept = keptOf(stored, files.map((bytes, n) => [n === winner ? "winner" : "loser", bytes] as const));
    const facts = {
      created: count("created"),
      existing: count("existing"),
      transport: count("transport"),
      other: count("other"),
      kept,
    };
    const pass = facts.created === 1 && facts.existing + facts.transport === 7 && kept === "winner";
    return { outcome: pass ? "pass" : "fail", facts };
  },
};

/**
 * WF2: a create-only write whose MD5 is not its bytes'. On `google`, `400`
 * with nothing stored passes. The emulator ignores the hash (ADR-0160), so
 * on `emulator` the line is `not-measurable`, with what it answered.
 */
export const WF2: FirstDeploymentCheck = {
  id: "WF2",
  facts: { status: "number", stored: "boolean" },
  async run(context) {
    const key = context.key(0);
    const { status } = await context.probe.putWithWrongMd5(key);
    const stored = await context.storage.exists(key);
    const pass = status === 400 && !stored;
    const outcome = context.target === "emulator" ? "not-measurable" : pass ? "pass" : "fail";
    return { outcome, facts: { status, stored } };
  },
};

/**
 * WF3 (observed): a create-only write of 8 MiB to a stored key. `early` is
 * `true` when its answer came before the request had read its whole body,
 * `false` when after, and `unknown` when it ended with a transport code
 * (F22). `false` does not say the store read every byte.
 */
export const WF3: FirstDeploymentCheck = {
  id: "WF3",
  facts: { status: "number", early: ["true", "false", "unknown"] },
  async run(context) {
    const key = context.key(0);
    await context.storage.putObjectIfAbsent(key, Uint8Array.of(6));
    try {
      const { status, whole } = await context.probe.whenRefused(key);
      return { outcome: "observed", facts: { status, early: whole ? "false" : "true" } };
    } catch (error) {
      if (!TRANSPORT_CODES.includes(errorCodeOf(error))) throw error;
      return { outcome: "observed", facts: { early: "unknown" } };
    }
  },
};

/**
 * RP1, ADR-0161's gate (F2, F19): sessions A and B on one key, sent in the
 * order A1, B1, B's last, A's last, so each has a chunk kept (`308`) before
 * either ends. It passes when B's last stores, A's last is `412`, and B's
 * bytes are read back. `location` is whether both starts opened a session
 * whose `Location` the adapter's session rule takes; a step not reached is
 * left out.
 */
export const RP1: FirstDeploymentCheck = {
  id: "RP1",
  facts: {
    location: "boolean",
    aFirst: "number",
    bFirst: "number",
    bLast: "number",
    aLast: "number",
    kept: ["a", "b", "other", "absent"],
  },
  async run(context) {
    const { probe } = context;
    const key = context.key(0);
    const [a1, a2, b1, b2] = [part(1), part(2), part(3), part(4)];
    const a = (await probe.startResumable(key)).session;
    if (a === null) return { outcome: "fail", facts: { location: false } };
    const aFirst = (await probe.sendChunk(a, a1, false)).status;
    const b = (await probe.startResumable(key)).session;
    if (b === null) return { outcome: "fail", facts: { location: false, aFirst } };
    const bFirst = (await probe.sendChunk(b, b1, false)).status;
    const bLast = (await probe.sendChunk(b, b2, true)).status;
    const aLast = (await probe.sendChunk(a, a2, true)).status;
    const stored = await context.storage.getObject(key);
    const kept = keptOf(stored, [["a", joined(a1, a2)], ["b", joined(b1, b2)]] as const);
    const pass = aFirst === 308 && bFirst === 308 && finished(bLast) && aLast === 412 && kept === "b";
    return { outcome: pass ? "pass" : "fail", facts: { location: true, aFirst, bFirst, bLast, aLast, kept } };
  },
};

/**
 * RP1b (F2): session A with a chunk kept, then a create-only write stores its
 * key, then A's last. It passes when the write stores, A's last is `412` and
 * the write's bytes are read back.
 */
export const RP1b: FirstDeploymentCheck = {
  id: "RP1b",
  facts: {
    location: "boolean",
    aFirst: "number",
    written: KINDS,
    aLast: "number",
    kept: ["a", "write", "other", "absent"],
  },
  async run(context) {
    const key = context.key(0);
    const [a1, a2, write] = [part(5), part(6), Uint8Array.of(7, 7)];
    const a = (await context.probe.startResumable(key)).session;
    if (a === null) return { outcome: "fail", facts: { location: false } };
    const aFirst = (await context.probe.sendChunk(a, a1, false)).status;
    const written = (await context.storage.putObjectIfAbsent(key, write)).kind;
    const aLast = (await context.probe.sendChunk(a, a2, true)).status;
    const stored = await context.storage.getObject(key);
    const kept = keptOf(stored, [["a", joined(a1, a2)], ["write", write]] as const);
    const pass = aFirst === 308 && written === "CREATED" && aLast === 412 && kept === "write";
    return { outcome: pass ? "pass" : "fail", facts: { location: true, aFirst, written, aLast, kept } };
  },
};

/** RP2 (observed): a resumable start against a stored key; its status, and whether a session was taken. */
export const RP2: FirstDeploymentCheck = {
  id: "RP2",
  facts: { start: "number", location: "boolean" },
  async run(context) {
    const key = context.key(0);
    await context.storage.putObject(key, Uint8Array.of(8));
    const { status, location } = await context.probe.startResumable(key);
    return { outcome: "observed", facts: { start: status, location } };
  },
};

/**
 * CL1: every session the run's probe left open is sent one cancel; then every
 * object listed under this run's prefix is deleted, and the list is asked
 * again. It passes when each cancel was answered as one and that list is
 * empty. Objects of other runs are left as they are.
 */
export const CL1: FirstDeploymentCheck = {
  id: "CL1",
  facts: { cancelled: "number", uncancelled: "number", deleted: "number", left: "number" },
  async run(context): Promise<CheckResult> {
    const { cancelled, uncancelled } = await context.probe.cancelOpenSessions();
    const keys = await context.probe.runKeys();
    for (const key of keys) await context.storage.deleteObject(key);
    const left = (await context.probe.runKeys()).length;
    return {
      outcome: left === 0 && uncancelled === 0 ? "pass" : "fail",
      facts: { cancelled, uncancelled, deleted: keys.length, left },
    };
  },
};

/** The checks in the order a run sends them: CL0 first, CL1 last. */
export const FIRST_DEPLOYMENT_CHECKS: readonly FirstDeploymentCheck[] = [
  CL0,
  LP3,
  LP4,
  PT1,
  PT2,
  WF1,
  WF2,
  WF3,
  RP1,
  RP1b,
  RP2,
  CL1,
];
