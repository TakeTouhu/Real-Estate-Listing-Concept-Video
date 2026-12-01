import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssetService,
  AuthService,
  managedCleanMasterKey,
  managedDeliverableOutputKey,
  managedGenerationOutputKey,
  OrganizationService,
  PropertyService,
  type ScanVerdict,
} from "@app/domain";
import {
  createTestDeps,
  everyOrganizationHasAPlan,
  InMemoryMediaAssetRepository,
  InMemoryPropertyRepository,
  noLeftoverOriginal,
} from "@app/domain/testing";
import { LocalObjectStorage, signStorageToken, type SignedPurpose } from "@app/storage";

/**
 * The signed storage routes never serve or accept the Clean Master (ADR-0074).
 *
 * Only the environment and the storage are stubbed; the routes run as they are.
 * A token for the master is made here with the signing secret but without the
 * signer, which refuses it, so the routes are tested against exactly what a
 * signer bypass would hand them: a valid signature over an internal key.
 */
const SECRET = "storage-signing-secret-for-routes";
const storage = vi.hoisted(() => ({ value: null as unknown }));
const assetService = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ STORAGE_SIGNING_SECRET: SECRET }) }));
vi.mock("@/lib/property", () => ({
  getPropertyServices: () => ({ storage: storage.value, assets: assetService.value }),
}));

const { GET: download, HEAD: downloadHead } = await import("@/app/api/storage/download/route");
const { PUT: upload } = await import("@/app/api/storage/upload/route");

const MASTER = managedCleanMasterKey({ organizationId: "org_a", deliverableVersionId: "gdv_1" });
const ASSET = "org/org_a/properties/prp_1/assets/ast_1/normalized.jpg";
const BYTES = new Uint8Array([7, 7, 7]);

function minted(key: string, purpose: SignedPurpose): string {
  const expires = Math.floor(Date.now() / 1000) + 60;
  const payload = Buffer.from(JSON.stringify([key, purpose, expires]), "utf8").toString("base64url");
  return `${payload}.${createHmac("sha256", SECRET).update(payload).digest("base64url")}`;
}

const url = (route: string, token: string) =>
  `http://localhost/api/storage/${route}?token=${encodeURIComponent(token)}`;

let local: LocalObjectStorage;

beforeEach(async () => {
  local = new LocalObjectStorage({ secret: SECRET });
  storage.value = local;
  await local.putObject(MASTER, BYTES);
  await local.putObject(ASSET, BYTES);
});

describe("the signed download route", () => {
  it("serves a customer's object for a valid token", async () => {
    const token = signStorageToken(
      { key: ASSET, purpose: "download", expiresAtSeconds: Math.floor(Date.now() / 1000) + 60 },
      SECRET,
    );
    const response = await download(new Request(url("download", token)));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it("never serves the Clean Master, answering as for a forged token", async () => {
    const response = await download(new Request(url("download", minted(MASTER, "download"))));
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Unauthorized");
  });
});

describe("a video through the signed download route (ADR-0115)", () => {
  const VIDEO = managedDeliverableOutputKey({ organizationId: "org_a", deliverableVersionId: "gdv_1" });
  const CLIP = new Uint8Array([10, 11, 12, 13, 14]);

  beforeEach(async () => {
    await local.putObject(VIDEO, CLIP);
  });

  function get(key: string, range?: string, more: Record<string, string> = {}): Promise<Response> {
    const headers = range === undefined ? more : { ...more, range };
    return download(new Request(url("download", minted(key, "download")), { headers }));
  }

  it("serves the whole video as one, privately, saying ranges are served", async () => {
    const response = await get(VIDEO);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "video/mp4",
      "content-length": "5",
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    });
    expect(response.headers.get("content-range")).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(CLIP);
  });

  it("serves the bytes a range names, as part of the video", async () => {
    const middle = await get(VIDEO, "bytes=1-2");
    expect(middle.status).toBe(206);
    expect(middle.headers.get("content-range")).toBe("bytes 1-2/5");
    expect(middle.headers.get("content-length")).toBe("2");
    expect(middle.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await middle.arrayBuffer())).toEqual(new Uint8Array([11, 12]));
    const last = await get(VIDEO, "bytes=-2");
    expect(last.status).toBe(206);
    expect(last.headers.get("content-range")).toBe("bytes 3-4/5");
    expect(new Uint8Array(await last.arrayBuffer())).toEqual(new Uint8Array([13, 14]));
    const rest = await get(VIDEO, "bytes=0-");
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-range")).toBe("bytes 0-4/5");
  });

  it("answers a range past the end, or an empty suffix, with the video's size and no bytes", async () => {
    for (const range of ["bytes=5-", "bytes=-0"]) {
      const response = await get(VIDEO, range);
      expect(response.status).toBe(416);
      expect(response.headers.get("content-range")).toBe("bytes */5");
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.text()).toBe("");
    }
  });

  it("serves the whole video for a range made conditional, as it sends nothing to meet", async () => {
    const response = await get(VIDEO, "bytes=1-2", { "if-range": '"anything"' });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-range")).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(CLIP);
  });

  it("serves an empty object whole for a suffix, and refuses it a start", async () => {
    await local.putObject(VIDEO, new Uint8Array(0));
    const suffix = await get(VIDEO, "bytes=-3");
    expect(suffix.status).toBe(200);
    expect(suffix.headers.get("content-length")).toBe("0");
    expect(suffix.headers.get("content-range")).toBeNull();
    expect(await suffix.text()).toBe("");
    const start = await get(VIDEO, "bytes=0-");
    expect(start.status).toBe(416);
    expect(start.headers.get("content-range")).toBe("bytes */0");
  });

  it("serves the whole video for a range it does not serve", async () => {
    for (const range of ["bytes=4-1", "bytes=0-1,3-4"]) {
      const response = await get(VIDEO, range);
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(CLIP);
    }
  });

  it("answers not found for a video no longer stored, and unauthorized without a token, never cached", async () => {
    await local.deleteObject(VIDEO);
    for (const response of [await get(VIDEO), await get(VIDEO, "bytes=0-1")]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    const tokenless = await download(new Request("http://localhost/api/storage/download"));
    expect(tokenless.status).toBe(401);
    expect(tokenless.headers.get("cache-control")).toBe("private, no-store");
  });

  it("never serves a scene video, answering as for a forged token", async () => {
    const scene = managedGenerationOutputKey({ organizationId: "org_a", attemptId: "sgen_1" });
    await local.putObject(scene, CLIP);
    const response = await get(scene);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Unauthorized");
  });
});

