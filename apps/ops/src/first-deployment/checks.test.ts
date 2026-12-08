import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES as QUANTUM,
  type GoogleCloudStorageObjectClient,
} from "@app/storage/google-cloud-storage";
import type { ChunkAnswer, CreateOnlyAnswer, ResumableSession } from "@app/storage/google-cloud-storage/probe";
import { BUCKET_PERMISSIONS } from "@app/storage/google-cloud-storage/probe";
import {
  CL1,
  LP1,
  LP2,
  LP3,
  PT1,
  RP1,
  RP1b,
  RP3,
  RP4,
  RP5,
  RP6,
  RP6b,
  SR1,
  SR2,
  SR3,
  SR4,
  STREAMED_BYTES,
  TK1,
  TK2,
  TK3,
  TK4,
  WEB_ACCOUNT,
  WEB_OBJECT_PERMISSIONS,
  WF1,
  WF2,
  WF3,
  resolverFacts,
} from "./checks";
import { allowedFacts } from "./report";
import type { CheckContext, FirstDeploymentCheck } from "./runner";

/**
 * The outcome rules of PT-11a2's to PT-11a4's checks on answers the emulator never gives,
 * each check run on an in-memory store; `first-deployment.gcs.test.ts` holds
 * the answers it does give.
 */

const RUN_PREFIX = "g1-checks/0123456789abcdef/";
type Put = GoogleCloudStorageObjectClient["putObjectIfAbsent"];

interface Over {
  readonly target?: CheckContext["target"];
  /** When the fake store checks an upload's precondition: at its completion, as the emulator, or at its start. */
  readonly checkedAt?: "last" | "start";
  /** Each upload's start, by its order, ends with this code: `STORAGE_UNEXPECTED_ANSWER` a refused `Location`. */
  readonly starts?: ReadonlyArray<string | null>;
  /** The `n`th part sent, counted across uploads from 1, ends with this code. */
  readonly partFails?: readonly [number, string];
  /** The client's cancel fails. */
  readonly cancelFails?: boolean;
  readonly probe?: Partial<CheckContext["probe"]>;
  readonly put?: Put;
  readonly reason?: CreateOnlyAnswer;
  /** The probe's write stores whatever it is answered. */
  readonly overwrites?: boolean;
}

function contextOf(id: string, over: Over = {}) {
  const stored = new Map<string, Uint8Array>();
  const refused = async (): Promise<never> => {
    throw new Error("not used");
  };
  const ifAbsent = async (key: string, data: Uint8Array) => {
    if (stored.has(key)) return { kind: "ALREADY_EXISTS" as const };
    stored.set(key, data);
    return { kind: "CREATED" as const };
  };
  const failure = (code: string) => Object.assign(new Error(code), { code });
  /** Each call to the fake client, in order, by the upload it names. */
  const log: string[] = [];
  const uploads = new Map<string, { key: string; parts: Uint8Array[]; storedAtStart: boolean }>();
  let partsSent = 0;
  const multipart: Pick<
    GoogleCloudStorageObjectClient,
    "createMultipartUpload" | "uploadPart" | "completeMultipartUpload" | "abortMultipartUpload"
  > = {
    createMultipartUpload: async ({ key }) => {
      const uploadId = `u${uploads.size}`;
      log.push(`start ${uploadId}`);
      const code = over.starts?.[uploads.size] ?? null;
      uploads.set(uploadId, { key, parts: [], storedAtStart: stored.has(key) });
      if (code !== null) throw failure(code);
      return { uploadId };
    },
    uploadPart: async ({ uploadId, partNumber, body, checksumSha256Base64 }) => {
      const upload = uploads.get(uploadId);
      log.push(`part ${uploadId} ${partNumber}`);
      // As the adapter: the part before this one is sent now, a whole number of 256 KiB, its sum checked.
      const held = upload?.parts.at(-1);
      if (held !== undefined && held.byteLength % QUANTUM !== 0) throw failure("STORAGE_PART_REFUSED");
      if (createHash("sha256").update(body).digest("base64") !== checksumSha256Base64) throw failure("SUM");
      if (over.partFails?.[0] === (partsSent += 1)) throw failure(over.partFails[1]);
      upload?.parts.push(body);
      return { etag: `"${partNumber}"` };
    },
    completeMultipartUpload: async ({ uploadId, parts, ifNoneMatch }) => {
      const upload = uploads.get(uploadId);
      log.push(`complete ${uploadId}`);
      if (upload === undefined || ifNoneMatch !== "*" || parts.length !== upload.parts.length) throw failure("BAD");
      if (over.checkedAt === "start" ? upload.storedAtStart : stored.has(upload.key)) {
        throw failure("STORAGE_PRECONDITION_FAILED");
      }
      stored.set(upload.key, new Uint8Array(Buffer.concat(upload.parts)));
    },
    abortMultipartUpload: async ({ uploadId }) => {
      log.push(`cancel ${uploadId}`);
      if (over.cancelFails === true) throw failure("STORAGE_UNAVAILABLE");
    },
  };
  const context: CheckContext = {
    target: over.target ?? "emulator",
    bucket: "vtavision-unit",
    key: (n) => `${RUN_PREFIX}${id}/${n}`,
    storage: {
      putObject: async (key, data) => void stored.set(key, data),
      putObjectIfAbsent: ifAbsent,
      getObject: async (key) => stored.get(key) ?? null,
      readObject: refused,
      deleteObject: async (key) => void stored.delete(key),
      exists: async (key) => stored.has(key),
    },
    objectClient: {
      getObject: refused,
      putObjectIfAbsent: over.put ?? refused,
      ...multipart,
    },
    probe: {
      reasonOf412: async (key, data) => {
        if (over.reason?.status === 200 || over.overwrites === true) stored.set(key, data);
        return over.reason ?? { status: 412, reason: "conditionNotMet" };
      },
      countUnderRoot: async () => stored.size,
      runKeys: async () => {
        log.push("list");
        return [...stored.keys()].filter((key) => key.startsWith(RUN_PREFIX));
      },
      cancelOpenSessions: async () => {
        log.push("cancel sessions");
        return { cancelled: 0, uncancelled: 0 };
      },
      putWithWrongMd5: refused,
      whenRefused: refused,
      testPermissions: refused,
      bucketMetadata: refused,
      fieldsOf: refused,
      readPinned: refused,
      startResumable: refused,
      sendChunk: refused,
      sendLastWithWrongMd5: refused,
      queryStatus: refused,
      cancel: refused,
      tokenFacts: refused,
      accountIs: refused,
      ...over.probe,
    },
  };
  return { context, stored, log };
}

