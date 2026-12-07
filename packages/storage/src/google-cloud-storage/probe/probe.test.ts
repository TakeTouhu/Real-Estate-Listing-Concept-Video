import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { Gaxios, type GaxiosOptions, type GaxiosResponse } from "gaxios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS } from "../google-cloud-storage";
import { createGoogleCloudStorageProbe, isFirstDeploymentKey } from "./index";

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
});
