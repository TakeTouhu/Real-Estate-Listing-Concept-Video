import { randomBytes } from "node:crypto";
import { AppError, GOOGLE_CLOUD_STORAGE_ORIGIN, type WorkerEnv } from "@app/shared";
import { assertNotProduction } from "@app/storage/production-refusal";
import {
  createGoogleCloudStorageViews,
  type GoogleCloudStorageViews,
} from "@app/storage/google-cloud-storage";

/**
 * The production worker's store (ADR-0238): Google's own Cloud Storage, and nothing else. No emulator, no folder and
 * no memory: development and CI run the development pipeline's store (ADR-0162).
 */
export interface WorkerStore extends GoogleCloudStorageViews {
  /** The bucket every step names, the one the views were built for. */
  readonly bucket: string;
}

/** The settings the worker's store reads. */
export type WorkerStoreEnv = Pick<
  WorkerEnv,
  "NODE_ENV" | "GOOGLE_CLOUD_STORAGE_BUCKET" | "GOOGLE_CLOUD_STORAGE_ENDPOINT"
>;

/**
 * Build the production worker's store: one set of Google's views, at Google's origin. Refused before anything is built
 * unless a bucket is set, no endpoint is, and both `NODE_ENV` values say production. An endpoint is refused with
 * `NonProductionAdapterError` where either value says production, as an emulator is (ADR-0159 Decision 2), and with
 * `CONFIGURATION_ERROR` elsewhere: the production worker has no emulator branch. Every other refusal is
 * `CONFIGURATION_ERROR`. The configured value comes through the schema; the ambient one is the process's own, read here
 * and never passed in, so neither vouches for the other (ADR-0237 Decision 4).
 *
 * The views sign with a secret made here at random and kept only inside them, never configured and never written: no
 * step signs a link, and one they signed is refused by the web app's verifier (ADR-0238 Decision 2). Building the
 * views asks nothing of the store or the metadata server; the token is asked at a view's first request.
 */
export function createWorkerStore(env: WorkerStoreEnv): WorkerStore {
  const { GOOGLE_CLOUD_STORAGE_BUCKET: bucket, GOOGLE_CLOUD_STORAGE_ENDPOINT: endpoint } = env;
  const ambient = process.env.NODE_ENV;
  if (endpoint !== undefined) {
    assertNotProduction(
      "GoogleCloudStorageEmulator",
      "the production worker's store is Google's own, never an emulator",
      "set GOOGLE_CLOUD_STORAGE_BUCKET alone, for Google's own Cloud Storage",
      { nodeEnv: ambient === "production" ? "production" : env.NODE_ENV },
    );
    throw new AppError("CONFIGURATION_ERROR", "The worker's store is Google's own, never an emulator");
  }
  if (env.NODE_ENV !== "production" || ambient !== "production") {
    throw new AppError("CONFIGURATION_ERROR", "Both NODE_ENV values must say production for the worker's store");
  }
  if (bucket === undefined) {
    throw new AppError("CONFIGURATION_ERROR", "The worker's store needs its bucket");
  }
  const secret = randomBytes(32).toString("base64url");
  return { bucket, ...createGoogleCloudStorageViews({ bucket, endpoint: GOOGLE_CLOUD_STORAGE_ORIGIN, secret }) };
}