async function resultOf(check: FirstDeploymentCheck, context: CheckContext) {
  const result = await check.run(context);
  // Every fact a failing line carries is one its check declares.
  expect(allowedFacts(check.facts, result.facts)).toEqual(result.facts);
  return result;
}

describe("PT1", () => {
  it("fails a second write that stores, or a refusal for another reason, and keeps the reason", async () => {
    const stored = await resultOf(PT1, contextOf("PT1", { reason: { status: 200, reason: null } }).context);
    expect(stored).toEqual({
      outcome: "fail",
      facts: { first: "CREATED", second: 200, reason: "none", kept: "second" },
    });
    const other = await resultOf(PT1, contextOf("PT1", { reason: { status: 412, reason: "other" } }).context);
    expect(other).toEqual({
      outcome: "fail",
      facts: { first: "CREATED", second: 412, reason: "other", kept: "first" },
    });
    const changed = await resultOf(PT1, contextOf("PT1", { overwrites: true }).context);
    expect(changed).toEqual({
      outcome: "fail",
      facts: { first: "CREATED", second: 412, reason: "conditionNotMet", kept: "second" },
    });
    // An organization policy's refusal is `fail`, its reason on the line (TODO "Open in PT-11a2").
    const policy = { status: 412, reason: "orgPolicyConstraintFailed" } as const;
    expect(await resultOf(PT1, contextOf("PT1", { reason: policy }).context)).toEqual({
      outcome: "fail",
      facts: { first: "CREATED", second: 412, reason: "orgPolicyConstraintFailed", kept: "first" },
    });
  });

  it("fails when its first write finds the key already stored", async () => {
    const { context, stored } = contextOf("PT1");
    stored.set(context.key(0), Uint8Array.of(1, 1, 1));
    expect(await resultOf(PT1, context)).toEqual({
      outcome: "fail",
      facts: { first: "ALREADY_EXISTS", second: 412, reason: "conditionNotMet", kept: "first" },
    });
  });
});

describe("WF1", () => {
  /**
   * A writer for each call in turn: its answer, `UNSTORED` a `CREATED` that
   * stores nothing, or its code. Each call goes on only once all eight were
   * made; a write awaited before the next is called ends `NOT_RACED`.
   */
  function writers(endings: ReadonlyArray<"CREATED" | "ALREADY_EXISTS" | string>) {
    const folders = new Set<string>();
    let call = 0;
    const holder: { stored?: Map<string, Uint8Array> } = {};
    const put: Put = async (input) => {
      folders.add(dirname(input.localPath));
      const ending = endings[call++] ?? "other";
      await Promise.resolve();
      if (call !== 8) throw Object.assign(new Error("awaited early"), { code: "NOT_RACED" });
      if (ending === "CREATED") holder.stored?.set(input.key, new Uint8Array(readFileSync(input.localPath)));
      if (ending === "CREATED" || ending === "ALREADY_EXISTS") return { kind: ending };
      if (ending === "UNSTORED") return { kind: "CREATED" };
      throw Object.assign(new Error("ended"), { code: ending });
    };
    const { context, stored } = contextOf("WF1", { put });
    holder.stored = stored;
    return { context, folders };
  }

  it("passes when losers end with a transport code (F22), and deletes its files", async () => {
    const ended = ["ECONNRESET", "EPIPE", "EAI_AGAIN", "ALREADY_EXISTS", "ALREADY_EXISTS"];
    const { context, folders } = writers(["ALREADY_EXISTS", "CREATED", "ALREADY_EXISTS", ...ended]);
    expect(await resultOf(WF1, context)).toEqual({
      outcome: "pass",
      facts: { created: 1, existing: 4, transport: 3, other: 0, kept: "winner" },
    });
    expect([folders.size, [...folders].some((folder) => existsSync(folder))]).toEqual([1, false]);
  });

  it("fails two stored writes, a loser refused otherwise, no write stored, or other bytes kept", async () => {
    const rest = Array.from({ length: 6 }, () => "ALREADY_EXISTS");
    for (const [endings, facts] of [
      [["CREATED", "CREATED", ...rest], { created: 2, existing: 6, transport: 0, other: 0, kept: "loser" }],
      [["CREATED", "STORAGE_FORBIDDEN", ...rest], { created: 1, existing: 6, transport: 0, other: 1, kept: "winner" }],
      [["ECONNRESET", "ALREADY_EXISTS", ...rest], { created: 0, existing: 7, transport: 1, other: 0, kept: "absent" }],
      [["UNSTORED", "ALREADY_EXISTS", ...rest], { created: 1, existing: 7, transport: 0, other: 0, kept: "absent" }],
    ] as const) {
      expect(await resultOf(WF1, writers(endings).context)).toEqual({ outcome: "fail", facts });
    }
  });
});

