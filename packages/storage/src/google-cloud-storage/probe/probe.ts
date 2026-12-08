import { createHash, type Hash } from "node:crypto";
import { Readable } from "node:stream";
import { Gaxios, type GaxiosOptions, type GaxiosResponse } from "gaxios";
import { isCanonicalStorageKey } from "@app/domain";
import { AppError, GOOGLE_CLOUD_STORAGE_ORIGIN, isCloudStorageBucketName } from "@app/shared";
import { METADATA_SERVER_ORIGIN, metadataAccessToken } from "../access-token";
import { googleCloudStorageClient } from "../client";
import {
  GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES,
  GOOGLE_CLOUD_STORAGE_MAX_KEY_BYTES,
  GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
  GoogleCloudStorageError,
  escape,
  originOf,
  sessionUri,
  statusFailure,
  transportCode,
} from "../google-cloud-storage";

/**
 * The first-deployment probe (ADR-0225): the few requests the first-deployment
 * checks send that the adapter's views cannot. A closed set of functions, each
 * with its own method and path; none takes a URL, a path or a method. Each
 * refuses, before any request, a key outside its run's prefix
 * `g1-checks/<run>/`; the two lists, `sendChunk` and `cancelOpenSessions` take
 * no key, and the lists list `g1-checks/` and that prefix alone (PT-11a2). A
 * resumable session is a handle that names nothing; its address, taken by the
 * adapter's own session rule, never leaves the probe (PT-11a3). Its `ask` is
 * its own, built as the adapter's is: the adapter's client, and a token from
 * the metadata server for Google's origin alone; a transport's error is kept as
 * its code alone.
 *
 * PT-11a3b adds three steps on a session, which take no key, as `sendChunk`:
 * a status query, a last chunk with a wrong MD5, and one session's cancel.
 *
 * PT-11a3c adds two create-only writes at a key of the run: one whose MD5 is
 * not its bytes', sent in `x-goog-hash` as the worker's write sends its file's,
 * and one of 8 MiB, streamed with no MD5, that says whether its whole body was
 * read before its answer came.
 */

/** Every object a first-deployment run writes is under this prefix, then its run. No application key begins so. */
export const FIRST_DEPLOYMENT_KEY_ROOT = "g1-checks";

/** A run: 16 lowercase hexadecimal characters, chosen at random when the run starts. */
const RUN = /^[0-9a-f]{16}$/;

/** Whether `key` is an object key of the run `run`: under its prefix, canonical, and one Cloud Storage can name. */
export function isFirstDeploymentKey(run: string, key: string): boolean {
  return (
    RUN.test(run) &&
    key.startsWith(`${FIRST_DEPLOYMENT_KEY_ROOT}/${run}/`) &&
    isCanonicalStorageKey(key) &&
    !/[\r\n]/.test(key) &&
    !/\p{Cs}/u.test(key) &&
    Buffer.byteLength(key, "utf8") <= GOOGLE_CLOUD_STORAGE_MAX_KEY_BYTES
  );
}

/** The words a `412`'s reason is read as: Google's two documented reasons, or `other`. */
export type PreconditionReason = "conditionNotMet" | "orgPolicyConstraintFailed" | "other";

/** What a create-only write was answered: its status, and for a `412` its reason, else `null`. */
export interface CreateOnlyAnswer {
  readonly status: number;
  readonly reason: PreconditionReason | null;
}

declare const SESSION: unique symbol;

/** A resumable session the probe opened: an empty, frozen object; its address never leaves the probe. */
export interface ResumableSession {
  readonly [SESSION]: true;
}

/**
 * A resumable start: `200` opened a session, whose `Location` the session rule
 * took (`location`) or refused, nothing then sent there; `412` opened none.
 */
export interface ResumableStart {
  readonly status: 200 | 412;
  readonly location: boolean;
  readonly session: ResumableSession | null;
}

/** A chunk's answer: its status, and the bytes its `Range` says are kept (`bytes=0-<n - 1>`), `null` with none. */
export interface ChunkAnswer {
  readonly status: number;
  readonly kept: number | null;
}