describe("a download saved under a name (ADR-0118)", () => {
  const VIDEO = managedDeliverableOutputKey({ organizationId: "org_a", deliverableVersionId: "gdv_1" });
  const CLIP = new Uint8Array([10, 11, 12, 13, 14]);
  const NAME = "渋谷 Harbour View (1).mp4";
  const DISPOSITION =
    `attachment; filename="__ Harbour View (1).mp4"; ` +
    `filename*=UTF-8''%E6%B8%8B%E8%B0%B7%20Harbour%20View%20%281%29.mp4`;

  beforeEach(async () => {
    await local.putObject(VIDEO, CLIP);
  });

  async function named(key = VIDEO): Promise<string> {
    return (await local.createSignedDownloadUrl(key, 60, { attachmentFilename: NAME })).url;
  }

  it("is served as an attachment under its name, whole or a range at a time, and to HEAD", async () => {
    const whole = await download(new Request(`http://localhost${await named()}`));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-disposition")).toBe(DISPOSITION);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(CLIP);
    const part = await download(new Request(`http://localhost${await named()}`, { headers: { range: "bytes=1-2" } }));
    expect(part.status).toBe(206);
    expect(part.headers.get("content-disposition")).toBe(DISPOSITION);
    const head = await downloadHead(new Request(`http://localhost${await named()}`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-disposition")).toBe(DISPOSITION);
  });

  it("is served to be shown when its link names no file", async () => {
    const { url: plain } = await local.createSignedDownloadUrl(VIDEO, 60);
    const shown = await download(new Request(`http://localhost${plain}`));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-disposition")).toBeNull();
  });

  it("names nothing in an answer that serves nothing", async () => {
    const outside = await download(new Request(`http://localhost${await named()}`, { headers: { range: "bytes=9-" } }));
    expect(outside.status).toBe(416);
    expect(outside.headers.get("content-disposition")).toBeNull();
    await local.deleteObject(VIDEO);
    const gone = await download(new Request(`http://localhost${await named()}`));
    expect(gone.status).toBe(404);
    expect(gone.headers.get("content-disposition")).toBeNull();
  });
});

describe("what the signed download route holds open (ADR-0115)", () => {
  const VIDEO = managedDeliverableOutputKey({ organizationId: "org_a", deliverableVersionId: "gdv_1" });
  const CLIP = new Uint8Array([10, 11, 12, 13, 14]);
  let cancelled: number;

  beforeEach(async () => {
    await local.putObject(VIDEO, CLIP);
    cancelled = 0;
    // Each body the store hands out says when it is let go.
    const read = local.readObject.bind(local);
    vi.spyOn(local, "readObject").mockImplementation(async (key, range) => {
      const result = await read(key, range);
      if (result.kind !== "READ") return result;
      const reader = result.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        async cancel(reason) {
          cancelled += 1;
          await reader.cancel(reason);
        },
      });
      return { ...result, body };
    });
  });

  const request = (init: RequestInit = {}) => new Request(url("download", minted(VIDEO, "download")), init);

  it("answers HEAD as it answers GET, without the body, which it lets go", async () => {
    const whole = await downloadHead(request({ method: "HEAD" }));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-length")).toBe("5");
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.body).toBeNull();
    const part = await downloadHead(request({ method: "HEAD", headers: { range: "bytes=1-2" } }));
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 1-2/5");
    expect(part.body).toBeNull();
    expect(cancelled).toBe(2);
    const forged = await downloadHead(new Request(url("download", minted(MASTER, "download")), { method: "HEAD" }));
    expect(forged.status).toBe(401);
    expect(forged.body).toBeNull();
  });

  it("lets the body go when the client left before it is sent, or leaves after the answer", async () => {
    await download(request({ signal: AbortSignal.abort() }));
    expect(cancelled).toBe(1);
    const leaving = new AbortController();
    const answered = await download(request({ signal: leaving.signal }));
    expect(answered.status).toBe(200);
    expect(cancelled).toBe(1);
    leaving.abort();
    await vi.waitFor(() => expect(cancelled).toBe(2));
  });

  it("leaves a body being sent to what sends it, and lets nothing go once it is sent", async () => {
    const leaving = new AbortController();
    const response = await download(request({ signal: leaving.signal }));
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("expected a body");
    leaving.abort();
    expect((await reader.read()).value).toEqual(CLIP);
    expect((await reader.read()).done).toBe(true);
    expect(cancelled).toBe(0);
  });
});