describe("LP3 and CL1", () => {
  it("fails a missing key read as stored, and a run's key left after the deletes", async () => {
    const lp3 = contextOf("LP3");
    lp3.stored.set(lp3.context.key(0), Uint8Array.of(1));
    expect(await resultOf(LP3, lp3.context)).toEqual({ outcome: "fail", facts: { absent: false } });
    const cl1 = contextOf("CL1");
    cl1.stored.set(cl1.context.key(0), Uint8Array.of(1));
    const kept = { ...cl1.context, storage: { ...cl1.context.storage, deleteObject: async () => undefined } };
    expect(await resultOf(CL1, kept)).toEqual({
      outcome: "fail",
      facts: { cancelled: 0, uncancelled: 0, deleted: 1, left: 1 },
    });
  });
});

describe("RP1 and RP1b", () => {
  it("pass through the client in F2's order, each first part sent before either completes", async () => {
    const rp1 = contextOf("RP1");
    expect(await resultOf(RP1, rp1.context)).toEqual({
      outcome: "pass",
      facts: { location: true, bLast: "stored", aLast: "lost", kept: "b", cancelled: 1, uncancelled: 0 },
    });
    // A1, A2, B1, B2, B completed, then A; A, refused, is sent the client's cancel and B, stored, none.
    expect(rp1.log).toEqual([
      "start u0",
      "part u0 1",
      "part u0 2",
      "start u1",
      "part u1 1",
      "part u1 2",
      "complete u1",
      "complete u0",
      "cancel u0",
    ]);
    const rp1b = contextOf("RP1b");
    expect(await resultOf(RP1b, rp1b.context)).toEqual({
      outcome: "pass",
      facts: { location: true, written: "CREATED", aLast: "lost", kept: "write", cancelled: 1, uncancelled: 0 },
    });
    expect(rp1b.log).toEqual(["start u0", "part u0 1", "part u0 2", "complete u0", "cancel u0"]);
  });

  it("fail when the precondition is checked at the start alone, and A's bytes replace what was stored", async () => {
    const rp1 = await resultOf(RP1, contextOf("RP1", { checkedAt: "start" }).context);
    expect(rp1).toEqual({
      outcome: "fail",
      facts: { location: true, bLast: "stored", aLast: "stored", kept: "a", cancelled: 0, uncancelled: 0 },
    });
    const rp1b = await resultOf(RP1b, contextOf("RP1b", { checkedAt: "start" }).context);
    expect(rp1b).toEqual({
      outcome: "fail",
      facts: { location: true, written: "CREATED", aLast: "stored", kept: "a", cancelled: 0, uncancelled: 0 },
    });
  });

  it("fail a start whose `Location` the session rule refuses, cancelling the upload already held", async () => {
    const refused = "STORAGE_UNEXPECTED_ANSWER";
    for (const check of [RP1, RP1b]) {
      const first = contextOf(check.id, { starts: [refused] });
      expect(await resultOf(check, first.context)).toEqual({ outcome: "fail", facts: { location: false } });
      expect(first.log).toEqual(["start u0"]);
    }
    const second = contextOf("RP1", { starts: [null, refused] });
    expect(await resultOf(RP1, second.context)).toEqual({
      outcome: "fail",
      facts: { location: false, cancelled: 1, uncancelled: 0 },
    });
    expect(second.log).toEqual(["start u0", "part u0 1", "part u0 2", "start u1", "cancel u0"]);
    // Any other failure of a start is the line's error.
    await expect(RP1.run(contextOf("RP1", { starts: ["STORAGE_FORBIDDEN"] }).context)).rejects.toThrow();
  });

  it("end in error when a part is not kept whole, every upload held cancelled", async () => {
    // The client fails the upload on a 308 that kept fewer bytes than it sent: B's first part, sent with B2.
    const { context, log } = contextOf("RP1", { partFails: [4, "STORAGE_UNEXPECTED_ANSWER"] });
    await expect(RP1.run(context)).rejects.toMatchObject({ code: "STORAGE_UNEXPECTED_ANSWER" });
    expect(log.slice(-2)).toEqual(["cancel u0", "cancel u1"]);
    const rp1b = contextOf("RP1b", { partFails: [2, "STORAGE_UNEXPECTED_ANSWER"] });
    await expect(RP1b.run(rp1b.context)).rejects.toMatchObject({ code: "STORAGE_UNEXPECTED_ANSWER" });
    expect(rp1b.log.at(-1)).toBe("cancel u0");
  });

  it("record a cancel the client fails without reading it as a failure (RP6b's question)", async () => {
    expect(await resultOf(RP1, contextOf("RP1", { cancelFails: true }).context)).toEqual({
      outcome: "pass",
      facts: { location: true, bLast: "stored", aLast: "lost", kept: "b", cancelled: 0, uncancelled: 1 },
    });
  });

  it("fail other bytes read back, or B refused, every other step answered as for a pass", async () => {
    for (const check of [RP1, RP1b]) {
      const { context } = contextOf(check.id);
      const other = { ...context, storage: { ...context.storage, getObject: async () => Uint8Array.of(0) } };
      expect(await resultOf(check, other)).toMatchObject({ outcome: "fail", facts: { aLast: "lost", kept: "other" } });
    }
    const { context, stored } = contextOf("RP1");
    const put = context.objectClient.uploadPart;
    // Something is stored at the key once B's last part is taken, so both are refused.
    context.objectClient.uploadPart = async (input) => {
      if (input.uploadId === "u1" && input.partNumber === 2) stored.set(input.key, Uint8Array.of(9));
      return put(input);
    };
    expect(await resultOf(RP1, context)).toEqual({
      outcome: "fail",
      facts: { location: true, bLast: "lost", aLast: "lost", kept: "other", cancelled: 2, uncancelled: 0 },
    });
  });

  it("fail A stored, or B refused, though B's bytes are read back", async () => {
    const lost = Object.assign(new Error("lost"), { code: "STORAGE_PRECONDITION_FAILED" });
    const bytes = new Uint8Array(Buffer.concat([new Uint8Array(QUANTUM).fill(3), new Uint8Array(QUANTUM).fill(4)]));
    for (const [completion, facts] of [
      // A's completion answered as stored, the store keeping B's bytes.
      ["a stored", { bLast: "stored", aLast: "stored", cancelled: 0 }],
      // Both refused, the read answered with B's bytes.
      ["both lost", { bLast: "lost", aLast: "lost", cancelled: 2 }],
    ] as const) {
      const { context } = contextOf("RP1");
      const complete = context.objectClient.completeMultipartUpload;
      context.objectClient.completeMultipartUpload = async (input) => {
        if (completion === "both lost") throw lost;
        if (input.uploadId !== "u0") await complete(input);
      };
      const read = { ...context.storage, getObject: async () => bytes };
      expect(await resultOf(RP1, { ...context, storage: read })).toEqual({
        outcome: "fail",
        facts: { location: true, kept: "b", uncancelled: 0, ...facts },
      });
    }
  });

  it("RP1b fails a write that finds the key stored", async () => {
    const { context, stored } = contextOf("RP1b");
    stored.set(context.key(0), Uint8Array.of(7, 7));
    expect(await resultOf(RP1b, context)).toEqual({
      outcome: "fail",
      facts: { location: true, written: "ALREADY_EXISTS", aLast: "lost", kept: "write", cancelled: 1, uncancelled: 0 },
    });
  });
});

