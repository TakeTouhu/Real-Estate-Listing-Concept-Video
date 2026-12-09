import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { inspect } from "node:util";
import { Gaxios, type GaxiosOptions, type GaxiosResponse } from "gaxios";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES as QUANTUM,
  GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
} from "../google-cloud-storage";
import { createGoogleCloudStorageProbe, isFirstDeploymentKey, type ResumableSession } from "./index";
import { GOOGLE_CLOUD_STORAGE_CREDENTIAL_LIMIT_MS } from "../access-token";
import { BUCKET_PERMISSIONS, REFUSED_WRITE_BYTES } from "./probe";

/**
 * The first-deployment probe against a stand-in store on this machine, and
 * Google's origin answered by the test itself, never reached (ADR-0225).
 */

const BUCKET = "vtavision-unit";
const RUN = "0123456789abcdef";
const KEY = `g1-checks/${RUN}/PT1/0`;
const TOKEN = "ya29.probe-marker-token";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

const closers: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) close();
});

async function standIn(status: number, body: string): Promise<{ origin: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers });
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const googleError = (reason: string) => JSON.stringify({ error: { code: 412, errors: [{ reason }] } });

describe("the probe's create-only write", () => {
  it("reads a 412's reason as one of the listed words, and nothing else of the answer", async () => {
    for (const [status, body, reason] of [
      [412, googleError("conditionNotMet"), "conditionNotMet"],
      [412, googleError("orgPolicyConstraintFailed"), "orgPolicyConstraintFailed"],
      [412, googleError(`${BUCKET} is the bucket`), "other"],
      [412, "not json", "other"],
      [412, "{}", "other"],
      [200, "{}", null],
    ] as const) {
      const store = await standIn(status, body);
      const probe = createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint: store.origin, run: RUN });
      expect(await probe.reasonOf412(KEY, new Uint8Array([1, 2]))).toEqual({ status, reason });
      expect(store.seen.map(({ method, url, headers }) => [method, url, headers.authorization])).toEqual([
        [
          "POST",
          `/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(KEY)}&ifGenerationMatch=0`,
          undefined,
        ],
      ]);
    }
  });

  it("refuses a key outside its run's prefix before anything is sent", async () => {
    const store = await standIn(200, "{}");
    const probe = createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint: store.origin, run: RUN });
    for (const key of [
      "org/org_1/properties/prp_1/assets/ast_1/original.jpg",
      `g1-checks/fedcba9876543210/PT1/0`,
      `g1-checks/${RUN}/`,
      `g1-checks/${RUN}`,
      `g1-checks/${RUN}/../../org/org_1/x`,
      `g1-checks/${RUN}/PT1/0\n`,
      `x/g1-checks/${RUN}/PT1/0`,
    ]) {
      expect(isFirstDeploymentKey(RUN, key)).toBe(false);
      await expect(probe.reasonOf412(key, new Uint8Array([1]))).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    }
    expect(store.seen).toEqual([]);
  });

  it("is not built without a bucket named by Cloud Storage's rules and a run", () => {
    for (const options of [
      { bucket: "Not A Bucket", endpoint: "http://127.0.0.1:9", run: RUN },
      { bucket: BUCKET, endpoint: "http://127.0.0.1:9", run: "0123" },
      { bucket: BUCKET, endpoint: "http://127.0.0.1:9/path", run: RUN },
    ]) {
      expect(() => createGoogleCloudStorageProbe(options)).toThrow(expect.objectContaining({ name: "AppError" }));
    }
  });
});

