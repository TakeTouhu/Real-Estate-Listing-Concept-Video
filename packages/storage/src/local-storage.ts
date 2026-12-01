import {
  resolveObjectByteRange,
  type CreateOnlyWrite,
  type ObjectByteRange,
  type ObjectRead,
  type ObjectStorage,
  type SignedDownloadOptions,
  type SignedUrl,
} from "@app/domain";
import { signedStorageUrl } from "./signing";
import { assertNotProduction, type ProductionGuardOptions } from "./production-guard";

export interface LocalObjectStorageOptions extends ProductionGuardOptions {
  /** HMAC secret used to sign storage tokens. Server-side only. */
  readonly secret: string;
  /** Base path that serves signed objects, e.g. "/api/storage". */
  readonly basePath?: string;
  readonly now?: () => Date;
}

/**
 * In-process object storage used for local development and tests. It implements
 * the same {@link ObjectStorage} contract as the Google Cloud Storage adapter:
 * keys are opaque and organization-prefixed, and access is only granted
 * through short-lived, single-purpose signed URLs.
 *
 * In production the Google Cloud Storage adapter takes its place, without
 * touching domain code (ADR-0008, ADR-0054 Decision 1, ADR-0159).
 *
 * NOT PRODUCTION-SAFE: construction throws under NODE_ENV=production.
 */
export class LocalObjectStorage implements ObjectStorage {
  private readonly objects = new Map<string, Uint8Array>();
  private readonly secret: string;
  private readonly basePath: string;
  private readonly now: () => Date;

  constructor(options: LocalObjectStorageOptions) {
    assertNotProduction(
      "LocalObjectStorage",
      "objects are held in process memory, so uploads are lost on restart and are not shared between instances",
      "configure the Google Cloud Storage adapter",
      options,
    );
    this.secret = options.secret;
    this.basePath = options.basePath ?? "/api/storage";
    this.now = options.now ?? (() => new Date());
  }

  private signedUrl(
    key: string,
    purpose: "upload" | "download",
    ttlSeconds: number,
    attachmentFilename?: string,
  ): SignedUrl {
    const { secret, basePath } = this;
    return signedStorageUrl({ key, purpose, ttlSeconds, secret, basePath, now: this.now(), attachmentFilename });
  }

  // Both signed URLs go through `signStorageToken`, which refuses an
  // internal-only key (ADR-0074). The executor turns that refusal into a
  // rejected promise rather than a synchronous throw, as the port promises.
  createSignedUploadUrl(key: string, ttlSeconds: number): Promise<SignedUrl> {
    return new Promise((resolve) => resolve(this.signedUrl(key, "upload", ttlSeconds)));
  }

  createSignedDownloadUrl(key: string, ttlSeconds: number, options?: SignedDownloadOptions): Promise<SignedUrl> {
    return new Promise((resolve) =>
      resolve(this.signedUrl(key, "download", ttlSeconds, options?.attachmentFilename)),
    );
  }

  putObject(key: string, data: Uint8Array): Promise<void> {
    this.objects.set(key, Uint8Array.from(data));
    return Promise.resolve();
  }

  // One process, one map: the check and the set run with nothing between them, so the first write wins.
  putObjectIfAbsent(key: string, data: Uint8Array): Promise<CreateOnlyWrite> {
    if (this.objects.has(key)) return Promise.resolve({ kind: "ALREADY_EXISTS" });
    this.objects.set(key, Uint8Array.from(data));
    return Promise.resolve({ kind: "CREATED" });
  }

  getObject(key: string): Promise<Uint8Array | null> {
    const value = this.objects.get(key);
    return Promise.resolve(value ? Uint8Array.from(value) : null);
  }

  readObject(key: string, range: ObjectByteRange | null): Promise<ObjectRead> {
    const value = this.objects.get(key);
    if (value === undefined) return Promise.resolve({ kind: "ABSENT" });
    const size = value.byteLength;
    const bytes = resolveObjectByteRange(range, size);
    if (bytes === null) return Promise.resolve({ kind: "UNSATISFIABLE", size });
    // A copy, so nothing the reader does to what it is handed changes what is stored.
    const chunk = value.slice(bytes.start, bytes.start + bytes.length);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (chunk.byteLength > 0) controller.enqueue(chunk);
        controller.close();
      },
    });
    return Promise.resolve({ kind: "READ", size, start: bytes.start, length: bytes.length, body });
  }

  deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }

  exists(key: string): Promise<boolean> {
    return Promise.resolve(this.objects.has(key));
  }
}