describe("WF2 and WF3", () => {
  it("WF2 is not measurable on the emulator, and on Google passes a 400 that stores nothing", async () => {
    for (const [target, status, stores, outcome] of [
      ["emulator", 400, false, "not-measurable"],
      ["emulator", 200, true, "not-measurable"],
      ["google", 400, false, "pass"],
      ["google", 200, true, "fail"],
      ["google", 400, true, "fail"],
      ["google", 404, false, "fail"],
      ["google", 412, false, "fail"],
    ] as const) {
      const { context, stored } = contextOf("WF2", { target });
      context.probe.putWithWrongMd5 = async (key) => {
        if (stores) stored.set(key, Uint8Array.of(1));
        return { status };
      };
      expect(await resultOf(WF2, context)).toEqual({ outcome, facts: { status, stored: stores } });
    }
  });

  it("WF3 reads an answer before the whole body as early, and a transport ending as unknown", async () => {
    for (const target of ["emulator", "google"] as const) {
      for (const [answer, facts] of [
        [{ status: 412, whole: false }, { status: 412, early: "true" }],
        [{ status: 412, whole: true }, { status: 412, early: "false" }],
        [{ code: "ECONNRESET" }, { early: "unknown" }],
        [{ code: "EPIPE" }, { early: "unknown" }],
      ] as const) {
        const { context, stored } = contextOf("WF3", { target });
        context.probe.whenRefused = async (key) => {
          // The probe's write goes to the key the check stored first.
          expect(stored.get(key)).toEqual(Uint8Array.of(6));
          if ("code" in answer) throw Object.assign(new Error("reset"), answer);
          return answer;
        };
        expect(await resultOf(WF3, context)).toEqual({ outcome: "observed", facts });
        expect(stored.get(context.key(0))).toEqual(Uint8Array.of(6));
      }
    }
    for (const failure of [new Error("other"), Object.assign(new Error("refused"), { code: "STORAGE_FORBIDDEN" })]) {
      const refused = contextOf("WF3", { probe: { whenRefused: async () => Promise.reject(failure) } });
      await expect(WF3.run(refused.context)).rejects.toBe(failure);
    }
  });
});

describe("CL1's cancels", () => {
  it("fails when a session's cancel is not answered as one", async () => {
    const cancelOpenSessions = async () => ({ cancelled: 2, uncancelled: 1 });
    expect(await resultOf(CL1, contextOf("CL1", { probe: { cancelOpenSessions } }).context)).toEqual({
      outcome: "fail",
      facts: { cancelled: 2, uncancelled: 1, deleted: 0, left: 0 },
    });
  });

  it("cancels the probe's sessions before it lists and deletes the run's keys", async () => {
    const { context, stored, log } = contextOf("CL1");
    stored.set(context.key(0), Uint8Array.of(1));
    expect(await resultOf(CL1, context)).toEqual({
      outcome: "pass",
      facts: { cancelled: 0, uncancelled: 0, deleted: 1, left: 0 },
    });
    expect(log).toEqual(["cancel sessions", "list", "list"]);
  });
});