/** The size of the create-only write `whenRefused` sends: 8 MiB, the plan's largest object (section 3.4). */
export const REFUSED_WRITE_BYTES = 8 * 1024 * 1024;

export interface GoogleCloudStorageProbe {
  /**
   * A create-only write (`ifGenerationMatch=0`) of `data` at `key`, as the
   * adapter's `putObjectIfAbsent` sends it, answered with its status and, for
   * a `412`, the reason Cloud Storage gave. Nothing else of the answer is kept.
   */
  reasonOf412(key: string, data: Uint8Array): Promise<CreateOnlyAnswer>;
  /**
   * How many objects a list under `g1-checks/` names, every run's: a count,
   * never a name. It takes no key; the names it reads are counted alone.
   */
  countUnderRoot(): Promise<number>;
  /** Every key a list under this run's prefix names; a name outside it is an answer that proves nothing. */
  runKeys(): Promise<readonly string[]>;
  /**
   * A create-only write of three bytes at `key`, sent with the MD5 of three
   * other bytes in `x-goog-hash`, as the worker's write sends its file's
   * (ADR-0160); its status alone.
   */
  putWithWrongMd5(key: string): Promise<{ readonly status: number }>;
  /**
   * A create-only write of `REFUSED_WRITE_BYTES` at `key`, streamed with no
   * MD5 in 256 KiB pieces (the resumable chunk quantum): its status, and
   * whether the request had read its whole body from its stream when the
   * answer's headers came (`whole`).
   */
  whenRefused(key: string): Promise<{ readonly status: number; readonly whole: boolean }>;
  /** A resumable upload started at `key`, as the adapter starts the worker's (ADR-0161). */
  startResumable(key: string): Promise<ResumableStart>;
  /**
   * `data` sent on `session` from where its kept bytes end: with no total, or,
   * when `last`, with the object's size and the MD5 of every byte kept and
   * these. A `308` that keeps every byte sent moves the session on; `200` or
   * `201` finishes it.
   */
  sendChunk(session: ResumableSession, data: Uint8Array, last: boolean): Promise<ChunkAnswer>;
  /**
   * `data` sent on `session` as its last chunk, as `sendChunk` sends it, but
   * with the MD5 of every byte kept, these and one byte more: never theirs.
   */
  sendLastWithWrongMd5(session: ResumableSession, data: Uint8Array): Promise<ChunkAnswer>;
  /** A status query on `session`, an empty `PUT` asking what is kept, answered as a chunk is; it sends no byte. */
  queryStatus(session: ResumableSession): Promise<ChunkAnswer>;
  /**
   * One `DELETE` to `session`, let go before it is sent, and its status. A
   * session finished or let go before is refused before anything is sent.
   */
  cancel(session: ResumableSession): Promise<{ readonly status: number }>;
  /**
   * One `DELETE` to each session neither finished nor cancelled, each let go
   * before it is sent; `cancelled` counts those answered `499`, `404` or
   * `410` (ADR-0161 Decision 6), `uncancelled` any other answer or failure,
   * and each start since the last call answered `200` with a `Location` the
   * session rule refused, a session sent nothing. It never throws.
   */
  cancelOpenSessions(): Promise<{ readonly cancelled: number; readonly uncancelled: number }>;
}

export interface GoogleCloudStorageProbeOptions {
  readonly bucket: string;
  /** The store's origin, as the adapter takes it. */
  readonly endpoint: string;
  /** The run whose prefix every key must be under. */
  readonly run: string;
  readonly now?: () => Date;
}

/** A resumable session as the probe keeps it. */
interface OpenSession {
  readonly uri: string;
  offset: number;
  /** The MD5 of the bytes kept so far, in order. */
  readonly md5: Hash;
  open: boolean;
}