describe("the probe's two lists (PT-11a2)", () => {
  /** A stand-in answering each page by its token: the page's answer, as a status and a body. */
  async function pages(answers: Readonly<Record<string, readonly [number, unknown]>>) {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "", "http://127.0.0.1");
      seen.push(`${request.method} ${url.pathname}?${url.searchParams.toString()} ${request.headers.authorization}`);
      const [status, body] = answers[url.searchParams.get("pageToken") ?? ""] ?? [500, {}];
      response.writeHead(status, { "content-type": "application/json" });
      response.end(typeof body === "string" ? body : JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { probe: createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint, run: RUN }), seen };
  }
  const named = (...names: string[]) => names.map((name) => ({ name, bucket: BUCKET }));

  it("counts every page under `g1-checks/`, and lists this run's keys under its prefix alone", async () => {
    const other = "g1-checks/fedcba9876543210/PT1/0";
    const { probe, seen } = await pages({
      "": [200, { items: named(KEY, other), nextPageToken: "p/2" }],
      "p/2": [200, { nextPageToken: "p3" }],
      p3: [200, { items: named(`g1-checks/${RUN}/WF1/0`) }],
    });
    expect(await probe.countUnderRoot()).toBe(3);
    const list = `GET /storage/v1/b/${BUCKET}/o?prefix=g1-checks%2F`;
    expect(seen).toEqual([`${list} undefined`, `${list}&pageToken=p%2F2 undefined`, `${list}&pageToken=p3 undefined`]);
    const run = await pages({ "": [200, { items: named(KEY) }] });
    expect(await run.probe.runKeys()).toEqual([KEY]);
    expect(run.seen).toEqual([`GET /storage/v1/b/${BUCKET}/o?prefix=g1-checks%2F${RUN}%2F undefined`]);
  });

  it("gives each page of both lists the question's limit, by gaxios's own setting", async () => {
    const request = vi.spyOn(Gaxios.prototype, "request");
    const { probe } = await pages({ "": [200, { nextPageToken: "p2" }], p2: [200, { items: named(KEY) }] });
    expect([await probe.countUnderRoot(), await probe.runKeys()]).toEqual([1, [KEY]]);
    const limits = request.mock.calls.map(([options]) => options?.timeout);
    expect(limits).toEqual(Array.from({ length: 4 }, () => GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS));
  });

  it("refuses an answer that proves nothing, and names its status's code", async () => {
    for (const [answers, code] of [
      [{ "": [200, { items: named(`g1-checks/${RUN}/../../org/x`) }] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, { items: named("org/org_1/x") }] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, { nextPageToken: "a" }], a: [200, { nextPageToken: "a" }] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, { nextPageToken: "" }] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, { items: [{}] }] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, { items: {} }] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, "[]"] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [200, "not json"] }, "STORAGE_UNEXPECTED_ANSWER"],
      [{ "": [404, {}] }, "STORAGE_BUCKET_MISSING"],
      [{ "": [403, { error: { message: `${BUCKET} denied` } }] }, "STORAGE_FORBIDDEN"],
    ] as const) {
      const { probe } = await pages(answers);
      const failure: unknown = await probe.runKeys().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code });
      expect(inspect(failure, { depth: 8 })).not.toMatch(/vtavision-unit|g1-checks|org_1/);
    }
  });
});

describe("the probe on Google's origin (ADR-0158)", () => {
  const answer = (status: number, data: string, headers: Record<string, string> = {}, options?: GaxiosOptions) =>
    ({ status, statusText: "", headers: new Headers(headers), data, config: options }) as GaxiosResponse;

  it("sends Google the metadata server's token, and keeps a transport's error as its code alone", async () => {
    const asked: string[] = [];
    let cut = false;
    vi.spyOn(Gaxios.prototype, "request").mockImplementation(async (options?: GaxiosOptions) => {
      const url = new URL(String(options?.url));
      asked.push(`${options?.method ?? "GET"} ${url.origin} ${new Headers(options?.headers).get("authorization")}`);
      if (url.origin === "http://metadata.google.internal") {
        const token = JSON.stringify({ access_token: TOKEN, token_type: "Bearer", expires_in: 3599 });
        return answer(200, token, { "metadata-flavor": "Google" }, options);
      }
      if (cut) throw Object.assign(new Error(`reset ${String(options?.url)}`), { code: "ECONNRESET", config: options });
      return answer(412, googleError("conditionNotMet"), {}, options);
    });
    const probe = createGoogleCloudStorageProbe({
      bucket: BUCKET,
      endpoint: "https://storage.googleapis.com",
      run: RUN,
    });
    expect(await probe.reasonOf412(KEY, new Uint8Array([1]))).toEqual({ status: 412, reason: "conditionNotMet" });
    cut = true;
    const failure: unknown = await probe.reasonOf412(KEY, new Uint8Array([1])).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "GoogleCloudStorageError", code: "ECONNRESET" });
    expect(inspect(failure, { depth: 8 })).not.toMatch(/ya29|storage\.googleapis|g1-checks/);
    expect(asked).toEqual([
      "GET http://metadata.google.internal null",
      `POST https://storage.googleapis.com Bearer ${TOKEN}`,
      `POST https://storage.googleapis.com Bearer ${TOKEN}`,
    ]);
  });

  it("asks for its token once when the metadata server is busy, so a check measures one ask (ADR-0235)", async () => {
    const metadata = await standIn(503, "busy");
    const send = Gaxios.prototype.request;
    vi.spyOn(Gaxios.prototype, "request").mockImplementation(async function (this: Gaxios, options?: GaxiosOptions) {
      const url = new URL(String(options?.url));
      if (url.origin !== "http://metadata.google.internal") throw new Error("Only the metadata server is asked here");
      // The same request, gaxios's own, sent to a stand-in on this machine.
      return send.call(this, { ...options, url: `${metadata.origin}${url.pathname}` });
    });
    const probe = createGoogleCloudStorageProbe({
      bucket: BUCKET,
      endpoint: "https://storage.googleapis.com",
      run: RUN,
    });
    const failure: unknown = await probe.reasonOf412(KEY, new Uint8Array([1])).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "STORAGE_CREDENTIAL_UNAVAILABLE" });
    expect(metadata.seen.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "GET /computeMetadata/v1/instance/service-accounts/default/token",
    ]);
  });
});