describe("RP3 to RP6b, on a session of the probe's", () => {
  interface Steps {
    /** Each chunk's status in turn; a `308` keeps the chunk whole, a `200` stores it. */
    readonly chunks?: readonly number[];
    readonly wrong?: number;
    readonly query?: ChunkAnswer;
    readonly cancel?: number;
    /** A start answered `412`, or `200` with a `Location` the session rule refused. */
    readonly start?: "412" | "elsewhere";
  }

  /** The check's context with a probe that answers each step from `steps` and logs it. */
  function onSession(id: string, steps: Steps, target: CheckContext["target"] = "google") {
    const ref: { stored?: Map<string, Uint8Array> } = {};
    const session = Object.freeze(Object.create(null) as ResumableSession);
    const chunks = [...(steps.chunks ?? [])];
    const log: string[] = [];
    let at = "";
    const held = (handle: ResumableSession) => expect(handle).toBe(session);
    const answer = (status: number, data: Uint8Array): ChunkAnswer => {
      if (status === 200) ref.stored?.set(at, data);
      return { status, kept: status === 308 ? data.byteLength : null };
    };
    const probe: Partial<CheckContext["probe"]> = {
      startResumable: async (key) => {
        log.push("start");
        at = key;
        if (steps.start === undefined) return { status: 200, location: true, session };
        return { status: steps.start === "412" ? 412 : 200, location: false, session: null };
      },
      sendChunk: async (handle, data, last) => {
        held(handle);
        log.push(`${last ? "last" : "chunk"} ${data.byteLength}`);
        return answer(chunks.shift() ?? 500, data);
      },
      sendLastWithWrongMd5: async (handle, data) => {
        held(handle);
        log.push(`wrong ${data.byteLength}`);
        return answer(steps.wrong ?? 400, data);
      },
      queryStatus: async (handle) => {
        held(handle);
        log.push("query");
        return steps.query ?? { status: 308, kept: QUANTUM };
      },
      cancel: async (handle) => {
        held(handle);
        log.push("cancel");
        return { status: steps.cancel ?? 499 };
      },
    };
    const built = contextOf(id, { target, probe });
    ref.stored = built.stored;
    return { ...built, log };
  }

  it("rule on Google's answers, and on the emulator RP3 to RP6 are not measurable and RP6b observed", async () => {
    const rp3 = onSession("RP3", {});
    expect(await resultOf(RP3, rp3.context)).toEqual({
      outcome: "pass",
      facts: { location: true, last: 400, stored: false },
    });
    expect(rp3.log).toEqual(["start", `wrong ${QUANTUM}`]);
    const rp4 = onSession("RP4", { chunks: [308] });
    expect(await resultOf(RP4, rp4.context)).toEqual({
      outcome: "observed",
      facts: { location: true, status: 308, range: true, kept: QUANTUM, stored: false },
    });
    expect(rp4.log).toEqual(["start", `chunk ${QUANTUM}`, "query"]);
    const rp5 = onSession("RP5", { chunks: [400] });
    expect(await resultOf(RP5, rp5.context)).toEqual({ outcome: "observed", facts: { location: true, status: 400 } });
    expect(rp5.log).toEqual(["start", "chunk 1000"]);
    const rp6 = onSession("RP6", { chunks: [308, 404] });
    expect(await resultOf(RP6, rp6.context)).toEqual({
      outcome: "pass",
      facts: { location: true, cancel: 499, later: 404, stored: false },
    });
    expect(rp6.log).toEqual(["start", `chunk ${QUANTUM}`, "cancel", `last ${QUANTUM}`]);
    const rp6b = onSession("RP6b", { chunks: [308, 412], cancel: 404 });
    expect(await resultOf(RP6b, rp6b.context)).toEqual({
      outcome: "observed",
      facts: { location: true, written: "CREATED", last: 412, cancel: 404 },
    });
    expect(rp6b.log).toEqual(["start", `chunk ${QUANTUM}`, `last ${QUANTUM}`, "cancel"]);
    expect(rp6b.stored.get(rp6b.context.key(0))).toEqual(Uint8Array.of(15));
    for (const check of [RP3, RP4, RP5, RP6]) {
      const read = await resultOf(check, onSession(check.id, { chunks: [308, 404] }, "emulator").context);
      expect(read.outcome).toBe("not-measurable");
    }
    const observed = await resultOf(RP6b, onSession("RP6b", { chunks: [308, 412] }, "emulator").context);
    expect(observed.outcome).toBe("observed");
  });

  it("fail a wrong MD5 stored or not refused 400, and a cancel that leaves the session able to store", async () => {
    for (const [wrong, stored] of [[200, true], [403, false], [412, false]] as const) {
      expect(await resultOf(RP3, onSession("RP3", { wrong }).context)).toEqual({
        outcome: "fail",
        facts: { location: true, last: wrong, stored },
      });
    }
    for (const [steps, facts] of [
      [{ chunks: [308, 200] }, { cancel: 499, later: 200, stored: true }],
      [{ chunks: [308, 404], cancel: 404 }, { cancel: 404, later: 404, stored: false }],
      [{ chunks: [308, 308] }, { cancel: 499, later: 308, stored: false }],
      [{ chunks: [308, 500] }, { cancel: 499, later: 500, stored: false }],
    ] as const) {
      expect(await resultOf(RP6, onSession("RP6", steps).context)).toEqual({
        outcome: "fail",
        facts: { location: true, ...facts },
      });
    }
    // Refused 400, but something is stored at the key.
    const rp3 = onSession("RP3", {});
    rp3.stored.set(rp3.context.key(0), Uint8Array.of(1));
    expect(await resultOf(RP3, rp3.context)).toEqual({
      outcome: "fail",
      facts: { location: true, last: 400, stored: true },
    });
    const kept = onSession("RP6", { chunks: [308, 404] });
    kept.stored.set(kept.context.key(0), Uint8Array.of(1));
    expect(await resultOf(RP6, kept.context)).toMatchObject({ outcome: "fail", facts: { stored: true } });
  });

  it("fail a start that opens no session, and RP6b sends no cancel after a last chunk not refused 412", async () => {
    for (const check of [RP3, RP4, RP5, RP6, RP6b]) {
      for (const [start, status] of [["412", 412], ["elsewhere", 200]] as const) {
        const { context, log } = onSession(check.id, { start }, "emulator");
        expect(await resultOf(check, context)).toEqual({ outcome: "fail", facts: { start: status, location: false } });
        expect(log).toEqual(["start"]);
      }
    }
    const rp6b = onSession("RP6b", { chunks: [308, 200] });
    expect(await resultOf(RP6b, rp6b.context)).toEqual({
      outcome: "observed",
      facts: { location: true, written: "CREATED", last: 200 },
    });
    expect(rp6b.log).toEqual(["start", `chunk ${QUANTUM}`, `last ${QUANTUM}`]);
    const absent = onSession("RP4", { chunks: [308], query: { status: 200, kept: null } });
    expect(await resultOf(RP4, absent.context)).toEqual({
      outcome: "observed",
      facts: { location: true, status: 200, range: false, stored: false },
    });
  });
});

