import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ERROR_CODES, errorCodeOf, type ErrorCode, type FactSchema } from "./report";
import {
  BUCKET_PERMISSIONS,
  GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES,
  type CheckContext,
  type CheckResult,
  type FirstDeploymentCheck,
} from "./runner";

/**
 * The first-deployment checks of PT-11a2 (ADR-0225's frame; the CTO's
 * decisions for PT-11, section 2): a count of earlier runs' objects, a
 * missing object read and deleted, a second create-only write to a stored
 * key, a write after a delete, eight racing first-wins writes from files, and
 * the run's own objects deleted. Each names only its own run's keys, and the
 * runner refuses any other before anything is sent.
 *
 * PT-11a3 adds, before CL1, ADR-0161's gate, two uploads on one key through
 * the staging sink's client, each with its first part sent before either is
 * completed (RP1); one such upload completed after a create-only write stored
 * its key (RP1b); and a start against a stored key (RP2). CL1 then sends one
 * cancel to each session the run's probe holds.
 *
 * PT-11a3b adds, after RP2, the steps the probe sends on a session of its
 * own: a last chunk with a wrong MD5 (RP3), a status query (RP4), a middle
 * chunk off the 256 KiB rule (RP5), a cancel and a later chunk (RP6), and a
 * cancel after a last chunk refused `412` (RP6b).
 *
 * PT-11a3c adds, after WF1, a create-only write with a wrong MD5 (WF2), and
 * whether a lost race is answered before its body is sent (WF3), both sent by
 * the probe. Neither opens a session.
 *
 * PT-11a4 adds, after CL0, the bucket's permissions tested from Google's list
 * (LP1) and a bucket read the web's account must be refused (LP2); and, after
 * RP6b, the streamed reads: a read pinned to a generation written over
 * (SR1), an overwrite and a delete while the adapter's read streams (SR2),
 * whether `fields` trims the size question (SR3), and a range's answer (SR4).
 *
 * PT-11a4b adds, after SR4, the token on Cloud Run: whether it works and
 * whose it is (TK1), the seconds left on the token the metadata server
 * hands back and its scopes (TK2), the resolver's search (TK3), and TK4,
 * never run.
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

/** A part of a check's upload: one 256 KiB of `fill`, as Google's rule asks of every chunk but the last. */
const part = (fill: number): Uint8Array => new Uint8Array(GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES).fill(fill);
function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  const both = new Uint8Array(a.byteLength + b.byteLength);
  both.set(a);
  both.set(b, a.byteLength);
  return both;
}

type PartRef = Parameters<CheckContext["objectClient"]["completeMultipartUpload"]>[0]["parts"][number];
const COMPLETED = ["stored", "lost"] as const;
const CANCEL_FACTS = { cancelled: "number", uncancelled: "number" } as const;

/**
 * An upload started through the staging sink's client, as the worker starts
 * one (ADR-0161); `null` when its start's `Location` is one the adapter's
 * session rule refuses (F19), the one start it fails with
 * `STORAGE_UNEXPECTED_ANSWER`.
 */
async function started(context: CheckContext, key: string): Promise<string | null> {
  const { bucket } = context;
  try {
    return (await context.objectClient.createMultipartUpload({ bucket, key, expectedBucketOwner: undefined })).uploadId;
  } catch (error) {
    if (errorCodeOf(error) === "STORAGE_UNEXPECTED_ANSWER") return null;
    throw error;
  }
}

/**
 * Each part in turn through the client, which sends a part once it has the
 * next and goes on only from a `308` that kept every byte of it, or a `412`
 * (F2); the last goes at completion.
 */
async function sent(context: CheckContext, key: string, uploadId: string, parts: readonly Uint8Array[]) {
  const refs: PartRef[] = [];
  for (const [index, body] of parts.entries()) {
    const partNumber = index + 1;
    const checksumSha256Base64 = createHash("sha256").update(body).digest("base64");
    const input = { bucket: context.bucket, key, uploadId, partNumber, body, checksumSha256Base64 };
    const { etag } = await context.objectClient.uploadPart({ ...input, expectedBucketOwner: undefined });
    refs.push({ partNumber, etag, checksumSha256Base64 });
  }
  return refs;
}