describe("the probe's resumable steps (PT-11a3)", () => {
  const SESSION_ID = "probe-session-marker";
  const md5 = (...parts: Uint8Array[]) => parts.reduce((h, p) => h.update(p), createHash("md5")).digest("base64");
  type Reply = readonly [number, Record<string, string>?];

  /** A stand-in answering each request in turn; a start's `Location` is built by `at` from its own origin. */
  async function sessions(replies: ReadonlyArray<Reply | "HANG_UP">, at = (o: string) => o) {
    const seen: string[] = [];
    // The MD5 of each body as received, in the order of `seen`.
    const bodies: string[] = [];
    let n = 0;
    const server = createServer((request, response) => {
      let bytes = 0;
      const hash = createHash("md5");
      request.on("data", (chunk: Buffer) => {
        bytes += chunk.byteLength;
        hash.update(chunk);
      });
      request.on("end", () => {
        const { method = "", url = "", headers } = request;
        bodies.push(hash.digest("base64"));
        seen.push(`${method} ${url} ${headers["content-range"]} ${headers["x-goog-hash"]} ${bytes}`);
        const reply = replies[n++] ?? [500];
        if (reply === "HANG_UP") return void response.socket?.destroy();
        const location = `${at(origin)}/upload/storage/v1/b/${BUCKET}/o?uploadType=resumable&upload_id=${SESSION_ID}`;
        response.writeHead(reply[0], { location, ...reply[1] });
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { probe: createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint: origin, run: RUN }), seen, bodies };
  }
  const UPLOAD = `/upload/storage/v1/b/${BUCKET}/o`;
  const START = `POST ${UPLOAD}?uploadType=resumable&name=${encodeURIComponent(KEY)}&ifGenerationMatch=0`;
  const AT = `${UPLOAD}?uploadType=resumable&upload_id=${SESSION_ID}`;

  it("starts as the adapter does, sends each chunk from the bytes kept, the last with size and MD5", async () => {
    const request = vi.spyOn(Gaxios.prototype, "request");
    const [first, last] = [new Uint8Array(QUANTUM).fill(1), Uint8Array.of(2, 2, 2)];
    const { probe, seen } = await sessions([[200], [308, { range: `bytes=0-${QUANTUM - 1}` }], [200]]);
    const start = await probe.startResumable(KEY);
    expect(start).toMatchObject({ status: 200, location: true });
    const session = start.session as ResumableSession;
    expect(await probe.sendChunk(session, first, false)).toEqual({ status: 308, kept: QUANTUM });
    expect(await probe.sendChunk(session, last, true)).toEqual({ status: 200, kept: null });
    expect(seen).toEqual([
      `${START} undefined undefined 0`,
      `PUT ${AT} bytes 0-${QUANTUM - 1}/* undefined ${QUANTUM}`,
      `PUT ${AT} bytes ${QUANTUM}-${QUANTUM + 2}/${QUANTUM + 3} md5=${md5(first, last)} 3`,
    ]);
    // The start is a question; a chunk carries bytes and has no limit, as the adapter's.
    expect(request.mock.calls.map(([options]) => options?.timeout)).toEqual([
      GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
      undefined,
      undefined,
    ]);
    for (const text of [inspect(session, { depth: 8 }), JSON.stringify(session), String(Object.keys(session))]) {
      expect(text).not.toMatch(/probe-session-marker|upload/);
    }
    // A finished session is not cancelled.
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(seen).toHaveLength(3);
  });

  it("takes a session only by the adapter's rule, and names the answers it cannot go on from", async () => {
    const elsewhere = await sessions([[200]], (origin) => origin.replace(/:\d+$/, ":9"));
    expect(await elsewhere.probe.startResumable(KEY)).toEqual({ status: 200, location: false, session: null });
    // Open at the store and never sent to: counted as not cancelled, once.
    expect(await elsewhere.probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 1 });
    expect(await elsewhere.probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(elsewhere.seen).toEqual([`${START} undefined undefined 0`]);
    const refused = await sessions([[412], [404], [403]]);
    expect(await refused.probe.startResumable(KEY)).toEqual({ status: 412, location: false, session: null });
    for (const code of ["STORAGE_BUCKET_MISSING", "STORAGE_FORBIDDEN"]) {
      await expect(refused.probe.startResumable(KEY)).rejects.toMatchObject({ code });
    }
    const chunks = await sessions([[200], [308, { range: "bytes=0-99" }], [503], [401], [308, { range: "bytes=5-9" }]]);
    const session = (await chunks.probe.startResumable(KEY)).session as ResumableSession;
    // Fewer bytes kept than sent: the session is not moved on.
    expect(await chunks.probe.sendChunk(session, new Uint8Array(QUANTUM), false)).toEqual({ status: 308, kept: 100 });
    for (const code of ["STORAGE_UNAVAILABLE", "STORAGE_FORBIDDEN", "STORAGE_UNEXPECTED_ANSWER"]) {
      await expect(chunks.probe.sendChunk(session, Uint8Array.of(1), false)).rejects.toMatchObject({ code });
    }
    expect(chunks.seen.slice(1).map((line) => line.split(" ")[3])).toEqual([
      "0-262143/*",
      "0-0/*",
      "0-0/*",
      "0-0/*",
    ]);
    const stranger = Object.freeze(Object.create(null) as ResumableSession);
    await expect(chunks.probe.sendChunk(stranger, Uint8Array.of(1), true)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
  });

  it("cancels each session still open once, counting the answers that are no cancel", async () => {
    const { probe, seen } = await sessions([[200], [200], [200], [200], [412], [499], [500], "HANG_UP"]);
    const opened = [];
    for (let n = 0; n < 4; n += 1) opened.push((await probe.startResumable(KEY)).session as ResumableSession);
    expect(await probe.sendChunk(opened[0] as ResumableSession, Uint8Array.of(1), true)).toEqual({
      status: 412,
      kept: null,
    });
    const request = vi.spyOn(Gaxios.prototype, "request");
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 1, uncancelled: 3 });
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(seen.filter((line) => line.startsWith("DELETE"))).toHaveLength(4);
    // A cancel is a question, given its limit as the adapter's is.
    expect(request.mock.calls.map(([options]) => [options?.method, options?.timeout])).toEqual(
      Array.from({ length: 4 }, () => ["DELETE", GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS]),
    );
  });

  it("never cancels a session its last chunk finished, whatever `Range` came with the answer", async () => {
    const { probe, seen } = await sessions([[200], [200, { range: "bytes=5-9" }]]);
    const session = (await probe.startResumable(KEY)).session as ResumableSession;
    await expect(probe.sendChunk(session, Uint8Array.of(1), true)).rejects.toMatchObject({
      code: "STORAGE_UNEXPECTED_ANSWER",
    });
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(seen).toHaveLength(2);
  });

  it("asks a session's status with no byte and the question's limit, a finish letting it go (PT-11a3b)", async () => {
    const replies: Reply[] = [[200], [308, { range: `bytes=0-${QUANTUM - 1}` }], [308], [200, { range: "bytes=0-9" }]];
    const { probe, seen } = await sessions([...replies, [503]]);
    const session = (await probe.startResumable(KEY)).session as ResumableSession;
    const request = vi.spyOn(Gaxios.prototype, "request");
    expect(await probe.queryStatus(session)).toEqual({ status: 308, kept: QUANTUM });
    expect(await probe.queryStatus(session)).toEqual({ status: 308, kept: null });
    expect(await probe.queryStatus(session)).toEqual({ status: 200, kept: 10 });
    await expect(probe.queryStatus(session)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    expect(seen.slice(1)).toEqual(Array.from({ length: 4 }, () => `PUT ${AT} bytes */* undefined 0`));
    expect(request.mock.calls.map(([options]) => options?.timeout)).toEqual(
      Array.from({ length: 4 }, () => GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS),
    );
    // Finished at the store: no cancel is sent.
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(seen).toHaveLength(5);
  });

  it("sends a wrong MD5, of the bytes and one more, on a last chunk from the bytes kept (PT-11a3b)", async () => {
    const [first, last] = [new Uint8Array(QUANTUM).fill(1), Uint8Array.of(2, 2, 2)];
    const kept: Reply = [308, { range: `bytes=0-${QUANTUM - 1}` }];
    const { probe, seen } = await sessions([[200], kept, kept, [400], [499]]);
    const session = (await probe.startResumable(KEY)).session as ResumableSession;
    await probe.sendChunk(session, first, false);
    // A status query moves nothing on.
    await probe.queryStatus(session);
    expect(await probe.sendLastWithWrongMd5(session, last)).toEqual({ status: 400, kept: null });
    const wrong = md5(first, last, Uint8Array.of(0));
    expect(wrong).not.toBe(md5(first, last));
    expect(seen[3]).toBe(`PUT ${AT} bytes ${QUANTUM}-${QUANTUM + 2}/${QUANTUM + 3} md5=${wrong} 3`);
    // Refused, not finished: the run's cancel still reaches it.
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 1, uncancelled: 0 });
  });

  it("cancels one open session once, and refuses one let go or finished before sending (PT-11a3b)", async () => {
    const { probe, seen } = await sessions([[200], [200], [499], [503], [200], [200]]);
    const [a, b] = [await probe.startResumable(KEY), await probe.startResumable(KEY)].map(
      (start) => start.session as ResumableSession,
    );
    const request = vi.spyOn(Gaxios.prototype, "request");
    expect(await probe.cancel(a as ResumableSession)).toEqual({ status: 499 });
    await expect(probe.cancel(a as ResumableSession)).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    await expect(probe.cancel(b as ResumableSession)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    expect(request.mock.calls.map(([options]) => [options?.method, options?.timeout])).toEqual(
      Array.from({ length: 2 }, () => ["DELETE", GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS]),
    );
    // Each let go before its cancel was sent: the run's cancel sends neither another.
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    const finished = (await probe.startResumable(KEY)).session as ResumableSession;
    await probe.sendChunk(finished, Uint8Array.of(1), true);
    await expect(probe.cancel(finished)).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    const stranger = Object.freeze(Object.create(null) as ResumableSession);
    const wrong = (session: ResumableSession) => probe.sendLastWithWrongMd5(session, Uint8Array.of(1));
    for (const step of [probe.cancel, probe.queryStatus, wrong]) {
      await expect(step(stranger)).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    }
    expect(seen.filter((line) => line.startsWith("DELETE"))).toHaveLength(2);
    expect(seen).toHaveLength(6);
  });

  it("lets a session go before its cancel is sent: one lost in transit is not sent again (PT-11a3b)", async () => {
    const { probe, seen } = await sessions([[200], "HANG_UP"]);
    const session = (await probe.startResumable(KEY)).session as ResumableSession;
    const failure: unknown = await probe.cancel(session).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "GoogleCloudStorageError", code: "ECONNRESET" });
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(seen).toEqual([`${START} undefined undefined 0`, `DELETE ${AT} undefined undefined 0`]);
  });

  it("writes three bytes with another three's MD5 and no limit, naming four statuses' codes (PT-11a3c)", async () => {
    const request = vi.spyOn(Gaxios.prototype, "request");
    const { probe, seen, bodies } = await sessions([[400], [401], [403], [429], [503], [200]]);
    expect(await probe.putWithWrongMd5(KEY)).toEqual({ status: 400 });
    for (const code of ["STORAGE_FORBIDDEN", "STORAGE_FORBIDDEN", "STORAGE_RATE_LIMITED", "STORAGE_UNAVAILABLE"]) {
      await expect(probe.putWithWrongMd5(KEY)).rejects.toMatchObject({ code });
    }
    expect(await probe.putWithWrongMd5(KEY)).toEqual({ status: 200 });
    const query = `uploadType=media&name=${encodeURIComponent(KEY)}&ifGenerationMatch=0`;
    expect(seen[0]).toBe(`POST ${UPLOAD}?${query} undefined md5=${md5(Uint8Array.of(2, 2, 2))} 3`);
    // The bytes sent are not the ones the hash names.
    expect(bodies[0]).toBe(md5(Uint8Array.of(1, 1, 1)));
    expect(bodies[0]).not.toBe(md5(Uint8Array.of(2, 2, 2)));
    expect(seen).toHaveLength(6);
    // A write carries bytes and has no limit, as the adapter's.
    expect(request.mock.calls.map(([options]) => options?.timeout)).toEqual(Array.from({ length: 6 }, () => undefined));
    // A write opens no session.
    expect(await probe.cancelOpenSessions()).toEqual({ cancelled: 0, uncancelled: 0 });
    expect(seen).toHaveLength(6);
  });

  it("says whether a refused write's whole body was read before its answer came (PT-11a3c)", async () => {
    // The plan's largest object (section 3.4), streamed in 256 KiB pieces (the resumable chunk quantum).
    expect([REFUSED_WRITE_BYTES, REFUSED_WRITE_BYTES % QUANTUM]).toEqual([8 * 1024 * 1024, 0]);
    for (const [reads, status] of [[false, 412], [true, 412], [true, 200], [true, 429], [false, 403]] as const) {
      const sent: GaxiosOptions[] = [];
      const data = Readable.from([]);
      vi.spyOn(Gaxios.prototype, "request").mockImplementation(async (options?: GaxiosOptions) => {
        if (options !== undefined) sent.push(options);
        const body = options?.data as Readable;
        let read = 0;
        if (reads) for await (const chunk of body) read += (chunk as Buffer).byteLength;
        expect([read, new Headers(options?.headers).get("content-length")]).toEqual([
          reads ? REFUSED_WRITE_BYTES : 0,
          String(REFUSED_WRITE_BYTES),
        ]);
        return { status, statusText: "", headers: new Headers(), data, config: {} } as never;
      });
      const probe = createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint: "http://127.0.0.1:9", run: RUN });
      const answer = probe.whenRefused(KEY);
      if (status === 429) await expect(answer).rejects.toMatchObject({ code: "STORAGE_RATE_LIMITED" });
      else if (status === 403) await expect(answer).rejects.toMatchObject({ code: "STORAGE_FORBIDDEN" });
      else expect(await answer).toEqual({ status, whole: reads });
      const query = `uploadType=media&name=${encodeURIComponent(KEY)}&ifGenerationMatch=0`;
      // A stream: the answer is had at its headers, before its body is read.
      expect(sent.map(({ method, url, timeout, responseType }) => [method, url, timeout, responseType])).toEqual([
        ["POST", `http://127.0.0.1:9${UPLOAD}?${query}`, undefined, "stream"],
      ]);
      // The body sent and the answer's are let go however the write ended.
      expect([(sent[0]?.data as Readable).destroyed, data.destroyed]).toEqual([true, true]);
      vi.restoreAllMocks();
    }
  });

  it("keeps a transport's ending of the 8 MiB write as its code alone (PT-11a3c)", async () => {
    const { probe, seen } = await sessions(["HANG_UP"]);
    const failure: unknown = await probe.whenRefused(KEY).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "GoogleCloudStorageError", code: "ECONNRESET" });
    expect(seen).toEqual([
      `POST ${UPLOAD}?uploadType=media&name=${encodeURIComponent(KEY)}&ifGenerationMatch=0 undefined undefined ${
        REFUSED_WRITE_BYTES
      }`,
    ]);
  });

  it("refuses a key outside the run before either write sends anything (PT-11a3c)", async () => {
    const { probe, seen } = await sessions([]);
    for (const step of [probe.putWithWrongMd5, probe.whenRefused]) {
      await expect(step(`g1-checks/fedcba9876543210/WF2/0`)).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    }
    expect(seen).toHaveLength(0);
  });

  it("refuses a key outside the run before anything is sent", async () => {
    const { probe, seen } = await sessions([]);
    await expect(probe.startResumable(`g1-checks/fedcba9876543210/RP1/0`)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
    expect(seen).toHaveLength(0);
  });
});