describe("LP1 and LP2 (PT-11a4)", () => {
  it("LP1's four are `vtvWebObjects` of `infra/policy/iam.json`, each in the list it asks", () => {
    const iam = JSON.parse(readFileSync(new URL("../../../../infra/policy/iam.json", import.meta.url), "utf8")) as {
      readonly roles: { readonly vtvWebObjects: readonly string[] };
    };
    expect(WEB_OBJECT_PERMISSIONS).toEqual(iam.roles.vtvWebObjects);
    const asked: readonly string[] = BUCKET_PERMISSIONS;
    expect(WEB_OBJECT_PERMISSIONS.every((name) => asked.includes(name))).toBe(true);
  });

  it("LP1 passes the four held and nothing else on Google, and is not measurable on the emulator", async () => {
    const four = [...WEB_OBJECT_PERMISSIONS] as typeof BUCKET_PERMISSIONS[number][];
    for (const [target, status, held, outcome, counts] of [
      ["google", 200, four, "pass", { held: 4, missing: 0, surplus: 0 }],
      ["google", 200, [...four, "storage.objects.restore"], "fail", { held: 5, missing: 0, surplus: 1 }],
      ["google", 200, four.slice(1), "fail", { held: 3, missing: 1, surplus: 0 }],
      ["google", 404, null, "fail", {}],
      ["emulator", 404, null, "not-measurable", {}],
      ["emulator", 200, four, "not-measurable", { held: 4, missing: 0, surplus: 0 }],
    ] as const) {
      const probe = { testPermissions: async () => ({ status, held }) };
      expect(await resultOf(LP1, contextOf("LP1", { target, probe }).context)).toEqual({
        outcome,
        facts: { status, asked: 64, ...counts },
      });
    }
  });

  it("LP2 passes a 403 read as STORAGE_FORBIDDEN on Google, any reason; not measurable on the emulator", async () => {
    for (const [target, status, code, reason, outcome] of [
      ["google", 403, "STORAGE_FORBIDDEN", "insufficientPermissions", "pass"],
      ["google", 403, "STORAGE_FORBIDDEN", "other", "pass"],
      ["google", 401, "STORAGE_FORBIDDEN", "other", "fail"],
      ["google", 404, "STORAGE_REFUSED", "other", "fail"],
      ["google", 200, null, null, "fail"],
      ["emulator", 200, null, null, "not-measurable"],
    ] as const) {
      const probe = { bucketMetadata: async () => ({ status, code, reason }) };
      expect(await resultOf(LP2, contextOf("LP2", { target, probe }).context)).toEqual({
        outcome,
        facts: { status, code: code ?? "none", reason: reason ?? "none" },
      });
    }
  });
});

