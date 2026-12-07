import { Gaxios, type GaxiosOptions, type GaxiosResponse } from "gaxios";
import { isCanonicalStorageKey } from "@app/domain";
import { AppError, GOOGLE_CLOUD_STORAGE_ORIGIN, isCloudStorageBucketName } from "@app/shared";
import { METADATA_SERVER_ORIGIN, metadataAccessToken } from "../access-token";
import { googleCloudStorageClient } from "../client";
import {
  GOOGLE_CLOUD_STORAGE_MAX_KEY_BYTES,
  GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS,
  GoogleCloudStorageError,
  escape,
  originOf,
  statusFailure,
  transportCode,
} from "../google-cloud-storage";

/**
 * The first-deployment probe (ADR-0225): the few requests the first-deployment
 * checks send that the adapter's views cannot. A closed set of functions, each
 * with its own method and path; none takes a URL, a path or a method. Each
 * refuses, before any request, a key outside its run's prefix
 * `g1-checks/<run>/`; the two lists take no key, and list `g1-checks/` and
 * that prefix alone (PT-11a2). Its `ask` is its own, built as the adapter's
 * is: the adapter's client, and a token from the metadata server for Google's
 * origin alone; a transport's error is kept as its code alone.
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
}

export interface GoogleCloudStorageProbeOptions {
  readonly bucket: string;
  /** The store's origin, as the adapter takes it. */
  readonly endpoint: string;
  /** The run whose prefix every key must be under. */
  readonly run: string;
  readonly now?: () => Date;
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
  };
}