/** An answer a step or write cannot go on from: refused credentials, a rate limit, or the store's failure. */
function refusedStep(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

/** The bytes a `Range` header says are kept: `bytes=0-<n - 1>` is `n`, none `null`; anything else proves nothing. */
function keptOf(range: string | null): number | null {
  if (range === null) return null;
  const end = /^bytes=0-(0|[1-9][0-9]{0,14})$/.exec(range)?.[1];
  if (end === undefined) throw new GoogleCloudStorageError("STORAGE_UNEXPECTED_ANSWER");
  return Number(end) + 1;
}

/** The first error's reason in a JSON API error body, as one of the listed words. */
function reasonOf(body: unknown): PreconditionReason {
  try {
    const parsed: unknown = typeof body === "string" ? JSON.parse(body) : undefined;
    const reason: unknown = (parsed as { readonly error?: { readonly errors?: ReadonlyArray<{ reason?: unknown }> } })
      ?.error?.errors?.[0]?.reason;
    return reason === "conditionNotMet" || reason === "orgPolicyConstraintFailed" ? reason : "other";
  } catch {
    // A body that is not JSON names no reason.
    return "other";
  }
}

/** The names one page of a list names, and the next page's token, `null` on the last page. */
function pageOf(body: unknown): { readonly names: readonly string[]; readonly next: string | null } {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : undefined;
  } catch {
    parsed = undefined;
  }
  const { items, nextPageToken } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as {
    readonly items?: unknown;
    readonly nextPageToken?: unknown;
  };
  const names = (Array.isArray(items) ? items : []).map((item: unknown) =>
    typeof item === "object" && item !== null ? (item as { readonly name?: unknown }).name : undefined,
  );
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    (items !== undefined && !Array.isArray(items)) ||
    !names.every((name): name is string => typeof name === "string") ||
    (nextPageToken !== undefined && (typeof nextPageToken !== "string" || nextPageToken === ""))
  ) {
    throw new GoogleCloudStorageError("STORAGE_UNEXPECTED_ANSWER");
  }
  return { names, next: nextPageToken ?? null };
}