describe("SR1 to SR4 (PT-11a4)", () => {
  it("SR1 passes a 404 or the old bytes, read pinned to the generation the first write had", async () => {
    for (const [status, read, outcome] of [
      [404, "absent", "pass"],
      [200, "old", "pass"],
      [200, "new", "fail"],
      [200, "absent", "fail"],
      [404, "old", "fail"],
      [410, "absent", "fail"],
    ] as const) {
      const { context, stored } = contextOf("SR1");
      const steps: string[] = [];
      context.probe.fieldsOf = async (key) => {
        steps.push(`fields ${stored.get(key)?.join(",")}`);
        return { size: 3, generation: "41", others: 0 };
      };
      context.probe.readPinned = async (key, generation, range) => {
        steps.push(`read ${generation} ${range} ${stored.get(key)?.join(",")}`);
        const data = { absent: null, old: Uint8Array.of(17, 17, 17), new: Uint8Array.of(18, 18, 18) }[read];
        return { status, data, range: null, length: null };
      };
      expect(await resultOf(SR1, context)).toEqual({ outcome, facts: { status, read } });
      expect(steps).toEqual(["fields 17,17,17", "read 41 null 18,18,18"]);
    }
  });

  const unexpected = Object.assign(new Error("cut"), { code: "STORAGE_UNEXPECTED_ANSWER" });

  /** A read of the key as it is stored when asked, in chunks of `chunk` bytes, ending as `end` says. */
  function streaming(
    stored: Map<string, Uint8Array>,
    chunk: number,
    end: "done" | "cut" | "short" = "done",
    cut: unknown = unexpected,
  ) {
    return async (key: string) => {
      const bytes = stored.get(key);
      if (bytes === undefined) return { kind: "ABSENT" as const };
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (at > 0 && end !== "done") {
            if (end === "cut") controller.error(cut);
            else controller.close();
            return;
          }
          if (at >= bytes.byteLength) return void controller.close();
          controller.enqueue(bytes.slice(at, at + chunk));
          at += chunk;
        },
      });
      return { kind: "READ" as const, size: bytes.byteLength, start: 0, length: bytes.byteLength, body };
    };
  }

  it("SR2 passes old bytes in full or cut with a code, after the overwrite and the delete", async () => {
    // Two such objects keep the run under Q1's 24 MiB, WF3's 8 MiB counted (`docs/migration-notes.md`).
    expect(STREAMED_BYTES).toBe(6 * 1024 * 1024);
    const chunk = STREAMED_BYTES / 4;
    for (const [end, read] of [["done", "whole"], ["cut", "cut"]] as const) {
      const { context, stored } = contextOf("SR2");
      context.storage.readObject = streaming(stored, chunk, end);
      const cut = "STORAGE_UNEXPECTED_ANSWER";
      const code = end === "cut" ? { overwriteCode: cut, deleteCode: cut } : {};
      expect(await resultOf(SR2, context)).toEqual({
        outcome: "pass",
        facts: { overwrite: read, overwriteAt: chunk, delete: read, deleteAt: chunk, ...code },
      });
      expect(stored.has(context.key(0))).toBe(false);
    }
  });

  it("SR2 fails a new byte, a clean end short of the size, or no read", async () => {
    const chunk = STREAMED_BYTES / 4;
    const short = contextOf("SR2");
    short.context.storage.readObject = streaming(short.stored, chunk, "short");
    expect(await resultOf(SR2, short.context)).toEqual({
      outcome: "fail",
      facts: { overwrite: "short", overwriteAt: chunk, delete: "short", deleteAt: chunk },
    });
    // A read that serves what is stored when each chunk is pulled: the overwrite's bytes, then none.
    const live = contextOf("SR2");
    const key = live.context.key(0);
    live.context.storage.readObject = async () => {
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          const now = live.stored.get(key);
          if (now === undefined || at >= STREAMED_BYTES) return void controller.close();
          controller.enqueue(now.slice(at, at + chunk));
          at += chunk;
        },
      });
      return { kind: "READ", size: STREAMED_BYTES, start: 0, length: STREAMED_BYTES, body };
    };
    expect(await resultOf(SR2, live.context)).toEqual({
      outcome: "fail",
      facts: { overwrite: "new", overwriteAt: chunk, delete: "short", deleteAt: chunk },
    });
    const gone = contextOf("SR2");
    gone.context.storage.readObject = async () => ({ kind: "ABSENT" });
    expect(await resultOf(SR2, gone.context)).toEqual({
      outcome: "fail",
      facts: { overwrite: "unread", delete: "unread" },
    });
  });

  it("SR2 ends in error when the read fails before the change is made", async () => {
    const { context } = contextOf("SR2");
    let changed = false;
    context.storage.putObject = async (_key, data) => {
      if (data.byteLength === STREAMED_BYTES && data[0] === 20) changed = true;
    };
    const failure = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    context.storage.readObject = async () => ({
      kind: "READ",
      size: STREAMED_BYTES,
      start: 0,
      length: STREAMED_BYTES,
      body: new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(failure) }),
    });
    await expect(SR2.run(context)).rejects.toBe(failure);
    expect(changed).toBe(false);
  });

  it("SR2 fails a read cut with a code the adapter does not name, and passes a transport code", async () => {
    const chunk = STREAMED_BYTES / 4;
    for (const [cut, code, outcome] of [
      [new TypeError("boom"), "other", "fail"],
      [Object.assign(new Error("internal"), { code: "INTERNAL_ERROR" }), "INTERNAL_ERROR", "fail"],
      [Object.assign(new Error("setting"), { code: "CONFIGURATION_ERROR" }), "CONFIGURATION_ERROR", "fail"],
      [Object.assign(new Error("facts"), { code: "FACTS_REFUSED" }), "FACTS_REFUSED", "fail"],
      [Object.assign(new Error("reset"), { code: "ECONNRESET" }), "ECONNRESET", "pass"],
    ] as const) {
      const { context, stored } = contextOf("SR2");
      context.storage.readObject = streaming(stored, chunk, "cut", cut);
      const facts = { overwrite: "cut", overwriteAt: chunk, overwriteCode: code };
      expect(await resultOf(SR2, context)).toEqual({
        outcome,
        facts: { ...facts, delete: "cut", deleteAt: chunk, deleteCode: code },
      });
    }
  });

  it("SR2 ends in error when its overwrite or its delete fails, never as a cut", async () => {
    const failure = Object.assign(new Error("refused"), { code: "STORAGE_FORBIDDEN" });
    for (const step of ["overwrite", "delete"] as const) {
      const { context, stored } = contextOf("SR2");
      context.storage.readObject = streaming(stored, STREAMED_BYTES / 4);
      const put = context.storage.putObject;
      context.storage.putObject = async (key, data) => {
        if (step === "overwrite" && data[0] === 20) throw failure;
        return put(key, data);
      };
      context.storage.deleteObject = async () => {
        throw failure;
      };
      await expect(SR2.run(context)).rejects.toBe(failure);
      expect(stored.get(context.key(0))?.[0]).toBe(step === "overwrite" ? 19 : 20);
    }
  });

  it("SR3 counts the keys beyond those asked, observed on Google and not measurable on the emulator", async () => {
    for (const [target, others, outcome] of [
      ["google", 0, "observed"],
      ["google", 2, "observed"],
      ["emulator", 15, "not-measurable"],
    ] as const) {
      const { context, stored } = contextOf("SR3", { target });
      context.probe.fieldsOf = async (key) => {
        expect(stored.get(key)).toEqual(Uint8Array.of(21));
        return { size: 1, generation: "7", others };
      };
      expect(await resultOf(SR3, context)).toEqual({ outcome, facts: { trimmed: others === 0, others } });
    }
  });

  it("SR4 reads bytes 100 to 199 pinned to the generation, and prints what the answer named", async () => {
    const answers = [
      { status: 206, range: { start: 100, end: 199, size: 1000 }, length: 100, slice: true },
      { status: 200, range: null, length: null, slice: false },
    ] as const;
    for (const { status, range, length, slice } of answers) {
      const { context, stored } = contextOf("SR4");
      context.probe.fieldsOf = async () => ({ size: 1000, generation: "9", others: 0 });
      context.probe.readPinned = async (key, generation, asked) => {
        expect([generation, asked]).toEqual(["9", { start: 100, end: 199 }]);
        const all = stored.get(key) ?? new Uint8Array();
        return { status, data: slice ? all.slice(100, 200) : all, range, length };
      };
      expect(await resultOf(SR4, context)).toEqual({
        outcome: "observed",
        facts: { status, ...range, ...(length === null ? {} : { length }), same: slice },
      });
    }
  });
});

