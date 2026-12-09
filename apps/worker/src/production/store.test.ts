import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppError, GOOGLE_CLOUD_STORAGE_ORIGIN, loadWorkerEnv, type WorkerEnv } from "@app/shared";
import { NonProductionAdapterError, verifyStorageToken } from "@app/storage";
import type { GoogleCloudStorageOptions, GoogleCloudStorageViews } from "@app/storage/google-cloud-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerStore, type WorkerStoreEnv } from "./store";

/**
 * The production worker's store (ADR-0238). Every view is built, never asked: building one asks nothing of the store
 * or the metadata server, so no request leaves the process. The factory's choice is read from a spy on it.
 */
const factory = vi.hoisted(() => ({
  calls: [] as GoogleCloudStorageOptions[],
  standIn: null as ((options: GoogleCloudStorageOptions) => GoogleCloudStorageViews) | null,
}));
vi.mock("@app/storage/google-cloud-storage", async (importOriginal) => {
  const real = await importOriginal<typeof import("@app/storage/google-cloud-storage")>();
  return {
    ...real,
    createGoogleCloudStorageViews: (options: GoogleCloudStorageOptions) => {
      factory.calls.push(options);
      return (factory.standIn ?? real.createGoogleCloudStorageViews)(options);
    },
  };
});

const BUCKET = "vtavision-objects";
const TLS = "?sslmode=require&sslaccept=strict&sslcert=/etc/ssl/ca.pem";
const WEB_SECRET = "storage-signing-secret-of-the-web-app";
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: `postgresql://worker@db.internal:5432/vtv${TLS}`,
  GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET,
  // The pass's settings and the lease and retry settings, as fixtures: no value here is the owner's (ADR-0241,
  // ADR-0242).
  RECONCILIATION_WINDOW_MS: "3600000",
  STALE_SUBMITTING_AFTER_MS: "900000",
  WORKER_PASS_ITEMS: "3",
  MEDIA_VALIDATION_LEASE_MS: "600000",
  MEDIA_VALIDATION_RETRY_DELAY_MS: "60000",
  COMPOSITION_LEASE_MS: "3600000",
  COMPOSITION_RETRY_DELAY_MS: "120000",
  DELIVERABLE_VALIDATION_LEASE_MS: "1200000",
  DELIVERABLE_VALIDATION_RETRY_DELAY_MS: "180000",
};
const ASSET = "org/org_1/properties/prp_1/assets/ast_1/normalized.jpg";

/** The worker's environment as its loader reads `settings`, the process's own NODE_ENV being `ambient`. */
function loaded(ambient: string, settings: Record<string, string>): WorkerEnv {
  vi.stubEnv("NODE_ENV", ambient);
  const result = loadWorkerEnv(settings);
  if (!result.ok) throw new Error("the test's environment does not parse");
  return result.env;
}

/** That `build` is refused before any view is built: with `CONFIGURATION_ERROR`, or with the error named. */
function refusedBeforeBuilding(build: () => unknown, refusal?: typeof NonProductionAdapterError): void {
  expect(build).toThrow(refusal ?? AppError);
  if (refusal === undefined) expect(build).toThrow(expect.objectContaining({ code: "CONFIGURATION_ERROR" }));
  expect(factory.calls).toEqual([]);
}

