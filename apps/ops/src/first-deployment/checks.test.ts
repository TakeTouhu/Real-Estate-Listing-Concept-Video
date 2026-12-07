import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import type { GoogleCloudStorageObjectClient } from "@app/storage/google-cloud-storage";
import type { CreateOnlyAnswer } from "@app/storage/google-cloud-storage/probe";
import { CL1, LP3, PT1, WF1 } from "./checks";
import { allowedFacts } from "./report";
import type { CheckContext, FirstDeploymentCheck } from "./runner";

/**
 * The outcome rules of PT-11a2's checks on answers the emulator never gives,
 * each check run on an in-memory store; `first-deployment.gcs.test.ts` holds
 * the answers it does give.
 */

const RUN_PREFIX = "g1-checks/0123456789abcdef/";
type Put = GoogleCloudStorageObjectClient["putObjectIfAbsent"];

interface Over {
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
  const context: CheckContext = {
    target: "emulator",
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
      createMultipartUpload: refused,
      uploadPart: refused,
      completeMultipartUpload: refused,
      abortMultipartUpload: refused,
    },
    probe: {
      reasonOf412: async (key, data) => {
        if (over.reason?.status === 200 || over.overwrites === true) stored.set(key, data);
        return over.reason ?? { status: 412, reason: "conditionNotMet" };
      },
      countUnderRoot: async () => stored.size,
      runKeys: async () => [...stored.keys()].filter((key) => key.startsWith(RUN_PREFIX)),
    },
  };
  return { context, stored };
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
    expect(await resultOf(CL1, kept)).toEqual({ outcome: "fail", facts: { deleted: 1, left: 1 } });
  });
});