/** The upload completed create-only: `stored`, let go from `open`; or `lost`, refused for its precondition. */
async function completed(context: CheckContext, key: string, open: string[], uploadId: string, parts: PartRef[]) {
  const input = { bucket: context.bucket, key, uploadId, parts, ifNoneMatch: "*", expectedBucketOwner: undefined };
  try {
    await context.objectClient.completeMultipartUpload(input);
    open.splice(open.indexOf(uploadId), 1);
    return "stored" as const;
  } catch (error) {
    if (errorCodeOf(error) === "STORAGE_PRECONDITION_FAILED") return "lost" as const;
    throw error;
  }
}

/**
 * The client's own cancel to each upload in `open`, which it empties.
 * `cancelled` counts those it returns from, a `499`, `404` or `410` (ADR-0161
 * Decision 6), or an upload refused at its start, which sends none;
 * `uncancelled` those it fails. On the emulator a cancel is answered `499` and
 * cancels nothing (ADR-0161). It never throws.
 */
async function cancelled(context: CheckContext, key: string, open: string[]) {
  let done = 0;
  let refused = 0;
  for (const uploadId of open.splice(0)) {
    try {
      const input = { bucket: context.bucket, key, uploadId, expectedBucketOwner: undefined };
      await context.objectClient.abortMultipartUpload(input);
      done += 1;
    } catch {
      refused += 1;
    }
  }
  return { cancelled: done, uncancelled: refused };
}

/** CL0 (S15): how many objects earlier runs left under `g1-checks/`, counted before this run writes any. */
export const CL0: FirstDeploymentCheck = {
  id: "CL0",
  facts: { leftovers: "number" },
  async run(context) {
    return { outcome: "observed", facts: { leftovers: await context.probe.countUnderRoot() } };
  },
};

/** The four permissions `vtv-web-run` holds on the bucket: `vtvWebObjects` in `infra/policy/iam.json`. */
export const WEB_OBJECT_PERMISSIONS: readonly string[] = [
  "storage.objects.create",
  "storage.objects.delete",
  "storage.objects.get",
  "storage.objects.list",
];

/**
 * LP1 (S16): the bucket's permission test, asking every bucket-scope
 * permission of Google's list. On `google` it passes when the four are held
 * and nothing else; any other status it is answered fails, and a `401`,
 * `403`, `429` or `5xx` is the line's error, by the probe's rule. The
 * emulator has no IAM (ADR-0156), so on `emulator` the line is
 * `not-measurable`, with its status.
 */
export const LP1: FirstDeploymentCheck = {
  id: "LP1",
  facts: { status: "number", asked: "number", held: "number", missing: "number", surplus: "number" },
  async run(context) {
    const { status, held } = await context.probe.testPermissions();
    const asked = BUCKET_PERMISSIONS.length;
    const measurable = context.target !== "emulator";
    if (held === null) return { outcome: measurable ? "fail" : "not-measurable", facts: { status, asked } };
    const named: readonly string[] = held;
    const missing = WEB_OBJECT_PERMISSIONS.filter((name) => !named.includes(name)).length;
    const surplus = held.filter((name) => !WEB_OBJECT_PERMISSIONS.includes(name)).length;
    const pass = status === 200 && missing === 0 && surplus === 0;
    const outcome = measurable ? (pass ? "pass" : "fail") : "not-measurable";
    return { outcome, facts: { status, asked, held: held.length, missing, surplus } };
  },
};

/**
 * LP2 (F5): the bucket's metadata read, which needs a permission the web's
 * account must not hold. On `google` it passes on `403` read as
 * `STORAGE_FORBIDDEN`; its reason is observed. On `emulator`, with no IAM,
 * the line is `not-measurable`.
 */