describe("the probe's permission test, bucket read, size question and pinned read (PT-11a4)", () => {
  type Reply = readonly [number, string, Record<string, string>?];

  /** A stand-in answering each request in turn, recording its method, target, `range`, and an identity encoding. */
  async function replying(replies: readonly Reply[]) {
    const seen: string[] = [];
    let n = 0;
    const server = createServer((request, response) => {
      request.resume();
      const { method = "", url = "", headers } = request;
      seen.push(`${method} ${url} ${headers.range} ${headers["accept-encoding"] === "identity"}`);
      const [status, body, extra] = replies[n++] ?? [500, ""];
      response.writeHead(status, { "content-type": "application/json", ...extra });
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { probe: createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint, run: RUN }), seen };
  }
  const OBJECT = `/storage/v1/b/${BUCKET}/o/${encodeURIComponent(KEY)}`;
  const failureOf = (answer: Promise<unknown>) => answer.catch((error: unknown) => error);

  it("asks every listed permission and nothing else, and reads only listed ones as held", async () => {
    // Google's bucket-scope list, read 2026-12-08: 64 names, each once, the web account's four among them.
    expect(new Set(BUCKET_PERMISSIONS).size).toBe(64);
    expect(BUCKET_PERMISSIONS.every((name) => /^storage\.[a-zA-Z]+\.[a-zA-Z]+$/.test(name))).toBe(true);
    const held = ["storage.objects.get", "storage.buckets.get"];
    const request = vi.spyOn(Gaxios.prototype, "request");
    const { probe, seen } = await replying([[200, JSON.stringify({ kind: "k", permissions: held })], [200, "{}"]]);
    expect(await probe.testPermissions()).toEqual({ status: 200, held });
    expect(await probe.testPermissions()).toEqual({ status: 200, held: [] });
    const asked = BUCKET_PERMISSIONS.map((name) => `permissions=${name}`).join("&");
    expect(seen[0]).toBe(`GET /storage/v1/b/${BUCKET}/iam/testPermissions?${asked} undefined false`);
    expect(request.mock.calls.map(([options]) => options?.timeout)).toEqual([
      GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
      GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
    ]);
  });

  it("returns a status it cannot read held from, and refuses an answer that proves nothing", async () => {
    expect(await (await replying([[404, "Not found"]])).probe.testPermissions()).toEqual({ status: 404, held: null });
    const bad = "STORAGE_UNEXPECTED_ANSWER";
    for (const [status, body, code] of [
      [200, JSON.stringify({ permissions: ["storage.objects.getAll"] }), bad],
      [200, JSON.stringify({ permissions: ["storage.objects.list", "storage.objects.list"] }), bad],
      [200, JSON.stringify({ permissions: "storage.objects.get" }), bad],
      [200, "not json", bad],
      [200, "[]", bad],
      [403, JSON.stringify({ error: { message: "vtv-web-run denied" } }), "STORAGE_FORBIDDEN"],
    ] as const) {
      const failure = await failureOf((await replying([[status, body]])).probe.testPermissions());
      expect(failure).toMatchObject({ code });
      expect(inspect(failure, { depth: 8 })).not.toMatch(/vtv-web-run|vtavision-unit/);
    }
  });

  it("reads a bucket read's status, its code and a refusal's reason as a listed word alone", async () => {
    const refusal = (reason: string) => JSON.stringify({ error: { code: 403, errors: [{ reason, message: BUCKET }] } });
    const request = vi.spyOn(Gaxios.prototype, "request");
    const { probe, seen } = await replying([
      [403, refusal("insufficientPermissions")],
      [403, refusal("forbidden")],
      [403, refusal(`vtv-web-run@${BUCKET}`)],
      [404, "Not found"],
      [200, JSON.stringify({ name: BUCKET })],
    ]);
    const answers = [];
    for (let n = 0; n < 5; n += 1) answers.push(await probe.bucketMetadata());
    expect(answers).toEqual([
      { status: 403, code: "STORAGE_FORBIDDEN", reason: "insufficientPermissions" },
      { status: 403, code: "STORAGE_FORBIDDEN", reason: "forbidden" },
      { status: 403, code: "STORAGE_FORBIDDEN", reason: "other" },
      { status: 404, code: "STORAGE_REFUSED", reason: "other" },
      { status: 200, code: null, reason: null },
    ]);
    expect(new Set(seen)).toEqual(new Set([`GET /storage/v1/b/${BUCKET} undefined false`]));
    expect(new Set(request.mock.calls.map(([options]) => options?.timeout))).toEqual(
      new Set([GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS]),
    );
  });

  it("asks the adapter's size question, counting the keys it names beyond the three asked", async () => {
    const request = vi.spyOn(Gaxios.prototype, "request");
    const { probe, seen } = await replying([
      [200, JSON.stringify({ size: "3", generation: "17" })],
      [200, JSON.stringify({ size: "3", generation: "17", contentEncoding: "identity", name: KEY, bucket: BUCKET })],
    ]);
    expect(await probe.fieldsOf(KEY)).toEqual({ size: 3, generation: "17", others: 0 });
    expect(await probe.fieldsOf(KEY)).toEqual({ size: 3, generation: "17", others: 2 });
    expect(seen[0]).toBe(`GET ${OBJECT}?fields=size,generation,contentEncoding undefined false`);
    expect(request.mock.calls[0]?.[0]?.timeout).toBe(GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS);
    for (const [status, body, code] of [
      [404, "Not found", "STORAGE_REFUSED"],
      [403, "{}", "STORAGE_FORBIDDEN"],
      [200, JSON.stringify({ size: "3", generation: "0" }), "STORAGE_UNEXPECTED_ANSWER"],
      [200, "[]", "STORAGE_UNEXPECTED_ANSWER"],
    ] as const) {
      expect(await failureOf((await replying([[status, body]])).probe.fieldsOf(KEY))).toMatchObject({ code });
    }
  });

  it("reads a generation, whole or a range, with no limit, and the numbers its headers name", async () => {
    const request = vi.spyOn(Gaxios.prototype, "request");
    const { probe, seen } = await replying([
      [206, "abc", { "content-range": "bytes 100-102/1000", "content-length": "3" }],
      [200, "abc", { "content-range": "bytes */1000", "content-length": "3" }],
      [404, "Not found"],
    ]);
    const bytes = new Uint8Array(Buffer.from("abc"));
    expect(await probe.readPinned(KEY, "17", { start: 100, end: 102 })).toEqual({
      status: 206,
      data: bytes,
      range: { start: 100, end: 102, size: 1000 },
      length: 3,
    });
    expect(await probe.readPinned(KEY, "17", null)).toEqual({ status: 200, data: bytes, range: null, length: 3 });
    expect(await probe.readPinned(KEY, "17", null)).toEqual({ status: 404, data: null, range: null, length: null });
    expect(seen).toEqual([
      `GET ${OBJECT}?alt=media&generation=17 bytes=100-102 true`,
      `GET ${OBJECT}?alt=media&generation=17 undefined true`,
      `GET ${OBJECT}?alt=media&generation=17 undefined true`,
    ]);
    expect(request.mock.calls.map(([options]) => options?.timeout)).toEqual([undefined, undefined, undefined]);
    const refused = await replying([[403, "{}"]]);
    expect(await failureOf(refused.probe.readPinned(KEY, "17", null))).toMatchObject({ code: "STORAGE_FORBIDDEN" });
  });

  it("refuses another run's key, a generation that is not one, or a range of no counts, before sending", async () => {
    const { probe, seen } = await replying([]);
    const other = "g1-checks/fedcba9876543210/SR1/0";
    for (const step of [
      () => probe.fieldsOf(other),
      () => probe.readPinned(other, "17", null),
      () => probe.readPinned(KEY, "0", null),
      () => probe.readPinned(KEY, "17&alt=json", null),
      () => probe.readPinned(KEY, "17", { start: 5, end: 4 }),
      () => probe.readPinned(KEY, "17", { start: -1, end: 4 }),
      () => probe.readPinned(KEY, "17", { start: 0, end: 1.5 }),
    ]) {
      await expect(step()).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    }
    expect(seen).toHaveLength(0);
  });
});