beforeEach(() => {
  factory.calls.length = 0;
  factory.standIn = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createWorkerStore (ADR-0238)", () => {
  it("builds Google's views once, at Google's origin, where both NODE_ENV values say production", () => {
    const store = createWorkerStore(loaded("production", PRODUCTION));
    expect(factory.calls).toHaveLength(1);
    const [options] = factory.calls;
    expect(Object.keys(options ?? {}).sort()).toEqual(["bucket", "endpoint", "secret"]);
    expect(options).toMatchObject({ bucket: BUCKET, endpoint: GOOGLE_CLOUD_STORAGE_ORIGIN });
    expect(store.bucket).toBe(BUCKET);
    expect(Object.keys(store).sort()).toEqual(["bucket", "objectClient", "objectStorage"]);
  });

  it("signs with a random secret of its own, never a configured one", () => {
    const env = loaded("production", { ...PRODUCTION, STORAGE_SIGNING_SECRET: WEB_SECRET });
    createWorkerStore(env);
    createWorkerStore(env);
    const [first, second] = factory.calls.map((options) => options.secret);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect([first, second]).not.toContain(WEB_SECRET);
  });

  it("makes links the web app's verifier refuses", async () => {
    const store = createWorkerStore(loaded("production", PRODUCTION));
    const tokenOf = (url: string) => new URL(url, "https://app.example.com").searchParams.get("token") ?? "";
    const signed = tokenOf((await store.objectStorage.createSignedDownloadUrl(ASSET, 60)).url);
    expect(verifyStorageToken(signed, WEB_SECRET, "download")).toBeNull();
    // The same key, signed under the web app's secret, is taken: the refusal is the secret's alone.
    const { createGoogleCloudStorageViews } = await import("@app/storage/google-cloud-storage");
    const endpoint = GOOGLE_CLOUD_STORAGE_ORIGIN;
    const web = createGoogleCloudStorageViews({ bucket: BUCKET, endpoint, secret: WEB_SECRET });
    const taken = tokenOf((await web.objectStorage.createSignedDownloadUrl(ASSET, 60)).url);
    expect(verifyStorageToken(taken, WEB_SECRET, "download")).toMatchObject({ key: ASSET, purpose: "download" });
  });

  it("calls no view method when it builds the views", () => {
    const touched: PropertyKey[] = [];
    const watched = <T extends object>(): T =>
      new Proxy({} as T, {
        get: (_, name) => {
          touched.push(name);
          return undefined;
        },
      });
    const views = { objectStorage: watched(), objectClient: watched() } as GoogleCloudStorageViews;
    factory.standIn = () => views;
    const store = createWorkerStore(loaded("production", PRODUCTION));
    expect(store.objectStorage).toBe(views.objectStorage);
    expect(store.objectClient).toBe(views.objectClient);
    expect(touched).toEqual([]);
  });

  it("is refused, before anything is built, where only one NODE_ENV value says production", () => {
    refusedBeforeBuilding(() => createWorkerStore(loaded("test", PRODUCTION)));
    const development: WorkerStoreEnv = { NODE_ENV: "development", GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET };
    vi.stubEnv("NODE_ENV", "production");
    refusedBeforeBuilding(() => createWorkerStore(development));
    vi.stubEnv("NODE_ENV", "development");
    refusedBeforeBuilding(() => createWorkerStore(development));
  });

  it("refuses any endpoint before building, as an emulator where either value says production", () => {
    const endpoints = [
      "http://127.0.0.1:4443",
      GOOGLE_CLOUD_STORAGE_ORIGIN,
      GOOGLE_CLOUD_STORAGE_ORIGIN.toUpperCase(),
      `${GOOGLE_CLOUD_STORAGE_ORIGIN}:443`,
    ];
    for (const endpoint of endpoints) {
      const withEndpoint = (NODE_ENV: WorkerStoreEnv["NODE_ENV"]): WorkerStoreEnv =>
        ({ NODE_ENV, GOOGLE_CLOUD_STORAGE_BUCKET: BUCKET, GOOGLE_CLOUD_STORAGE_ENDPOINT: endpoint });
      const pairs = [["production", "production"], ["production", "test"], ["test", "production"]] as const;
      for (const [ambient, configured] of pairs) {
        vi.stubEnv("NODE_ENV", ambient);
        refusedBeforeBuilding(() => createWorkerStore(withEndpoint(configured)), NonProductionAdapterError);
      }
      vi.stubEnv("NODE_ENV", "development");
      refusedBeforeBuilding(() => createWorkerStore(withEndpoint("development")));
    }
  });

  it("is refused, before anything is built, without a bucket", () => {
    vi.stubEnv("NODE_ENV", "production");
    refusedBeforeBuilding(() => createWorkerStore({ NODE_ENV: "production" }));
  });

  it("is not changed by a shared folder, given or in the process's environment", () => {
    vi.stubEnv("SHARED_STORAGE_DIR", "/tmp/vtavision-objects");
    createWorkerStore(loaded("production", { ...PRODUCTION, SHARED_STORAGE_DIR: "/tmp/vtavision-objects" }));
    expect(factory.calls).toHaveLength(1);
    expect(factory.calls[0]).toMatchObject({ bucket: BUCKET, endpoint: GOOGLE_CLOUD_STORAGE_ORIGIN });
    factory.calls.length = 0;
    refusedBeforeBuilding(() => createWorkerStore(loaded("test", { ...PRODUCTION, SHARED_STORAGE_DIR: "/tmp/x" })));
  });

  it("has one way to a store: Google's views, built once, on the process's own NODE_ENV", () => {
    const text = readFileSync(join(__dirname, "store.ts"), "utf8");
    const imports = [...text.matchAll(/^import[\s\S]*?from "([^"]+)";$/gm)].map((match) => match[1]);
    expect(imports).toEqual([
      "node:crypto",
      "@app/shared",
      "@app/storage/production-refusal",
      "@app/storage/google-cloud-storage",
    ]);
    expect(text.match(/createGoogleCloudStorageViews\(/g)).toHaveLength(1);
    expect(text.match(/process\.env\.\w+/g)).toEqual(["process.env.NODE_ENV"]);
    expect(text).not.toMatch(/STORAGE_SIGNING_SECRET|SHARED_STORAGE_DIR|basePath|endpoint: endpoint/);
    // The secret is never written anywhere: no console, no logger.
    expect(text).not.toMatch(/console\.|logger|\.(info|warn|error|debug|log)\(/);
  });
});