export const LP2: FirstDeploymentCheck = {
  id: "LP2",
  facts: {
    status: "number",
    code: [...ERROR_CODES, "none"],
    reason: ["insufficientPermissions", "forbidden", "other", "none"],
  },
  async run(context) {
    const { status, code, reason } = await context.probe.bucketMetadata();
    const pass = status === 403 && code === "STORAGE_FORBIDDEN";
    const outcome = context.target === "emulator" ? "not-measurable" : pass ? "pass" : "fail";
    return { outcome, facts: { status, code: code ?? "none", reason: reason ?? "none" } };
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
 * WF2: a create-only write whose MD5 is not its bytes', sent by the probe as
 * the worker's write sends its file's. On `google`, `400` with nothing stored
 * passes, and any other answer fails (a narrow rule). The emulator ignores the
 * hash (ADR-0160), so on `emulator` the line is `not-measurable`, with what it
 * answered.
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
 * WF3 (observed): a create-only write of 8 MiB, sent by the probe to a key a
 * create-only write stored. `early` is `true` when its answer came before the
 * request had read its whole body, `false` when after, and `unknown` when it
 * ended with a transport code (F22), with no status. `false` does not say the
 * store read every byte.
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
 * RP1, ADR-0161's gate (F2, F19): uploads A and B on one key through the
 * staging sink's client, sent A1, A2, B1, B2, then B completed, then A, so
 * each first part goes before either is completed. It passes when B is
 * stored, A is refused for its precondition, and B's bytes are read back.
 * `location` is whether both starts' `Location` the session rule takes. A
 * held upload is then sent the client's cancel, its answer recorded alone
 * (RP6b's question); a step not reached is left out.
 */
export const RP1: FirstDeploymentCheck = {
  id: "RP1",
  facts: {
    location: "boolean",
    bLast: COMPLETED,
    aLast: COMPLETED,
    kept: ["a", "b", "other", "absent"],
    ...CANCEL_FACTS,
  },
  async run(context) {
    const key = context.key(0);
    const open: string[] = [];
    try {
      const [a1, a2, b1, b2] = [part(1), part(2), part(3), part(4)];
      const a = await started(context, key);
      if (a === null) return { outcome: "fail", facts: { location: false } };
      open.push(a);
      const aParts = await sent(context, key, a, [a1, a2]);
      const b = await started(context, key);
      if (b === null) return { outcome: "fail", facts: { location: false, ...(await cancelled(context, key, open)) } };
      open.push(b);
      const bParts = await sent(context, key, b, [b1, b2]);
      const bLast = await completed(context, key, open, b, bParts);
      const aLast = await completed(context, key, open, a, aParts);
      const stored = await context.storage.getObject(key);
      const kept = keptOf(stored, [["a", joined(a1, a2)], ["b", joined(b1, b2)]] as const);
      const facts = { location: true, bLast, aLast, kept, ...(await cancelled(context, key, open)) };
      return { outcome: bLast === "stored" && aLast === "lost" && kept === "b" ? "pass" : "fail", facts };
    } finally {
      // An upload a failed step left held is cancelled too; its answer is not printed.
      await cancelled(context, key, open);
    }
  },
};

/**
 * RP1b (F2): upload A through the client with its first part sent, then a
 * create-only write stores the key, then A is completed. It passes when the
 * write stores, A is refused for its precondition and the write's bytes are
 * read back. A held upload is sent the client's cancel, as in RP1.
 */
export const RP1b: FirstDeploymentCheck = {
  id: "RP1b",
  facts: {
    location: "boolean",
    written: KINDS,
    aLast: COMPLETED,
    kept: ["a", "write", "other", "absent"],
    ...CANCEL_FACTS,
  },
  async run(context) {
    const key = context.key(0);
    const open: string[] = [];
    try {
      const [a1, a2, write] = [part(5), part(6), Uint8Array.of(7, 7)];
      const a = await started(context, key);
      if (a === null) return { outcome: "fail", facts: { location: false } };
      open.push(a);
      const aParts = await sent(context, key, a, [a1, a2]);
      const written = (await context.storage.putObjectIfAbsent(key, write)).kind;
      const aLast = await completed(context, key, open, a, aParts);
      const stored = await context.storage.getObject(key);
      const kept = keptOf(stored, [["a", joined(a1, a2)], ["write", write]] as const);
      const facts = { location: true, written, aLast, kept, ...(await cancelled(context, key, open)) };
      return { outcome: written === "CREATED" && aLast === "lost" && kept === "write" ? "pass" : "fail", facts };
    } finally {
      await cancelled(context, key, open);
    }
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

/** A session the probe opened, as its start gives it. */
type Session = NonNullable<Awaited<ReturnType<CheckContext["probe"]["startResumable"]>>["session"]>;

/** What a session's steps read: their facts, and `pass` as the check's rule reads them, `null` with no rule. */
interface Read {
  readonly pass: boolean | null;
  readonly facts: Readonly<Record<string, number | boolean | string>>;
}

/**
 * A check of PT-11a3b, on a session the probe opens at the check's key. A
 * start that opens none is `fail` with its status and `location: false`, as
 * RP1's line (the CTO's call of 2026-12-08). On the emulator a check whose
 * question it cannot answer (`measurable` false, plan section 4.4's CI
 * column) is `not-measurable`, with what it answered; the session is left to
 * CL1's cancel when the check leaves it open.
 */
function onSession(
  id: string,
  facts: FactSchema,
  measurable: boolean,
  steps: (context: CheckContext, session: Session, key: string) => Promise<Read>,
): FirstDeploymentCheck {
  return {
    id,
    facts: { start: "number", location: "boolean", ...facts },
    async run(context) {
      const key = context.key(0);
      const start = await context.probe.startResumable(key);
      if (start.session === null) return { outcome: "fail", facts: { start: start.status, location: false } };
      const read = await steps(context, start.session, key);
      const ruled = read.pass === null ? "observed" : read.pass ? "pass" : "fail";
      const outcome = !measurable && context.target === "emulator" ? "not-measurable" : ruled;
      return { outcome, facts: { location: true, ...read.facts } };
    },
  };
}

/** The bytes a `Range` keeps, left out when there is none. */
const keptFact = (kept: number | null): Readonly<Record<string, number>> => (kept === null ? {} : { kept });

/**
 * RP3: a last chunk with a wrong MD5. On `google` it passes when refused
 * `400` with nothing stored; the emulator ignores the hash (ADR-0160).
 */
export const RP3 = onSession("RP3", { last: "number", stored: "boolean" }, false, async (context, session, key) => {
  const last = (await context.probe.sendLastWithWrongMd5(session, part(9))).status;
  const stored = await context.storage.exists(key);
  return { pass: last === 400 && !stored, facts: { last, stored } };
});

/**
 * RP4 (observed): a status query after one 256 KiB chunk: its status,
 * whether a `Range` came (`range`), the bytes it names (`kept`), and whether
 * the key is then stored. The emulator finishes the object (ADR-0161).
 */
export const RP4 = onSession(
  "RP4",
  { status: "number", range: "boolean", kept: "number", stored: "boolean" },
  false,
  async (context, session, key) => {
    await context.probe.sendChunk(session, part(10), false);
    const { status, kept } = await context.probe.queryStatus(session);
    const stored = await context.storage.exists(key);
    return { pass: null, facts: { status, range: kept !== null, ...keptFact(kept), stored } };
  },
);

/** RP5 (observed): a first, middle chunk of 1,000 bytes, off Google's 256 KiB rule: its status and `Range`. */
export const RP5 = onSession("RP5", { status: "number", kept: "number" }, false, async (context, session) => {
  const { status, kept } = await context.probe.sendChunk(session, new Uint8Array(1000).fill(11), false);
  return { pass: null, facts: { status, ...keptFact(kept) } };
});

/**
 * RP6: one 256 KiB chunk, the session's cancel, then its last chunk. On
 * `google` it passes when the cancel is answered `499`, the later chunk a
 * `4xx`, and nothing is stored; the emulator cancels nothing (ADR-0161).
 */
export const RP6 = onSession(
  "RP6",
  { cancel: "number", later: "number", stored: "boolean" },
  false,
  async (context, session, key) => {
    await context.probe.sendChunk(session, part(12), false);
    const cancel = (await context.probe.cancel(session)).status;
    const later = (await context.probe.sendChunk(session, part(13), true)).status;
    const stored = await context.storage.exists(key);
    return { pass: cancel === 499 && later >= 400 && later < 500 && !stored, facts: { cancel, later, stored } };
  },
);

/**
 * RP6b (observed, F19): one 256 KiB chunk, a create-only write of the key,
 * then the last chunk; when that is refused `412`, the session's cancel and
 * its status. A step not reached is left out.
 */
export const RP6b = onSession(
  "RP6b",
  { written: KINDS, last: "number", cancel: "number" },
  true,
  async (context, session, key): Promise<Read> => {
    await context.probe.sendChunk(session, part(14), false);
    const written = (await context.storage.putObjectIfAbsent(key, Uint8Array.of(15))).kind;
    const last = (await context.probe.sendChunk(session, part(16), true)).status;
    if (last !== 412) return { pass: null, facts: { written, last } };
    return { pass: null, facts: { written, last, cancel: (await context.probe.cancel(session)).status } };
  },
);

/**
 * SR1 (F3): a key written, its generation asked, the key written again, then
 * that generation read by the probe. It passes on `404` with no bytes, or the
 * old bytes in full; anything else, the new bytes included, fails.
 */
export const SR1: FirstDeploymentCheck = {
  id: "SR1",
  facts: { status: "number", read: ["old", "new", "other", "absent"] },
  async run(context) {
    const key = context.key(0);
    const [old, fresh] = [Uint8Array.of(17, 17, 17), Uint8Array.of(18, 18, 18)];
    await context.storage.putObject(key, old);
    const { generation } = await context.probe.fieldsOf(key);
    await context.storage.putObject(key, fresh);
    const { status, data } = await context.probe.readPinned(key, generation, null);
    const read = keptOf(data, [["old", old], ["new", fresh]] as const);
    const pass = (status === 404 && read === "absent") || (status === 200 && read === "old");
    return { outcome: pass ? "pass" : "fail", facts: { status, read } };
  },
};

/**
 * SR2's object: 6 MiB, the most two of them leave under the owner's Q1 bound
 * of 24 MiB beside the run's other writes, WF3's 8 MiB counted as if stored
 * (the CTO's call of 2026-12-08; TODO "Open in PT-11a4").
 */
export const STREAMED_BYTES = 6 * 1024 * 1024;

/**
 * How a streamed read of `fill` bytes ended once `change` was made after its
 * first chunk: every byte old (`whole`), the read's own error after old bytes
 * alone (`cut`, with the code it carries), any other byte (`new`), a clean end
 * short of the size (`short`), or no read (`unread`); `at`, the bytes read
 * when the change was made. A failure of the read before the change, or of
 * the change itself, is the line's error.
 */
async function streamed(context: CheckContext, key: string, fill: number, change: () => Promise<void>) {
  const opened = await context.storage.readObject(key, null);
  if (opened.kind !== "READ") return { read: "unread" as const };
  const reader = opened.body.getReader();
  let received = 0;
  let at: number | null = null;
  try {
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>>;
      try {
        next = await reader.read();
      } catch (error) {
        if (at === null) throw error;
        return { read: "cut" as const, at, code: errorCodeOf(error) };
      }
      if (next.done) break;
      if (next.value.some((byte) => byte !== fill)) return { read: "new" as const, ...(at === null ? {} : { at }) };
      received += next.value.byteLength;
      if (at === null) {
        at = received;
        await change();
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const read = received === STREAMED_BYTES ? ("whole" as const) : ("short" as const);
  return { read, ...(at === null ? {} : { at }) };
}

const STREAMED = ["whole", "cut", "new", "short", "unread"] as const;

/** The words `errorCodeOf` gives an error the adapter does not name: a read cut with one of them fails. */
const UNNAMED_CUT: readonly ErrorCode[] = ["CONFIGURATION_ERROR", "INTERNAL_ERROR", "FACTS_REFUSED", "other"];

/** Whether a streamed read passes F4: every old byte, or old bytes alone then an error with the adapter's code. */
function streamPasses(read: Awaited<ReturnType<typeof streamed>>): boolean {
  return read.read === "whole" || (read.read === "cut" && !UNNAMED_CUT.includes(read.code));
}

/** The facts of one streamed read, by the change's name. */
function streamFacts(name: string, read: { read: string; at?: number; code?: ErrorCode }) {
  return {
    [name]: read.read,
    ...(read.at === undefined ? {} : { [`${name}At`]: read.at }),
    ...(read.code === undefined ? {} : { [`${name}Code`]: read.code }),
  };
}

/**
 * SR2 (F4): `STREAMED_BYTES` written, read through the adapter, and written
 * over with as many other bytes after the first chunk; then those read, and
 * the key deleted after their first chunk. It passes when each read is every
 * old byte, or old bytes alone then an error with one of the adapter's codes
 * (observed); any other byte, a clean end short of the size, no read, or a
 * cut whose code is `other` or an application's fails. An overwrite or a
 * delete that fails is the line's error, never a cut.
 */
export const SR2: FirstDeploymentCheck = {
  id: "SR2",
  facts: {
    overwrite: STREAMED,
    overwriteAt: "number",
    overwriteCode: ERROR_CODES,
    delete: STREAMED,
    deleteAt: "number",
    deleteCode: ERROR_CODES,
  },
  async run(context) {
    const key = context.key(0);
    const [first, second] = [new Uint8Array(STREAMED_BYTES).fill(19), new Uint8Array(STREAMED_BYTES).fill(20)];
    await context.storage.putObject(key, first);
    const overwrite = await streamed(context, key, 19, () => context.storage.putObject(key, second));
    const deleted = await streamed(context, key, 20, () => context.storage.deleteObject(key));
    const pass = streamPasses(overwrite) && streamPasses(deleted);
    return {
      outcome: pass ? "pass" : "fail",
      facts: { ...streamFacts("overwrite", overwrite), ...streamFacts("delete", deleted) },
    };
  },
};

/**
 * SR3 (observed): whether `fields` trims the size question's answer, by how
 * many keys it names beyond the three asked; never their names. The plan's
 * CI column reads it as not measurable on the emulator.
 */
export const SR3: FirstDeploymentCheck = {
  id: "SR3",
  facts: { trimmed: "boolean", others: "number" },
  async run(context) {
    const key = context.key(0);
    await context.storage.putObject(key, Uint8Array.of(21));
    const { others } = await context.probe.fieldsOf(key);
    return {
      outcome: context.target === "emulator" ? "not-measurable" : "observed",
      facts: { trimmed: others === 0, others },
    };
  },
};

/**
 * SR4 (observed): bytes 100 to 199 of a 1,000-byte object, read pinned to its
 * generation: the status, the numbers its `Content-Range` and
 * `Content-Length` name (left out when none), and whether the bytes are
 * those asked (`same`).
 */
export const SR4: FirstDeploymentCheck = {
  id: "SR4",
  facts: { status: "number", start: "number", end: "number", size: "number", length: "number", same: "boolean" },
  async run(context) {
    const key = context.key(0);
    const object = Uint8Array.from({ length: 1000 }, (_, n) => n % 251);
    await context.storage.putObject(key, object);
    const { generation } = await context.probe.fieldsOf(key);
    const { status, data, range, length } = await context.probe.readPinned(key, generation, { start: 100, end: 199 });
    return {
      outcome: "observed",
      facts: { status, ...range, ...(length === null ? {} : { length }), same: same(data, object.slice(100, 200)) },
    };
  },
};

/** The account the web service runs as (`infra/policy/iam.json`), and so the check job (C-8). */
export const WEB_ACCOUNT = "vtv-web-run";

/**
 * TK1 (S18): the metadata server's token works. On `google` the account the
 * process runs as is asked, then a list under `g1-checks/` is sent with the
 * token: it passes when the list is answered `200`; no token is the line's
 * `STORAGE_CREDENTIAL_UNAVAILABLE`. `account` says whether the email's part
 * before the `@` is `vtv-web-run`, never the email, and does not decide the
 * line (TODO "Open in PT-11a4b"). The emulator is sent no token: there the
 * list alone is sent, the metadata server is not asked, and the line is
 * `not-measurable`.
 */
export const TK1: FirstDeploymentCheck = {
  id: "TK1",
  facts: { status: "number", account: [WEB_ACCOUNT, "other", "unanswered"] },
  async run(context) {
    const google = context.target !== "emulator";
    const is = google ? await context.probe.accountIs(WEB_ACCOUNT) : null;
    // The probe's list returns on a `200` alone; any other answer, or no token, is thrown.
    await context.probe.countUnderRoot();
    if (!google) return { outcome: "not-measurable", facts: { status: 200 } };
    const account = is === null ? "unanswered" : is ? WEB_ACCOUNT : "other";
    return { outcome: "pass", facts: { status: 200, account } };
  },
};

/**
 * TK2 (observed, F6, S17): the seconds left (`expires_in`) on the token the
 * metadata server hands back, and its scopes when their path is answered (`answered`, each of Google's three as a
 * boolean and a count of others), else `not-measurable`. No rule decides the
 * line. No token is the line's `STORAGE_CREDENTIAL_UNAVAILABLE`. On
 * `emulator` nothing is asked and the line is `not-measurable`. The server
 * hands back the token it holds until five minutes of it remain (ADR-0158),
 * and the probe and the views have asked for it before TK2: the number is
 * that token's time left, its full lifetime only when it was just made.
 */
export const TK2: FirstDeploymentCheck = {
  id: "TK2",
  facts: {
    expiresInSeconds: "number",
    scopes: ["answered", "not-measurable"],
    readWrite: "boolean",
    fullControl: "boolean",
    cloudPlatform: "boolean",
    otherScopes: "number",
  },
  async run(context) {
    if (context.target === "emulator") return { outcome: "not-measurable", facts: {} };
    const facts = await context.probe.tokenFacts();
    if (facts === null) return { outcome: "error", facts: { code: "STORAGE_CREDENTIAL_UNAVAILABLE" } };
    const { expiresInSeconds, scopes } = facts;
    if (scopes === null) return { outcome: "observed", facts: { expiresInSeconds, scopes: "not-measurable" } };
    return {
      outcome: "observed",
      facts: {
        expiresInSeconds,
        scopes: "answered",
        readWrite: scopes.includes("devstorage.read_write"),
        fullControl: scopes.includes("devstorage.full_control"),
        cloudPlatform: scopes.includes("cloud-platform"),
        otherScopes: scopes.filter((word) => word === "other").length,
      },
    };
  },
};

/** The resolver's file, read by TK3 alone. */
export const RESOLVER_FILE = "/etc/resolv.conf";

/**
 * What TK3 records of the resolver's file, by resolv.conf(5): how many names
 * its last `search` or `domain` line names, the last `ndots` option (1 when
 * none, capped at 15), and whether a name with two dots, as
 * `metadata.google.internal`, is tried with those names first (`ndots` above
 * 2 and a name to try). Counts and booleans, never a name. `null`: no file.
 * With no `search` or `domain` line the resolver's default, the hostname's
 * domain, is not counted: `searchFirst` false reads "no listed name".
 */
export function resolverFacts(text: string | null) {
  if (text === null) return { file: false };
  let searchDomains = 0;
  let ndots = 1;
  for (const line of text.split("\n")) {
    // A keyword in the first column; a comment begins `#` or `;` there.
    const [keyword, ...rest] = line.split(/[ \t]+/);
    const values = rest.filter((value) => value !== "");
    if (keyword === "search") searchDomains = values.length;
    if (keyword === "domain") searchDomains = Math.min(values.length, 1);
    if (keyword !== "options") continue;
    for (const value of values) {
      const n = /^ndots:([0-9]{1,6})$/.exec(value)?.[1];
      if (n !== undefined) ndots = Math.min(Number(n), 15);
    }
  }
  return { file: true, ndots, searchDomains, searchFirst: ndots > 2 && searchDomains > 0 };
}

/** TK3 (observed): the resolver's search, read from its file, no request sent; a file not read is `file: false`. */
export const TK3: FirstDeploymentCheck = {
  id: "TK3",
  facts: { file: "boolean", ndots: "number", searchDomains: "number", searchFirst: "boolean" },
  async run() {
    const text = await readFile(RESOLVER_FILE, "utf8").catch(() => null);
    return { outcome: "observed", facts: resolverFacts(text) };
  },
};

/**
 * TK4 (B-8): a `401` once a token has ended, and a transfer that outlives
 * its token. Proving either needs a wait as long as a token's life, so it is
 * never run, on any target.
 */
export const TK4: FirstDeploymentCheck = {
  id: "TK4",
  facts: {},
  async run() {
    return { outcome: "not-run", facts: {} };
  },
};

/**
 * CL1: each session the run's probe holds is sent one cancel, and each start
 * whose `Location` the session rule refused is counted as not cancelled
 * (`uncancelled`); then every object listed under this run's prefix is
 * deleted, and the list is asked again. It passes when each cancel was
 * answered as one, no start was refused so, and that list is empty. Objects
 * of other runs are left as they are.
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
  LP1,
  LP2,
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
  RP3,
  RP4,
  RP5,
  RP6,
  RP6b,
  SR1,
  SR2,
  SR3,
  SR4,
  TK1,
  TK2,
  TK3,
  TK4,
  CL1,
];
