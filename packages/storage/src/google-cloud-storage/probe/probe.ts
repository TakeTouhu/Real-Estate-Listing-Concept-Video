import { Gaxios, type GaxiosOptions, type GaxiosResponse } from "gaxios";
import { isCanonicalStorageKey } from "@app/domain";
import { AppError, GOOGLE_CLOUD_STORAGE_ORIGIN, isCloudStorageBucketName } from "@app/shared";
import { METADATA_SERVER_ORIGIN, metadataAccessToken } from "../access-token";
import { googleCloudStorageClient } from "../client";
import {
  GOOGLE_CLOUD_STORAGE_MAX_KEY_BYTES,
  GoogleCloudStorageError,
  escape,
  originOf,
  transportCode,
} from "../google-cloud-storage";

/**
 * The first-deployment probe (ADR-0225): the few requests the first-deployment
 * checks send that the adapter's views cannot. A closed set of functions, each
 * with its own method and path; none takes a URL, a path or a method. Each
 * refuses, before any request, a key outside its run's prefix
 * `g1-checks/<run>/`. Its `ask` is its own, built as the adapter's is: the
 * adapter's client, and a token from the metadata server for Google's origin
 * alone; a transport's error is kept as its code alone.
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

export function createGoogleCloudStorageProbe(options: GoogleCloudStorageProbeOptions): GoogleCloudStorageProbe {
  if (!isCloudStorageBucketName(options.bucket) || !RUN.test(options.run)) {
    throw new AppError("CONFIGURATION_ERROR", "The probe needs a bucket named by Cloud Storage's rules and a run");
  }
  const origin = originOf(options.endpoint);
  const uploadUrl = `${origin}/upload/storage/v1/b/${escape(options.bucket)}/o`;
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
  };
}