export function createGoogleCloudStorageProbe(options: GoogleCloudStorageProbeOptions): GoogleCloudStorageProbe {
  if (!isCloudStorageBucketName(options.bucket) || !RUN.test(options.run)) {
    throw new AppError("CONFIGURATION_ERROR", "The probe needs a bucket named by Cloud Storage's rules and a run");
  }
  const origin = originOf(options.endpoint);
  const uploadUrl = `${origin}/upload/storage/v1/b/${escape(options.bucket)}/o`;
  const listUrl = `${origin}/storage/v1/b/${escape(options.bucket)}/o`;
  const now = options.now ?? (() => new Date());
  const http = googleCloudStorageClient();
  const credential =
    origin === GOOGLE_CLOUD_STORAGE_ORIGIN ? metadataAccessToken(http, METADATA_SERVER_ORIGIN, now) : null;

  const ask = async (request: GaxiosOptions): Promise<GaxiosResponse<unknown>> => {
    const token = credential === null ? undefined : await credential.get();
    if (token === null) throw new GoogleCloudStorageError("STORAGE_CREDENTIAL_UNAVAILABLE");
    const sent =
      token === undefined
        ? request
        : { ...request, headers: Gaxios.mergeHeaders(request.headers, { authorization: `Bearer ${token}` }) };
    let response: GaxiosResponse<unknown>;
    try {
      response = await http.request<unknown>(sent);
    } catch (error) {
      throw new GoogleCloudStorageError(transportCode(error));
    }
    if (token !== undefined && response.status === 401) credential?.drop(token);
    return response;
  };

  // A defect in the check, never anything a person sent: the message names no key.
  const own = (key: string): string => {
    if (!isFirstDeploymentKey(options.run, key)) {
      throw new AppError("INTERNAL_ERROR", "A first-deployment check may name only its own run's keys");
    }
    return key;
  };

  const sessions = new WeakMap<ResumableSession, OpenSession>();
  const opened: OpenSession[] = [];
  /** Starts answered `200` whose `Location` the session rule refused: sessions open at the store, never sent to. */
  let refusedStarts = 0;
  const sessionOf = (handle: ResumableSession): OpenSession => {
    const session = sessions.get(handle);
    if (session === undefined) throw new AppError("INTERNAL_ERROR", "Not a session this probe opened");
    return session;
  };

  /**
   * Every name a list under one of the two fixed prefixes names, page after
   * page. It moves no object's bytes, so each page is given the question's
   * limit, as the adapter's list is. A token met twice proves nothing.
   */
  const namesUnder = async (prefix: string): Promise<string[]> => {
    const names: string[] = [];
    const seen = new Set<string>();
    let next: string | null = null;
    do {
      const page: string = next === null ? "" : `&pageToken=${escape(next)}`;
      const response = await ask({
        url: `${listUrl}?prefix=${escape(prefix)}${page}`,
        responseType: "text",
        timeout: GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
      });
      if (response.status === 404) throw new GoogleCloudStorageError("STORAGE_BUCKET_MISSING");
      if (response.status !== 200) throw statusFailure(response.status);
      const read = pageOf(response.data);
      names.push(...read.names);
      next = read.next;
      if (next !== null && seen.has(next)) throw new GoogleCloudStorageError("STORAGE_UNEXPECTED_ANSWER");
      if (next !== null) seen.add(next);
    } while (next !== null);
    return names;
  };

  /** A cancel: a question, so the question's limit, as the adapter's. */
  const deleteOf = (session: OpenSession) =>
    ask({
      method: "DELETE",
      url: session.uri,
      headers: { "content-length": "0" },
      responseType: "text",
      timeout: GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
    });

  /** A chunk's answer read: a refused step thrown, a finished session let go, and the bytes its `Range` keeps. */
  const answerOf = (session: OpenSession, response: GaxiosResponse<unknown>): ChunkAnswer => {
    if (refusedStep(response.status)) throw statusFailure(response.status);
    // Finished before its `Range` is read: a finished session is never sent a cancel.
    if (response.status === 200 || response.status === 201) session.open = false;
    return { status: response.status, kept: keptOf(response.headers.get("range")) };
  };

  /** `sendChunk`, and with `wrong` the last chunk with a wrong MD5. */
  const send = async (handle: ResumableSession, data: Uint8Array, last: boolean, wrong: boolean) => {
    const session = sessionOf(handle);
    const bytes = Buffer.from(data);
    const end = session.offset + bytes.byteLength - 1;
    const headers: Record<string, string> = {
      "content-length": String(bytes.byteLength),
      "content-range": `bytes ${session.offset}-${end}/${last ? end + 1 : "*"}`,
    };
    if (last) {
      const sum = session.md5.copy().update(bytes);
      // A wrong MD5 is of these bytes and one more.
      if (wrong) sum.update(Uint8Array.of(0));
      headers["x-goog-hash"] = `md5=${sum.digest("base64")}`;
    }
    // A chunk carries bytes: no limit, as the adapter's.
    const response = await ask({ method: "PUT", url: session.uri, headers, data: bytes, responseType: "text" });
    const answer: ChunkAnswer = answerOf(session, response);
    if (!last && answer.status === 308 && answer.kept === end + 1) {
      session.md5.update(bytes);
      session.offset = end + 1;
    }
    return answer;
  };

  return {
    async reasonOf412(key, data) {
      const name = own(key);
      const response = await ask({
        method: "POST",
        url: `${uploadUrl}?uploadType=media&name=${escape(name)}&ifGenerationMatch=0`,
        headers: { "content-type": "application/octet-stream" },
        data: Buffer.from(data),
        responseType: "text",
      });
      return { status: response.status, reason: response.status === 412 ? reasonOf(response.data) : null };
    },

    async countUnderRoot() {
      return (await namesUnder(`${FIRST_DEPLOYMENT_KEY_ROOT}/`)).length;
    },

    async runKeys() {
      const names = await namesUnder(`${FIRST_DEPLOYMENT_KEY_ROOT}/${options.run}/`);
      if (!names.every((name) => isFirstDeploymentKey(options.run, name))) {
        throw new GoogleCloudStorageError("STORAGE_UNEXPECTED_ANSWER");
      }
      return names;
    },

    async putWithWrongMd5(key) {
      const name = own(key);
      const wrong = createHash("md5").update(Uint8Array.of(2, 2, 2)).digest("base64");
      // A write carries bytes: no limit, as the adapter's.
      const response = await ask({
        method: "POST",
        url: `${uploadUrl}?uploadType=media&name=${escape(name)}&ifGenerationMatch=0`,
        headers: { "content-type": "application/octet-stream", "content-length": "3", "x-goog-hash": `md5=${wrong}` },
        data: Buffer.from([1, 1, 1]),
        responseType: "text",
      });
      if (refusedStep(response.status)) throw statusFailure(response.status);
      return { status: response.status };
    },

    async whenRefused(key) {
      const name = own(key);
      const chunk = GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES;
      const body = Readable.from(
        (function* (): Generator<Buffer> {
          for (let sent = 0; sent < REFUSED_WRITE_BYTES; sent += chunk) yield Buffer.alloc(chunk, 7);
        })(),
        { objectMode: false },
      );
      try {
        // A stream: the answer is had at its headers, before its body is read.
        const response = await ask({
          method: "POST",
          url: `${uploadUrl}?uploadType=media&name=${escape(name)}&ifGenerationMatch=0`,
          headers: { "content-type": "application/octet-stream", "content-length": String(REFUSED_WRITE_BYTES) },
          data: body,
          responseType: "stream",
        });
        // Ended once the request has read its every byte; what the connection did with them is not seen here.
        const whole = body.readableEnded;
        const answer: unknown = response.data;
        if (answer instanceof Readable) answer.destroy();
        if (refusedStep(response.status)) throw statusFailure(response.status);
        return { status: response.status, whole };
      } finally {
        body.destroy();
      }
    },

    async startResumable(key) {
      const name = own(key);
      const response = await ask({
        method: "POST",
        url: `${uploadUrl}?uploadType=resumable&name=${escape(name)}&ifGenerationMatch=0`,
        headers: { "content-length": "0", "x-upload-content-type": "application/octet-stream" },
        responseType: "text",
        timeout: GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
      });
      if (response.status === 412) return { status: 412, location: false, session: null };
      if (response.status === 404) throw new GoogleCloudStorageError("STORAGE_BUCKET_MISSING");
      if (response.status !== 200) throw statusFailure(response.status);
      let uri: string;
      try {
        uri = sessionUri(uploadUrl, response.headers.get("location"));
      } catch {
        // Refused by the adapter's own rule: nothing is sent there, and nothing of it is kept but its count.
        refusedStarts += 1;
        return { status: 200, location: false, session: null };
      }
      const handle = Object.freeze(Object.create(null) as ResumableSession);
      const session: OpenSession = { uri, offset: 0, md5: createHash("md5"), open: true };
      sessions.set(handle, session);
      opened.push(session);
      return { status: 200, location: true, session: handle };
    },

    async sendChunk(handle, data, last) {
      return send(handle, data, last, false);
    },

    async sendLastWithWrongMd5(handle, data) {
      return send(handle, data, true, true);
    },

    async queryStatus(handle) {
      const session = sessionOf(handle);
      const response = await ask({
        method: "PUT",
        url: session.uri,
        headers: { "content-length": "0", "content-range": "bytes */*" },
        responseType: "text",
        timeout: GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
      });
      return answerOf(session, response);
    },

    async cancel(handle) {
      const session = sessionOf(handle);
      if (!session.open) throw new AppError("INTERNAL_ERROR", "Not a session open at the store");
      session.open = false;
      const response = await deleteOf(session);
      if (refusedStep(response.status)) throw statusFailure(response.status);
      return { status: response.status };
    },

    async cancelOpenSessions() {
      let cancelled = 0;
      let uncancelled = refusedStarts;
      refusedStarts = 0;
      for (const session of opened.splice(0)) {
        if (!session.open) continue;
        session.open = false;
        try {
          const response = await deleteOf(session);
          if ([499, 404, 410].includes(response.status)) cancelled += 1;
          else uncancelled += 1;
        } catch {
          // A cancel that failed in transit is counted, and its error, which can name the address, dropped.
          uncancelled += 1;
        }
      }
      return { cancelled, uncancelled };
    },
  };
}