describe("the signed upload route", () => {
  it("never writes over the Clean Master", async () => {
    const response = await upload(
      new Request(url("upload", minted(MASTER, "upload")), { method: "PUT", body: new Uint8Array([9]) }),
    );
    expect(response.status).toBe(401);
    expect(await local.getObject(MASTER)).toEqual(BYTES);
  });
});

/**
 * One link, one write (the CTO's decision 1, ADR-0197). The route runs the real AssetService over in-memory
 * repositories and the in-memory store. Each refusal leaves the stored object as it was: absent stays absent.
 */
describe("one link, one write", () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const OTHER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9]);
  let verdict: ScanVerdict;
  let f: {
    readonly orgId: string;
    readonly ownerId: string;
    readonly propertyId: string;
    readonly assets: AssetService;
    readonly properties: PropertyService;
    readonly assetRepo: InMemoryMediaAssetRepository;
  };

  beforeEach(async () => {
    verdict = "CLEAN";
    const deps = createTestDeps();
    const auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
    const owner = await auth.register({ email: "o@e.com", password: "password-123456", name: "Owner" });
    const { organization } = await new OrganizationService(deps).createOrganization(owner.id, { name: "Acme" });
    const assetRepo = new InMemoryMediaAssetRepository(deps.clock);
    const propertyRepo = new InMemoryPropertyRepository(deps.clock, deps.repos, assetRepo);
    const common = { identity: deps, properties: propertyRepo, assets: assetRepo, clock: deps.clock, ids: deps.ids };
    const properties = new PropertyService(common);
    const assets = new AssetService({
      ...common,
      storage: local,
      scanner: { scan: () => Promise.resolve({ verdict }) },
      images: {
        process: () =>
          Promise.resolve({
            normalized: new Uint8Array([1]),
            normalizedMimeType: "image/jpeg",
            thumbnail: new Uint8Array([2]),
            thumbnailMimeType: "image/webp",
            width: 1600,
            height: 1200,
            perceptualHash: "0f0f0f0f0f0f0f0f",
          }),
      },
      subscriptions: everyOrganizationHasAPlan(),
      log: noLeftoverOriginal,
    });
    assetService.value = assets;
    const property = await properties.create(owner.id, {
      organizationId: organization.id,
      name: "Harbour View",
      propertyType: "HOUSE",
      rightsConfirmed: true,
    });
    f = { orgId: organization.id, ownerId: owner.id, propertyId: property.id, assets, properties, assetRepo };
  });

  const link = (declaredSizeBytes = JPEG.length) =>
    f.assets.requestUpload(f.ownerId, {
      organizationId: f.orgId,
      propertyId: f.propertyId,
      originalFilename: "room.jpg",
      declaredSizeBytes,
    });
  const put = (signed: string, body: Uint8Array) =>
    upload(new Request(`http://localhost${signed}`, { method: "PUT", body }));
  const expiredAnswer = async () =>
    (await upload(new Request(url("upload", "forged.token"), { method: "PUT", body: JPEG }))).json();

  /** Refused as an expired link is, with the object at the key left as it was. */
  async function refusedAsExpired(signed: string, key: string): Promise<void> {
    const before = await local.getObject(key);
    const response = await put(signed, OTHER);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(await expiredAnswer());
    expect(await local.getObject(key)).toEqual(before);
  }

  it("writes nothing for a valid token whose key no photo waits for", async () => {
    await refusedAsExpired(url("upload", minted(ASSET, "upload")).slice("http://localhost".length), ASSET);
    expect(await local.getObject(ASSET)).toEqual(BYTES);
  });

  it("stores a waiting photo's bytes once; a second PUT is answered 409 and replaces nothing", async () => {
    const { asset, upload: signed } = await link();
    expect((await put(signed.url, JPEG)).status).toBe(200);
    const again = await put(signed.url, OTHER);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: { code: "VALIDATION_FAILED" } });
    expect(await local.getObject(asset.storageKey)).toEqual(JPEG);
  });

  it("refuses a PUT after READY", async () => {
    const { asset, upload: signed } = await link();
    await put(signed.url, JPEG);
    expect((await f.assets.completeUpload(f.ownerId, f.orgId, asset.id)).asset.status).toBe("READY");
    await refusedAsExpired(signed.url, asset.storageKey);
    expect(await local.getObject(asset.storageKey)).toEqual(JPEG);
  });

  it.each([
    ["REJECTED", "CLEAN", new Uint8Array([1, 2, 3, 4])],
    ["QUARANTINED", "INFECTED", JPEG],
  ] as const)("refuses a PUT after %s, so the deleted original stays gone", async (status, scan, bytes) => {
    verdict = scan;
    const { asset, upload: signed } = await link();
    await put(signed.url, bytes);
    expect((await f.assets.completeUpload(f.ownerId, f.orgId, asset.id)).asset.status).toBe(status);
    await refusedAsExpired(signed.url, asset.storageKey);
    expect(await local.getObject(asset.storageKey)).toBeNull();
  });

  it("refuses a PUT after DELETION_PENDING", async () => {
    const { asset, upload: signed } = await link();
    await f.assets.requestDeletion(f.ownerId, f.orgId, asset.id);
    await refusedAsExpired(signed.url, asset.storageKey);
    expect(await local.getObject(asset.storageKey)).toBeNull();
  });

  it("refuses a PUT to a deleted Property, even one whose photos were not yet marked", async () => {
    const { asset, upload: signed } = await link();
    // The photo left unmarked, as one linked while the Property's deletion saved is
    // (docs/decisions/TODO.md, "Open in PT-3c2: a photo linked while its Property's deletion saves stays unmarked").
    const unmarked = f.assetRepo.snapshot();
    await f.properties.remove(f.ownerId, f.orgId, f.propertyId);
    f.assetRepo.restore(unmarked);
    expect((await f.assetRepo.findById(f.orgId, asset.id))?.status).toBe("PENDING_UPLOAD");
    await refusedAsExpired(signed.url, asset.storageKey);
    expect(await local.getObject(asset.storageKey)).toBeNull();
  });

  it("answers a body larger than declared 413 and stores nothing; the declared size itself is stored", async () => {
    const { asset, upload: signed } = await link(JPEG.length - 1);
    const response = await put(signed.url, JPEG);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: { code: "VALIDATION_FAILED" } });
    expect(await local.getObject(asset.storageKey)).toBeNull();
    expect((await put(signed.url, JPEG.slice(1))).status).toBe(200);
  });

  it("lets a retried link write: the retry removes the stored original before it signs", async () => {
    const { asset, upload: first } = await link();
    await put(first.url, OTHER);
    const { upload: second } = await f.assets.retryUpload(f.ownerId, f.orgId, asset.id);
    expect(await local.getObject(asset.storageKey)).toBeNull();
    expect((await put(second.url, JPEG)).status).toBe(200);
    expect(await local.getObject(asset.storageKey)).toEqual(JPEG);
    expect((await f.assets.completeUpload(f.ownerId, f.orgId, asset.id)).asset.status).toBe("READY");
  });

  it("answers a failure to read the row or store the bytes with the error envelope's 500", async () => {
    const { asset, upload: signed } = await link();
    vi.spyOn(f.assets, "receiveUpload").mockRejectedValueOnce(new Error("database down"));
    const response = await put(signed.url, JPEG);
    expect(response.status).toBe(500);
    const { error } = (await response.json()) as { error: Record<string, unknown> };
    expect(error).toMatchObject({ code: "INTERNAL_ERROR", message: "Unexpected error", details: {} });
    expect(typeof error.requestId).toBe("string");
    expect(await local.getObject(asset.storageKey)).toBeNull();
  });
});