describe("TK1 to TK4 (PT-11a4b)", () => {
  it("TK1 passes a list sent with the token, the account a word; on the emulator no account is asked", async () => {
    for (const [target, is, outcome, facts] of [
      ["google", true, "pass", { status: 200, account: "vtv-web-run" }],
      ["google", false, "pass", { status: 200, account: "other" }],
      ["google", null, "pass", { status: 200, account: "unanswered" }],
      ["emulator", true, "not-measurable", { status: 200 }],
    ] as const) {
      const asked: string[] = [];
      const probe = {
        accountIs: async (name: string) => (asked.push(`account ${name}`), is),
        countUnderRoot: async () => (asked.push("list"), 0),
      };
      expect(await resultOf(TK1, contextOf("TK1", { target, probe }).context)).toEqual({ outcome, facts });
      expect(asked).toEqual(target === "google" ? [`account ${WEB_ACCOUNT}`, "list"] : ["list"]);
    }
    const iam = readFileSync(new URL("../../../../infra/policy/iam.json", import.meta.url), "utf8");
    expect(iam).toContain(`"${WEB_ACCOUNT}"`);
    // No token: the list's own error, which the runner prints as the line's code.
    const failure = Object.assign(new Error("no token"), { code: "STORAGE_CREDENTIAL_UNAVAILABLE" });
    const probe = { accountIs: async () => null, countUnderRoot: () => Promise.reject(failure) };
    await expect(TK1.run(contextOf("TK1", { target: "google", probe }).context)).rejects.toBe(failure);
  });

  it("TK2 observes the time left and the scopes as words, with no rule, and asks nothing on the emulator", async () => {
    const answered = { scopes: "answered", fullControl: false };
    for (const [scopes, facts] of [
      [["devstorage.read_write"], { ...answered, readWrite: true, cloudPlatform: false, otherScopes: 0 }],
      [["cloud-platform", "other", "other"], { ...answered, readWrite: false, cloudPlatform: true, otherScopes: 2 }],
      [[], { ...answered, readWrite: false, cloudPlatform: false, otherScopes: 0 }],
      [null, { scopes: "not-measurable" }],
    ] as const) {
      const probe = { tokenFacts: async () => ({ expiresInSeconds: 120, scopes }) };
      expect(await resultOf(TK2, contextOf("TK2", { target: "google", probe }).context)).toEqual({
        outcome: "observed",
        facts: { expiresInSeconds: 120, ...facts },
      });
    }
    const none = { tokenFacts: async () => null };
    expect(await TK2.run(contextOf("TK2", { target: "google", probe: none }).context)).toEqual({
      outcome: "error",
      facts: { code: "STORAGE_CREDENTIAL_UNAVAILABLE" },
    });
    // The fake's `tokenFacts` throws if asked.
    expect(await resultOf(TK2, contextOf("TK2").context)).toEqual({ outcome: "not-measurable", facts: {} });
  });

  it("TK3 counts the last search line's names and reads the last ndots, never a name", () => {
    expect(resolverFacts(null)).toEqual({ file: false });
    expect(resolverFacts("nameserver 169.254.169.254\n")).toEqual({
      file: true,
      ndots: 1,
      searchDomains: 0,
      searchFirst: false,
    });
    const cloudRun = "search a.internal b.internal  c.internal \noptions rotate ndots:5\n";
    expect(resolverFacts(cloudRun)).toEqual({ file: true, ndots: 5, searchDomains: 3, searchFirst: true });
    for (const [text, ndots, searchDomains, searchFirst] of [
      ["search a b\ndomain c\noptions ndots:3", 3, 1, true],
      ["domain c\nsearch a b\noptions ndots:2", 2, 2, false],
      ["search a b\ndomain c d", 1, 1, false],
      ["search a\noptions ndots:40\noptions ndots:0", 0, 1, false],
      ["search a\noptions ndots:99", 15, 1, true],
      ["# search a b\n; search c\n search d\noptions ndots:-3 ndots:x", 1, 0, false],
    ] as const) {
      expect(resolverFacts(text)).toEqual({ file: true, ndots, searchDomains, searchFirst });
    }
    expect(allowedFacts(TK3.facts, resolverFacts("search a.example\noptions ndots:5"))).not.toBeNull();
  });

  it("TK4 is never run, on either target", async () => {
    for (const target of ["google", "emulator"] as const) {
      expect(await resultOf(TK4, contextOf("TK4", { target }).context)).toEqual({ outcome: "not-run", facts: {} });
    }
  });
});
