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
 * CL1: every object listed under this run's prefix is deleted, and the list
 * is asked again; it passes when that list is empty. Objects of other runs
 * are left as they are.
 */
export const CL1: FirstDeploymentCheck = {
  id: "CL1",
  facts: { deleted: "number", left: "number" },
  async run(context): Promise<CheckResult> {
    const keys = await context.probe.runKeys();
    for (const key of keys) await context.storage.deleteObject(key);
    const left = (await context.probe.runKeys()).length;
    return { outcome: left === 0 ? "pass" : "fail", facts: { deleted: keys.length, left } };
  },
};

/** PT-11a2's checks in the order a run sends them: CL0 first, CL1 last. */
export const FIRST_DEPLOYMENT_CHECKS: readonly FirstDeploymentCheck[] = [CL0, LP3, LP4, PT1, PT2, WF1, CL1];