describe("the probe's token facts and account (PT-11a4b)", () => {
  const METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default";
  const EMAIL = "vtv-web-run@vtavision-unit.iam.gserviceaccount.com";
  type Answer = readonly [number, string, boolean?];

  /** Google's origin, answered by the test by path: `[status, body, flavor]`, the flavor Google's unless `false`. */
  function onGoogle(answers: Readonly<Record<string, Answer | "cut">>) {
    const asked: string[] = [];
    vi.spyOn(Gaxios.prototype, "request").mockImplementation(async (options?: GaxiosOptions) => {
      const url = String(options?.url);
      const flavor = new Headers(options?.headers).get("metadata-flavor");
      asked.push(`${options?.method ?? "GET"} ${url.replace(METADATA, "")} ${flavor} ${options?.timeout}`);
      const answer = url.startsWith(METADATA) ? answers[url.slice(METADATA.length)] : undefined;
      if (answer === "cut") throw Object.assign(new Error(`reset ${url} ${TOKEN}`), { code: "ECONNRESET" });
      const [status, data, google] = answer ?? [404, "Not found"];
      const headers = new Headers(google === false ? {} : { "metadata-flavor": "Google" });
      return { status, statusText: "", headers, data, config: options } as GaxiosResponse;
    });
    const endpoint = "https://storage.googleapis.com";
    return { probe: createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint, run: RUN }), asked };
  }
  const token = (seconds: unknown) =>
    [200, JSON.stringify({ access_token: TOKEN, token_type: "Bearer", expires_in: seconds })] as const;
  const scopes = ["devstorage.read_write", "cloud-platform", "devstorage.read_only", "x/devstorage.full_control"];
  const listed = scopes.map((scope) => `https://www.googleapis.com/auth/${scope}\n`).join("");

  it("asks the token and its scopes as the token is asked, returning the time left and words alone", async () => {
    const { probe, asked } = onGoogle({ "/token": token(3599), "/scopes": [200, listed] });
    const facts = await probe.tokenFacts();
    expect(facts).toEqual({
      expiresInSeconds: 3599,
      scopes: ["devstorage.read_write", "cloud-platform", "other", "other"],
    });
    expect(inspect(facts, { depth: 8 })).not.toMatch(/ya29|googleapis/);
    const limit = GOOGLE_CLOUD_STORAGE_CREDENTIAL_LIMIT_MS;
    expect(asked).toEqual([`GET /token Google ${limit}`, `GET /scopes Google ${limit}`]);
  });

  it("reads scopes not answered as none, and no token as null, keeping no transport error", async () => {
    for (const [answers, facts] of [
      [{ "/token": token(120) }, { expiresInSeconds: 120, scopes: null }],
      [{ "/token": token(120), "/scopes": [200, listed, false] }, { expiresInSeconds: 120, scopes: null }],
      [{ "/token": token(120), "/scopes": "cut" }, { expiresInSeconds: 120, scopes: null }],
      [{ "/token": token(120), "/scopes": [200, ""] }, { expiresInSeconds: 120, scopes: [] }],
      [{ "/token": token(0), "/scopes": [200, listed] }, null],
      [{ "/token": [200, "not json"], "/scopes": [200, listed] }, null],
      [{ "/token": [...token(120), false], "/scopes": [200, listed] }, null],
      [{ "/token": "cut", "/scopes": [200, listed] }, null],
    ] as const) {
      const { probe, asked } = onGoogle(answers);
      expect(await probe.tokenFacts()).toEqual(facts);
      expect(asked).toHaveLength(facts === null ? 1 : 2);
    }
  });

  it("says whether the email's part before its @ is the name asked, never the email", async () => {
    for (const [answer, name, is] of [
      [[200, EMAIL], "vtv-web-run", true],
      [[200, ` ${EMAIL}`], "vtv-web-run", false],
      [[200, EMAIL], "vtv-web", false],
      [[200, "vtv-web-run"], "vtv-web-run", false],
      [[200, "@vtv-web-run"], "", false],
      [[200, EMAIL, false], "vtv-web-run", null],
      [[404, "Not found"], "vtv-web-run", null],
      ["cut", "vtv-web-run", null],
    ] as const) {
      const { probe, asked } = onGoogle({ "/email": answer });
      expect(await probe.accountIs(name)).toBe(is);
      expect(asked).toEqual([`GET /email Google ${GOOGLE_CLOUD_STORAGE_CREDENTIAL_LIMIT_MS}`]);
    }
  });

  it("asks no metadata server off Google's origin", async () => {
    // Nothing leaves the test, whatever the probe asks.
    const request = vi.spyOn(Gaxios.prototype, "request").mockRejectedValue(new Error("not sent"));
    const store = await standIn(200, "{}");
    const probe = createGoogleCloudStorageProbe({ bucket: BUCKET, endpoint: store.origin, run: RUN });
    expect([await probe.tokenFacts(), await probe.accountIs("vtv-web-run")]).toEqual([null, null]);
    expect(request).not.toHaveBeenCalled();
    expect(store.seen).toEqual([]);
  });
});
