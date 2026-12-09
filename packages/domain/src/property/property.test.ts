import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthService } from "../identity/auth-service";
import { OrganizationService } from "../identity/organization-service";
import { MembershipService } from "../identity/membership-service";
import { createTestDeps, markEmailVerified, membershipTestOptions, type TestDeps } from "../testing/in-memory";
import {
  InMemoryMediaAssetRepository,
  InMemoryPropertyRepository,
} from "../testing/in-memory-property";
import { InMemoryStorageUsageReader } from "../testing/in-memory-storage-usage";
import { InMemoryUnitsReader, subscriptionFor } from "../testing/in-memory-units";
import { PropertyService } from "./property-service";
import {
  AssetService,
  DERIVATIVE_NOT_DELETED,
  IMAGE_NOT_PROCESSED,
  IMAGE_NOT_PROCESSED_REASON,
  LARGER_THAN_DECLARED_REASON,
  MALWARE_FOUND,
  NO_PLAN_UPLOAD_MESSAGE,
  ORIGINAL_NOT_DELETED,
  SCAN_NOT_COMPLETED_REASON,
  SEND_AGAIN_MESSAGE,
  STORAGE_FULL_READY_REASON,
  STORAGE_FULL_UPLOAD_MESSAGE,
  UPLOAD_ABANDONED,
  UPLOAD_NOT_FINISHED_REASON,
  mustSendAgain,
  type AssetServiceLog,
} from "./asset-service";
import { buildAssetStorageKey } from "./media";
import type { ImageProcessor, MalwareScanner, ObjectStorage, ProcessedImage, PropertyRepository } from "./ports";
import type { MediaAsset } from "./types";
import type { ScanVerdict } from "./ports";

const PASSWORD = "password-123456";
const JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0];

function jpegBytes(size = 2048): Uint8Array {
  const data = new Uint8Array(size);
  data.set(JPEG_HEADER, 0);
  for (let i = JPEG_HEADER.length; i < size; i += 1) data[i] = i % 251;
  return data;
}

/** Minimal in-memory ObjectStorage that records signed-URL requests. */
class FakeStorage implements ObjectStorage {
  readonly objects = new Map<string, Uint8Array>();
  readonly signed: { key: string; purpose: string; ttl: number }[] = [];
  createSignedUploadUrl(key: string, ttlSeconds: number) {
    this.signed.push({ key, purpose: "upload", ttl: ttlSeconds });
    return Promise.resolve({ url: `upload://${key}`, expiresAt: new Date(Date.now() + ttlSeconds * 1000) });
  }
  createSignedDownloadUrl(key: string, ttlSeconds: number) {
    this.signed.push({ key, purpose: "download", ttl: ttlSeconds });
    return Promise.resolve({ url: `download://${key}`, expiresAt: new Date(Date.now() + ttlSeconds * 1000) });
  }
  putObject(key: string, data: Uint8Array) {
    this.objects.set(key, data);
    return Promise.resolve();
  }
  putObjectIfAbsent(key: string, data: Uint8Array) {
    if (this.objects.has(key)) return Promise.resolve({ kind: "ALREADY_EXISTS" as const });
    this.objects.set(key, data);
    return Promise.resolve({ kind: "CREATED" as const });
  }
  getObject(key: string) {
    return Promise.resolve(this.objects.get(key) ?? null);
  }
  /** Keys this fake was asked to delete, and an optional injected failure. */
  readonly deleted: string[] = [];
  failDeleteFor?: (key: string) => boolean;
  readObject() {
    // Nothing these tests serve is read as a stream.
    return Promise.resolve({ kind: "ABSENT" as const });
  }
  deleteObject(key: string) {
    this.deleted.push(key);
    if (this.failDeleteFor?.(key)) return Promise.reject(new Error(`storage down for ${key}`));
    this.objects.delete(key);
    return Promise.resolve();
  }
  exists(key: string) {
    return Promise.resolve(this.objects.has(key));
  }
}

class FakeScanner implements MalwareScanner {
  /** How many times a scan actually ran — proves a lost guard stopped earlier. */
  scanned = 0;
  /** Set, the scan throws it instead of answering. */
  failure: Error | undefined = undefined;
  /** Set, the answer names it, as a signature's name. */
  detail: string | undefined = undefined;
  constructor(public verdict: ScanVerdict = "CLEAN") {}
  scan() {
    this.scanned += 1;
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const { verdict, detail } = this;
    return Promise.resolve(detail === undefined ? { verdict } : { verdict, detail });
  }
}

/** Deterministic processor: no native deps, controllable dimensions/hash. */
class FakeImageProcessor implements ImageProcessor {
  constructor(
    public width = 1600,
    public height = 1200,
    public hash = "0f0f0f0f0f0f0f0f",
    public shouldThrow = false,
  ) {}
  /** Count of real invocations, and a hook for interleaving a competing write. */
  processed = 0;
  onProcess?: () => Promise<void>;
  async process(): Promise<ProcessedImage> {
    this.processed += 1;
    if (this.onProcess) await this.onProcess();
    if (this.shouldThrow) return Promise.reject(new Error("corrupt image"));
    return Promise.resolve({
      normalized: new Uint8Array([1, 2, 3, 4]),
      normalizedMimeType: "image/jpeg",
      thumbnail: new Uint8Array([5, 6]),
      thumbnailMimeType: "image/webp",
      width: this.width,
      height: this.height,
      perceptualHash: this.hash,
    });
  }
}

interface Ctx {
  deps: TestDeps;
  properties: PropertyService;
  assets: AssetService;
  /** The repository itself, so a test can interleave a real deletion. */
  assetRepo: InMemoryMediaAssetRepository;
  propertyRepo: InMemoryPropertyRepository;
  storage: FakeStorage;
  scanner: FakeScanner;
  images: FakeImageProcessor;
  /** The organization's plan; set up with one (ADR-0194). */
  plans: InMemoryUnitsReader;
  /** Each line the service logged, with its fields (ADR-0196). */
  logged: { message: string; fields: Record<string, string> }[];
  /** Each warning the service logged, with its fields (ADR-0222). */
  warned: { message: string; fields: Record<string, string> }[];
  /** The service's log, whose methods a test may replace. */
  log: AssetServiceLog;
  ownerId: string;
  orgId: string;
}

async function setup(abandonAfterSeconds?: number): Promise<Ctx> {
  const deps = createTestDeps();
  const auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
  const orgs = new OrganizationService(deps);
  const assetRepo = new InMemoryMediaAssetRepository(deps.clock);
  const propertyRepo = new InMemoryPropertyRepository(deps.clock, deps.repos, assetRepo);
  assetRepo.abandonWith({ auditLogs: deps.repos.auditLogs, properties: propertyRepo });
  const storage = new FakeStorage();
  const scanner = new FakeScanner();
  const images = new FakeImageProcessor();

  const owner = await auth.register({ email: "o@example.com", name: "O", password: PASSWORD });
  const { organization } = await orgs.createOrganization(owner.id, { name: "Org One" });
  const plans = new InMemoryUnitsReader();
  plans.subscriptions.set(organization.id, subscriptionFor(organization.id));
  const logged: Ctx["logged"] = [];
  const warned: Ctx["warned"] = [];
  const log: AssetServiceLog = {
    warn: (message, fields) => warned.push({ message, fields }),
    error: (message, fields) => logged.push({ message, fields }),
  };

  return {
    logged,
    warned,
    log,
    deps,
    assetRepo,
    propertyRepo,
    storage,
    scanner,
    images,
    plans,
    ownerId: owner.id,
    orgId: organization.id,
    properties: new PropertyService({
      identity: deps,
      properties: propertyRepo,
      clock: deps.clock,
      ids: deps.ids,
    }),
    assets: new AssetService({
      identity: deps,
      properties: propertyRepo,
      assets: assetRepo,
      storage,
      scanner,
      images,
      clock: deps.clock,
      ids: deps.ids,
      subscriptions: plans,
      log,
      abandonAfterSeconds,
    }),
  };
}

describe("PropertyService CRUD", () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("creates, reads, lists, updates, and soft-deletes a property", async () => {
    const created = await ctx.properties.create(ctx.ownerId, {
      organizationId: ctx.orgId,
      name: "  Sunny Apartment  ",
      propertyType: "APARTMENT",
      rightsConfirmed: true,
    });
    expect(created.name).toBe("Sunny Apartment");
    expect(created.status).toBe("ACTIVE");

    expect((await ctx.properties.get(ctx.ownerId, ctx.orgId, created.id)).id).toBe(created.id);
    expect((await ctx.properties.list(ctx.ownerId, ctx.orgId)).length).toBe(1);

    const updated = await ctx.properties.update(ctx.ownerId, ctx.orgId, created.id, {
      name: "Renamed",
      description: "Nice",
    });
    expect(updated.name).toBe("Renamed");
    expect(updated.description).toBe("Nice");

    await ctx.properties.remove(ctx.ownerId, ctx.orgId, created.id);
    expect((await ctx.properties.list(ctx.ownerId, ctx.orgId)).length).toBe(0);
    await expect(ctx.properties.get(ctx.ownerId, ctx.orgId, created.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("requires the rights confirmation (mandatory product rule)", async () => {
    await expect(
      ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "No rights",
        propertyType: "HOUSE",
        rightsConfirmed: false,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("validates name and property type", async () => {
    await expect(
      ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "   ",
        propertyType: "HOUSE",
        rightsConfirmed: true,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("emits audit events for create/update/delete", async () => {
    const p = await ctx.properties.create(ctx.ownerId, {
      organizationId: ctx.orgId,
      name: "Audited",
      propertyType: "OFFICE",
      rightsConfirmed: true,
    });
    await ctx.properties.update(ctx.ownerId, ctx.orgId, p.id, { name: "Audited 2" });
    await ctx.properties.remove(ctx.ownerId, ctx.orgId, p.id);
    const actions = (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).map((a) => a.action);
    expect(actions).toContain("property.created");
    expect(actions).toContain("property.updated");
    expect(actions).toContain("property.deleted");
  });

  it("moves assets to DELETION_PENDING when the property is deleted (retention foundation)", async () => {
    const p = await ctx.properties.create(ctx.ownerId, {
      organizationId: ctx.orgId,
      name: "With assets",
      propertyType: "HOUSE",
      rightsConfirmed: true,
    });
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId: p.id,
      originalFilename: "a.jpg",
      declaredSizeBytes: 1000,
    });
    await ctx.properties.remove(ctx.ownerId, ctx.orgId, p.id);
    const list = await ctx.assets.list(ctx.ownerId, ctx.orgId, p.id);
    expect(list.find((a) => a.id === asset.id)?.status).toBe("DELETION_PENDING");
  });
});

describe("a Property's deletion in one commit (ADR-0202 Decision 5)", () => {
  let ctx: Ctx;
  let propertyId: string;
  const earlier = new Date("2025-12-01T00:00:00.000Z");
  const deletions = async () =>
    (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).filter((a) => a.action === "property.deleted");
  const photo = async (id: string, status: MediaAsset["status"], onProperty = propertyId) => {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId: onProperty,
      originalFilename: `${id}.jpg`,
      declaredSizeBytes: 1000,
    });
    return ctx.assetRepo.create({
      ...asset,
      id,
      status,
      deletionRequestedAt: status === "DELETION_PENDING" || status === "DELETED" ? earlier : null,
    });
  };

  beforeEach(async () => {
    ctx = await setup();
    const create = (name: string) =>
      ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name,
        propertyType: "HOUSE",
        rightsConfirmed: true,
      });
    propertyId = (await create("Harbor")).id;
    const other = (await create("Other")).id;
    for (const status of ["PENDING_UPLOAD", "PROCESSING", "READY", "DELETION_PENDING", "DELETED"] as const) {
      await photo(`ast_${status}`, status);
    }
    await photo("ast_other", "READY", other);
  });

  it("marks the Property and each photo not yet asked, with one audit entry", async () => {
    await ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId);
    expect((await ctx.propertyRepo.findById(ctx.orgId, propertyId))?.status).toBe("DELETED");
    const now = ctx.deps.clock.now();
    for (const status of ["PENDING_UPLOAD", "PROCESSING", "READY"]) {
      expect(await ctx.assetRepo.findById(ctx.orgId, `ast_${status}`)).toMatchObject({
        status: "DELETION_PENDING",
        deletionRequestedAt: now,
      });
    }
    expect(await ctx.assetRepo.findById(ctx.orgId, "ast_DELETION_PENDING")).toMatchObject({
      status: "DELETION_PENDING",
      deletionRequestedAt: earlier,
    });
    expect((await ctx.assetRepo.findById(ctx.orgId, "ast_DELETED"))?.status).toBe("DELETED");
    expect(await ctx.assetRepo.findById(ctx.orgId, "ast_other")).toMatchObject({
      status: "READY",
      deletionRequestedAt: null,
    });
    expect(await deletions()).toEqual([
      expect.objectContaining({
        actorUserId: ctx.ownerId,
        resourceType: "property",
        resourceId: propertyId,
        metadata: {},
      }),
    ]);
    await expect(ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await deletions()).toHaveLength(1);
  });

  it("writes nothing when its audit entry cannot be written, and a retry deletes it", async () => {
    const stored = async () => ({
      property: await ctx.propertyRepo.findById(ctx.orgId, propertyId),
      photos: await ctx.assetRepo.listByProperty(ctx.orgId, propertyId),
    });
    const before = await stored();
    vi.spyOn(ctx.deps.repos.auditLogs, "append").mockRejectedValueOnce(new Error("audit down"));
    await expect(ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId)).rejects.toThrow("audit down");
    expect(await stored()).toEqual(before);
    expect(await deletions()).toEqual([]);
    await ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId);
    expect((await ctx.propertyRepo.findById(ctx.orgId, propertyId))?.status).toBe("DELETED");
    expect(await deletions()).toHaveLength(1);
  });

  it("takes back only its own writes, keeping another Property's photo asked meanwhile", async () => {
    const asked = new Date("2025-12-02T00:00:00.000Z");
    vi.spyOn(ctx.deps.repos.auditLogs, "append").mockImplementationOnce(async () => {
      await ctx.assetRepo.requestDeletion(ctx.orgId, "ast_other", asked);
      throw new Error("audit down");
    });
    await expect(ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId)).rejects.toThrow("audit down");
    expect((await ctx.assetRepo.findById(ctx.orgId, "ast_READY"))?.status).toBe("READY");
    expect(await ctx.assetRepo.findById(ctx.orgId, "ast_other")).toMatchObject({
      status: "DELETION_PENDING",
      deletionRequestedAt: asked,
    });
  });
});

/**
 * The Property repository with a pause after its first read: `meanwhile` runs
 * there, as another request saving between this one's read and its write.
 */
function readThen(repo: InMemoryPropertyRepository, meanwhile: () => Promise<unknown>): PropertyRepository {
  let paused = false;
  return {
    create: (input, audit) => repo.create(input, audit),
    async findById(organizationId, id) {
      const read = await repo.findById(organizationId, id);
      if (!paused) {
        paused = true;
        await meanwhile();
      }
      return read;
    },
    listReachable: (reach) => repo.listReachable(reach),
    updateDetails: (organizationId, id, change) => repo.updateDetails(organizationId, id, change),
    markDeletedWithPhotos: (organizationId, id, requestedAt, audit) =>
      repo.markDeletedWithPhotos(organizationId, id, requestedAt, audit),
    assign: (organizationId, id, expected, next, audit) => repo.assign(organizationId, id, expected, next, audit),
  };
}

describe("a rename and a deletion saved meanwhile (ADR-0101)", () => {
  let ctx: Ctx;
  let propertyId: string;
  const service = (properties: PropertyRepository) =>
    new PropertyService({
      identity: ctx.deps,
      properties,
      clock: ctx.deps.clock,
      ids: ctx.deps.ids,
    });
  const actions = async () => (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).map((a) => a.action);
  const stored = () => ctx.propertyRepo.findById(ctx.orgId, propertyId);

  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Harbor",
        propertyType: "APARTMENT",
        description: "Sea view",
        rightsConfirmed: true,
      })
    ).id;
  });

  it("answers a rename as not found, and audits nothing, when the deletion saved after its read", async () => {
    const rename = service(readThen(ctx.propertyRepo, () => ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId)));
    await expect(rename.update(ctx.ownerId, ctx.orgId, propertyId, { name: "Too late" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await stored()).toMatchObject({ name: "Harbor", status: "DELETED" });
    expect(await actions()).not.toContain("property.updated");
  });

  it("keeps the new name when the rename saved after the deletion's read", async () => {
    const deletion = service(
      readThen(ctx.propertyRepo, () => ctx.properties.update(ctx.ownerId, ctx.orgId, propertyId, { name: "Renamed" })),
    );
    await deletion.remove(ctx.ownerId, ctx.orgId, propertyId);
    expect(await stored()).toMatchObject({ name: "Renamed", description: "Sea view", status: "DELETED" });
  });

  it("answers a second deletion as not found, with one audit entry", async () => {
    const second = service(readThen(ctx.propertyRepo, () => ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId)));
    await expect(second.remove(ctx.ownerId, ctx.orgId, propertyId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await actions()).filter((action) => action === "property.deleted")).toHaveLength(1);
  });

  it("writes only the fields a rename names, keeping one another rename changed", async () => {
    const rename = service(
      readThen(ctx.propertyRepo, () =>
        ctx.properties.update(ctx.ownerId, ctx.orgId, propertyId, { description: "Garden view" }),
      ),
    );
    const renamed = await rename.update(ctx.ownerId, ctx.orgId, propertyId, { name: "Harbor Point" });
    expect(renamed).toMatchObject({ name: "Harbor Point", description: "Garden view", status: "ACTIVE" });
    expect(await stored()).toEqual(renamed);
  });

  it("keeps the name, type and address another rename changed when this one changes the description", async () => {
    const rename = service(
      readThen(ctx.propertyRepo, () =>
        ctx.properties.update(ctx.ownerId, ctx.orgId, propertyId, {
          name: "Harbor Point",
          propertyType: "OFFICE",
          addressMasked: "Tokyo",
        }),
      ),
    );
    await rename.update(ctx.ownerId, ctx.orgId, propertyId, { description: "Garden view" });
    expect(await stored()).toMatchObject({
      name: "Harbor Point",
      propertyType: "OFFICE",
      addressMasked: "Tokyo",
      description: "Garden view",
    });
  });

  it("writes nothing for another organization's Property, as the database's write does", async () => {
    const before = await stored();
    expect(await ctx.propertyRepo.updateDetails("org_elsewhere", propertyId, { name: "Mine" })).toBeNull();
    const audit = {
      organizationId: "org_elsewhere",
      actorUserId: ctx.ownerId,
      action: "property.deleted",
      resourceType: "property",
      resourceId: propertyId,
      metadata: {},
    };
    expect(await ctx.propertyRepo.markDeletedWithPhotos("org_elsewhere", propertyId, new Date(), audit)).toBe(false);
    expect(await stored()).toEqual(before);
  });

  it("leaves a field passed as undefined as stored, as the database's write does", async () => {
    await ctx.propertyRepo.updateDetails(ctx.orgId, propertyId, { name: undefined, description: "Garden view" });
    expect(await stored()).toMatchObject({ name: "Harbor", description: "Garden view" });
  });
});

describe("upload lifecycle", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });

  async function uploadValid(filename = "photo.jpg") {
    const { asset, upload } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: filename,
      declaredSizeBytes: 2048,
    });
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    return { asset, upload };
  }

  it("issues a short-lived, tenant-scoped signed upload URL", async () => {
    const { asset, upload } = await uploadValid();
    expect(asset.status).toBe("PENDING_UPLOAD");
    expect(asset.storageKey.startsWith(`org/${ctx.orgId}/`)).toBe(true);
    expect(upload.url).toContain(asset.storageKey);
    const signed = ctx.storage.signed.at(-1);
    expect(signed?.purpose).toBe("upload");
    expect(signed?.ttl).toBeLessThanOrEqual(600);
  });

  it("completes the pipeline to READY with derivatives, dimensions, and pHash", async () => {
    const { asset } = await uploadValid();
    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(ready.status).toBe("READY");
    expect(ready.mimeType).toBe("image/jpeg");
    expect(ready.width).toBe(1600);
    expect(ready.height).toBe(1200);
    expect(ready.perceptualHash).toBe("0f0f0f0f0f0f0f0f");
    expect(ready.thumbnailKey).toContain("thumbnail.webp");
    expect(ready.storageKey).toContain("normalized.jpg");
    expect(await ctx.storage.exists(ready.storageKey)).toBe(true);
    expect(await ctx.storage.exists(ready.thumbnailKey!)).toBe(true);
  });

  it("sanitizes the client filename (path traversal)", async () => {
    const { asset } = await uploadValid("../../etc/passwd.jpg");
    expect(asset.originalFilename).toBe("passwd.jpg");
  });

  it("issues signed download URLs only for READY assets", async () => {
    const { asset } = await uploadValid();
    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    const url = await ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, ready.id, "thumbnail");
    expect(url.url).toContain("thumbnail");
    expect(ctx.storage.signed.at(-1)?.purpose).toBe("download");
  });

  it("denies a download URL for a REJECTED asset", async () => {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "not-an-image.jpg",
      declaredSizeBytes: 64,
    });
    // Content whose real type is not an allowed image is rejected.
    await ctx.storage.putObject(asset.storageKey, new Uint8Array(Buffer.from("<?php echo 1; ?>")));
    const { asset: rejected } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(rejected.status).toBe("REJECTED");

    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id, "thumbnail"),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("denies a download URL for a DELETION_PENDING asset", async () => {
    const { asset } = await uploadValid();
    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(ready.status).toBe("READY");
    // Downloadable while READY...
    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id),
    ).resolves.toBeDefined();

    // ...and denied once deletion has been requested.
    const pending = await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    expect(pending.status).toBe("DELETION_PENDING");
    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id, "thumbnail"),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("supports failed-upload recovery without creating a duplicate row", async () => {
    const { asset } = await uploadValid();
    ctx.images.shouldThrow = true;
    const failed = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(failed.asset.status).toBe("FAILED");

    ctx.images.shouldThrow = false;
    const retried = await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(retried.asset.id).toBe(asset.id);
    expect(retried.asset.status).toBe("PENDING_UPLOAD");

    await ctx.storage.putObject(retried.asset.storageKey, jpegBytes());
    const done = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(done.asset.status).toBe("READY");
    expect((await ctx.assets.list(ctx.ownerId, ctx.orgId, propertyId)).length).toBe(1);
  });

  it("flags near-duplicates via perceptual hash", async () => {
    const first = await uploadValid("one.jpg");
    await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, first.asset.id);
    const second = await uploadValid("two.jpg");
    const result = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, second.asset.id);
    expect(result.duplicateOf).toContain(first.asset.id);
  });

  it("requests deletion and stamps the deletion timestamp", async () => {
    const { asset } = await uploadValid();
    const deleted = await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    expect(deleted.status).toBe("DELETION_PENDING");
    expect(deleted.deletionRequestedAt).not.toBeNull();
  });

  it("emits audit events across the asset lifecycle", async () => {
    const { asset } = await uploadValid();
    await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    await ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id);
    await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    const actions = (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).map((a) => a.action);
    expect(actions).toContain("asset.upload_requested");
    expect(actions).toContain("asset.upload_completed");
    expect(actions).toContain("asset.ready");
    expect(actions).toContain("asset.download_url_issued");
    expect(actions).toContain("asset.deletion_requested");
  });
});

describe("upload security", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });

  async function request(declared = 2048) {
    return ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: declared,
    });
  }

  it("rejects content whose real type is not an allowed image (disguised upload)", async () => {
    const { asset } = await request();
    await ctx.storage.putObject(asset.storageKey, new Uint8Array(Buffer.from("<?php echo 1; ?>")));
    const { asset: result } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(result.status).toBe("REJECTED");
    expect(result.failureReason).toMatch(/Unsupported or mismatched/);
  });

  it("rejects an oversized declared size up front", async () => {
    await expect(request(200 * 1024 * 1024)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("rejects actual bytes over the size limit even if the client under-declared", async () => {
    const { asset } = await request(10);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(26 * 1024 * 1024));
    const { asset: result } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(result.status).toBe("REJECTED");
  });

  it("quarantines a file the malware scanner flags", async () => {
    const { asset } = await request();
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    ctx.scanner.verdict = "INFECTED";
    const { asset: result } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(result.status).toBe("QUARANTINED");
    // Quarantined content is never downloadable.
    await expect(
      ctx.assets.createDownloadUrl(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    const actions = (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).map((a) => a.action);
    expect(actions).toContain("asset.quarantined");
  });

  it("fails the asset when the scan cannot complete", async () => {
    const { asset } = await request();
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    ctx.scanner.verdict = "SCAN_FAILED";
    const { asset: result } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(result.status).toBe("FAILED");
  });

  it.each([
    ["throws", (scanner: FakeScanner) => (scanner.failure = new Error("connection lost"))],
    ["answers no verdict it knows", (scanner: FakeScanner) => (scanner.verdict = "MAYBE" as ScanVerdict)],
  ])("fails the asset, never leaving it SCANNING or processing it, when the scanner %s", async (_, misbehave) => {
    const { asset } = await request();
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    misbehave(ctx.scanner);
    const { asset: result } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect([result.status, result.failureReason]).toEqual(["FAILED", "Malware scan could not be completed"]);
    expect(ctx.images.processed).toBe(0);
    const actions = (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).map((a) => a.action);
    expect(actions).toContain("asset.failed");
  });

  it("enforces minimum and maximum image dimensions", async () => {
    const tiny = await request();
    await ctx.storage.putObject(tiny.asset.storageKey, jpegBytes());
    ctx.images.width = 100;
    ctx.images.height = 100;
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, tiny.asset.id)).asset.status).toBe(
      "REJECTED",
    );

    const huge = await request();
    await ctx.storage.putObject(huge.asset.storageKey, jpegBytes());
    ctx.images.width = 20000;
    ctx.images.height = 20000;
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, huge.asset.id)).asset.status).toBe(
      "REJECTED",
    );
  });

  it("enforces the per-property file-count limit", async () => {
    for (let i = 0; i < 20; i += 1) await request();
    await expect(request()).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("completes or relinks a failed photo only where a place is left (ADR-0165)", async () => {
    const failed: string[] = [];
    ctx.scanner.verdict = "SCAN_FAILED";
    for (let i = 0; i < 2; i += 1) {
      const { asset } = await request();
      await ctx.storage.putObject(asset.storageKey, jpegBytes());
      expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id)).asset.status).toBe("FAILED");
      failed.push(asset.id);
    }
    ctx.scanner.verdict = "CLEAN";
    // A failed photo holds no place: 19 more fit beside the two, and the first, tried again, takes the 20th.
    for (let i = 0; i < 19; i += 1) await request();
    const [first, second] = failed as [string, string];
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, first)).asset.status).toBe("READY");
    const full = { code: "VALIDATION_FAILED", message: "This property already has the maximum of 20 photos" };
    const scans = ctx.scanner.scanned;
    await expect(ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, second)).rejects.toMatchObject(full);
    await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, second)).rejects.toMatchObject(full);
    expect(ctx.scanner.scanned).toBe(scans);
    expect((await ctx.assetRepo.findById(ctx.orgId, second))?.status).toBe("FAILED");
  });

  it("completes a photo still waiting for its bytes at the limit: it already holds its place", async () => {
    const assets = [];
    for (let i = 0; i < 20; i += 1) assets.push((await request()).asset);
    const last = assets[19]!;
    await ctx.storage.putObject(last.storageKey, jpegBytes());
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, last.id)).asset.status).toBe("READY");
    const retried = await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, assets[0]!.id);
    expect(retried.asset.status).toBe("PENDING_UPLOAD");
  });

  it("rejects completing an upload with no stored object", async () => {
    const { asset } = await request();
    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("the sizes a photo keeps (ADR-0195)", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });

  const request = (declaredSizeBytes: number) =>
    ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes,
    });
  /** Declared, original, `sizeBytes` and thumbnail, in that order. */
  const sizes = (asset: MediaAsset | null) => [
    asset?.declaredSizeBytes,
    asset?.originalSizeBytes,
    asset?.sizeBytes,
    asset?.thumbnailSizeBytes,
  ];
  const stored = (id: string) => ctx.assetRepo.findById(ctx.orgId, id);

  it("stores the declared size at the link, and nothing else yet", async () => {
    const { asset } = await request(3000);
    expect(sizes(asset)).toEqual([3000, null, null, null]);
    expect(sizes(await stored(asset.id))).toEqual([3000, null, null, null]);
  });

  it("keeps the original's and the thumbnail's sizes at READY; sizeBytes is still the normalized copy's", async () => {
    const { asset } = await request(3000);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2048));
    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    // The fake processor writes a 4-byte normalized copy and a 2-byte thumbnail.
    expect([ready.status, ...sizes(ready)]).toEqual(["READY", 3000, 2048, 4, 2]);
    expect(sizes(await stored(asset.id))).toEqual([3000, 2048, 4, 2]);
  });

  it("keeps the original's size on a photo rejected after upload, with no thumbnail", async () => {
    const { asset } = await request(10);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(26 * 1024 * 1024));
    const { asset: rejected } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    const actual = 26 * 1024 * 1024;
    expect([rejected.status, ...sizes(rejected)]).toEqual(["REJECTED", 10, actual, actual, null]);
  });

  it("keeps NULL for an empty object's original, which the storage PUT refuses anyway", async () => {
    const { asset } = await request(10);
    await ctx.storage.putObject(asset.storageKey, new Uint8Array(0));
    const { asset: rejected } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect([rejected.status, ...sizes(rejected)]).toEqual(["REJECTED", 10, null, 0, null]);
  });

  it("never changes the declared size: not by a retry, a new file, or a write that names another", async () => {
    const { asset } = await request(3000);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2048));
    ctx.images.shouldThrow = true;
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id)).asset.status).toBe("FAILED");
    ctx.images.shouldThrow = false;
    const { asset: retried } = await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(sizes(retried)).toEqual([3000, 2048, 2048, null]);
    // A new file within the declared size: a larger one is rejected at completion (CTO call C6, ADR-0201).
    await ctx.storage.putObject(retried.storageKey, jpegBytes(2560));
    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(sizes(ready)).toEqual([3000, 2560, 4, 2]);

    const rewritten = await ctx.assetRepo.updateIfCurrent({ ...ready, declaredSizeBytes: 1 }, "READY");
    expect(rewritten?.declaredSizeBytes).toBe(3000);
  });

  it("the in-memory repository refuses a size that is not above 0, as migration 36's CHECKs do", async () => {
    const { asset } = await request(3000);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2048));
    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    const check = /size check violated/;
    await expect(ctx.assetRepo.updateIfCurrent({ ...ready, thumbnailSizeBytes: 0 }, "READY")).rejects.toThrow(check);
    await expect(ctx.assetRepo.updateIfCurrent({ ...ready, originalSizeBytes: -1 }, "READY")).rejects.toThrow(check);
    await expect(ctx.assetRepo.create({ ...ready, id: "ast_zero", declaredSizeBytes: 0 })).rejects.toThrow(check);
    expect(sizes(await stored(asset.id))).toEqual([3000, 2048, 4, 2]);
    expect(await stored("ast_zero")).toBeNull();
  });

  it.each([1.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "refuses a declared size of %s, making no row and signing nothing",
    async (declared) => {
      await expect(request(declared)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      expect(await ctx.assets.list(ctx.ownerId, ctx.orgId, propertyId)).toEqual([]);
      expect(ctx.storage.signed).toEqual([]);
    },
  );
});

describe("upload-rejected and quarantined originals are not kept (ADR-0196)", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });

  /** A photo whose bytes are stored, and the key of its original. */
  const uploaded = async (bytes = jpegBytes()) => {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2048,
    });
    await ctx.storage.putObject(asset.storageKey, bytes);
    const original = buildAssetStorageKey({
      organizationId: ctx.orgId,
      propertyId,
      assetId: asset.id,
      variant: "original",
      extension: "bin",
    });
    expect(asset.storageKey).toBe(original);
    return { id: asset.id, original };
  };
  /** Records the row's status each time a delete is asked: the refusal is written first (the CTO's call C12). */
  const statusAtDelete = (id: string) => {
    const seen: (string | undefined)[] = [];
    const remove = ctx.storage.deleteObject.bind(ctx.storage);
    ctx.storage.deleteObject = async (key) => {
      seen.push((await ctx.assetRepo.findById(ctx.orgId, id))?.status);
      return remove(key);
    };
    return seen;
  };
  const auditOf = async (id: string, action: string) =>
    (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).find(
      (entry) => entry.resourceId === id && entry.action === action,
    );

  it.each([
    ["over the size limit", () => jpegBytes(26 * 1024 * 1024), () => undefined],
    ["of a type not allowed", () => new Uint8Array(Buffer.from("<?php echo 1; ?>")), () => undefined],
    ["too small", () => jpegBytes(), (images: FakeImageProcessor) => (images.width = images.height = 100)],
    ["too large", () => jpegBytes(), (images: FakeImageProcessor) => (images.width = images.height = 20000)],
  ])("deletes the original of a photo rejected as %s, after its status, and audits it", async (_, bytes, set) => {
    const { id, original } = await uploaded(bytes());
    set(ctx.images);
    const seen = statusAtDelete(id);
    const { asset } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id);
    expect([asset.status, seen]).toEqual(["REJECTED", ["REJECTED"]]);
    expect([ctx.storage.deleted, await ctx.storage.exists(original)]).toEqual([[original], false]);
    expect((await auditOf(id, "asset.rejected"))?.metadata).toEqual({
      reason: asset.failureReason,
      originalDeleted: true,
    });
    expect(ctx.logged).toEqual([]);
  });

  it("deletes the original of a quarantined photo, after its status, and audits it", async () => {
    const { id, original } = await uploaded();
    ctx.scanner.verdict = "INFECTED";
    const seen = statusAtDelete(id);
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id)).asset.status).toBe("QUARANTINED");
    expect(seen).toEqual(["QUARANTINED"]);
    expect([ctx.storage.deleted, await ctx.storage.exists(original)]).toEqual([[original], false]);
    expect((await auditOf(id, "asset.quarantined"))?.metadata).toEqual({ originalDeleted: true });
  });

  it.each([
    ["READY", () => undefined],
    ["FAILED by the scanner", () => (ctx.scanner.verdict = "SCAN_FAILED")],
  ])("keeps the original of a photo %s", async (_, set) => {
    const { id, original } = await uploaded();
    set();
    await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id);
    expect([ctx.storage.deleted, await ctx.storage.exists(original)]).toEqual([[], true]);
  });

  it("still returns the refused photo when the delete fails, logging a code and the id, never the key", async () => {
    const { id, original } = await uploaded();
    ctx.scanner.verdict = "INFECTED";
    ctx.storage.failDeleteFor = (key) => key === original;
    const { asset } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id);
    expect([asset.status, (await ctx.assetRepo.findById(ctx.orgId, id))?.status]).toEqual([
      "QUARANTINED",
      "QUARANTINED",
    ]);
    expect(await ctx.storage.exists(original)).toBe(true);
    expect((await auditOf(id, "asset.quarantined"))?.metadata).toEqual({ originalDeleted: false });
    expect(ctx.logged).toEqual([
      {
        message: "An upload's refused original could not be deleted",
        fields: { code: ORIGINAL_NOT_DELETED, assetId: id },
      },
    ]);
    expect(JSON.stringify(ctx.logged)).not.toMatch(/original\.bin|org\/|storage down/);
  });

  it("still returns a rejected photo when the delete fails, and audits it as not deleted", async () => {
    const { id, original } = await uploaded();
    ctx.images.width = ctx.images.height = 100;
    ctx.storage.failDeleteFor = (key) => key === original;
    const { asset } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id);
    expect([asset.status, await ctx.storage.exists(original)]).toEqual(["REJECTED", true]);
    expect((await auditOf(id, "asset.rejected"))?.metadata).toEqual({
      reason: asset.failureReason,
      originalDeleted: false,
    });
    expect(ctx.logged).toEqual([
      {
        message: "An upload's refused original could not be deleted",
        fields: { code: ORIGINAL_NOT_DELETED, assetId: id },
      },
    ]);
  });

  it("deletes nothing when the refusal loses the photo to a deletion", async () => {
    const { id, original } = await uploaded();
    ctx.images.width = ctx.images.height = 100;
    ctx.images.onProcess = async () => {
      await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, id);
    };
    await expect(ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
    });
    expect([ctx.storage.deleted, await ctx.storage.exists(original)]).toEqual([[], true]);
  });
});

describe("a photo whose image could not be processed keeps no original (Owner call 2(b), ADR-0211)", () => {
  let ctx: Ctx;
  let id: string;
  let original: string;
  beforeEach(async () => {
    ctx = await setup();
    const propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2048,
    });
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    [id, original] = [asset.id, asset.storageKey];
  });
  const failedEntry = async () =>
    (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).find(
      (entry) => entry.resourceId === id && entry.action === "asset.failed",
    )?.metadata;
  const complete = () => ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id);

  it("deletes the original once FAILED is written, and audits it", async () => {
    ctx.images.shouldThrow = true;
    const seen: (string | undefined)[] = [];
    ctx.storage.failDeleteFor = () => {
      seen.push(ctx.assetRepo.snapshot().get(id)?.status);
      return false;
    };
    const { asset } = await complete();
    expect([asset.status, asset.failureReason, seen]).toEqual(["FAILED", IMAGE_NOT_PROCESSED_REASON, ["FAILED"]]);
    expect([ctx.storage.deleted, await ctx.storage.exists(original)]).toEqual([[original], false]);
    expect(await failedEntry()).toEqual({ reason: IMAGE_NOT_PROCESSED_REASON, originalDeleted: true });
    expect([mustSendAgain(asset), ctx.logged]).toEqual([true, []]);
  });

  it("keeps the original after a scanner outage, audited as before", async () => {
    ctx.scanner.failure = new Error("scanner down");
    const { asset } = await complete();
    expect([asset.failureReason, ctx.storage.deleted, await ctx.storage.exists(original)]).toEqual([
      SCAN_NOT_COMPLETED_REASON,
      [],
      true,
    ]);
    expect([await failedEntry(), mustSendAgain(asset)]).toEqual([{ reason: SCAN_NOT_COMPLETED_REASON }, false]);
  });

  it("still records FAILED when the delete fails, logging a code and the id, never the key", async () => {
    ctx.images.shouldThrow = true;
    ctx.storage.failDeleteFor = (key) => key === original;
    const { asset } = await complete();
    expect([asset.status, (await ctx.assetRepo.findById(ctx.orgId, id))?.status]).toEqual(["FAILED", "FAILED"]);
    expect(await failedEntry()).toEqual({ reason: IMAGE_NOT_PROCESSED_REASON, originalDeleted: false });
    expect(ctx.logged).toEqual([
      {
        message: "A failed photo's original could not be deleted",
        fields: { code: ORIGINAL_NOT_DELETED, assetId: id },
      },
    ]);
    expect(JSON.stringify(ctx.logged)).not.toMatch(/original\.bin|org\/|storage down/);
  });

  it("refuses completing it, even with its original left, until a retry's new link sends the file again", async () => {
    ctx.images.shouldThrow = true;
    ctx.storage.failDeleteFor = () => true;
    await complete();
    ctx.images.shouldThrow = false;
    ctx.storage.failDeleteFor = undefined;
    const [before, processed] = [await ctx.assetRepo.findById(ctx.orgId, id), ctx.images.processed];
    await expect(complete()).rejects.toMatchObject({ code: "VALIDATION_FAILED", message: SEND_AGAIN_MESSAGE });
    expect([await ctx.assetRepo.findById(ctx.orgId, id), ctx.images.processed]).toEqual([before, processed]);
    const { asset, upload } = await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, id);
    expect([asset.status, upload.url, await ctx.storage.exists(original)]).toEqual([
      "PENDING_UPLOAD",
      `upload://${original}`,
      false,
    ]);
    await ctx.storage.putObject(original, jpegBytes());
    expect((await complete()).asset.status).toBe("READY");
  });
});

describe("the two upload lines an alert counts (ADR-0222)", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });
  /** A photo whose bytes are stored, completed once: what it answered, its row and its audit entries. */
  const completed = async () => {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2048,
    });
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    const answered = (await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id)).asset;
    const row = await ctx.assetRepo.findById(ctx.orgId, asset.id);
    const entries = (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId))
      .filter((entry) => entry.resourceId === asset.id)
      .map(({ action, metadata }) => ({ action, metadata }));
    return {
      id: asset.id,
      key: asset.storageKey,
      outcome: {
        answered: [answered.status, answered.failureReason],
        stored: [row?.status, row?.failureReason],
        originalKept: await ctx.storage.exists(asset.storageKey),
        entries,
      },
    };
  };
  const infected = () => {
    ctx.scanner.verdict = "INFECTED";
    ctx.scanner.detail = "Test.Signature-1";
  };
  const notProcessed = () => {
    ctx.images.shouldThrow = true;
  };

  it.each([
    ["MALWARE_FOUND", infected, "The malware scan found an upload infected", MALWARE_FOUND, "QUARANTINED"],
    ["IMAGE_NOT_PROCESSED", notProcessed, "A photo could not be processed", IMAGE_NOT_PROCESSED, "FAILED"],
  ])("writes %s once, with its code and the asset's id alone", async (_, set, message, code, status) => {
    set();
    const { id, key, outcome } = await completed();
    expect(outcome.stored[0]).toBe(status);
    expect(ctx.warned).toEqual([{ message, fields: { code, assetId: id } }]);
    expect(Object.keys(ctx.warned[0]?.fields ?? {})).toEqual(["code", "assetId"]);
    const line = JSON.stringify(ctx.warned);
    for (const kept of ["Test.Signature-1", "corrupt image", key, ctx.orgId, propertyId, "photo.jpg"]) {
      expect(line).not.toContain(kept);
    }
    expect(ctx.logged).toEqual([]);
  });

  it.each([
    ["MALWARE_FOUND", infected],
    ["IMAGE_NOT_PROCESSED", notProcessed],
  ])("answers and stores the same when the logger throws on %s", async (_, set) => {
    set();
    const written = (await completed()).outcome;
    let calls = 0;
    ctx.log.warn = () => {
      calls += 1;
      throw new Error("log sink down");
    };
    const thrown = (await completed()).outcome;
    expect(thrown).toEqual(written);
    expect([calls, ctx.warned.length, ctx.logged]).toEqual([1, 1, []]);
  });

  it.each([
    ["READY", "READY", () => undefined],
    ["REJECTED", "REJECTED", () => (ctx.images.width = ctx.images.height = 100)],
    ["FAILED by the scanner", "FAILED", () => (ctx.scanner.verdict = "SCAN_FAILED")],
    ["FAILED by a scanner that throws", "FAILED", () => (ctx.scanner.failure = new Error("scanner down"))],
  ])("writes neither line for a photo %s", async (_, status, set) => {
    set();
    const { outcome } = await completed();
    expect(outcome.stored[0]).toBe(status);
    expect(ctx.warned).toEqual([]);
  });
});

describe("no plan, no upload (ADR-0194)", () => {
  let ctx: Ctx;
  let propertyId: string;
  const noPlan = { code: "VALIDATION_FAILED", message: NO_PLAN_UPLOAD_MESSAGE, details: { reason: "NO_PLAN" } };
  beforeEach(async () => {
    ctx = await setup();
    // Q3a: a Property needs no plan.
    ctx.plans.subscriptions.clear();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });
  const request = (organizationId = ctx.orgId) =>
    ctx.assets.requestUpload(ctx.ownerId, {
      organizationId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2048,
    });
  const refusals = async () =>
    (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId))
      .filter((e) => e.action === "asset.upload_refused")
      .map((e) => [e.actorUserId, e.resourceType, e.resourceId, e.metadata]);

  it("refuses a link with the reason, making no row, signing nothing, auditing once", async () => {
    await expect(request()).rejects.toMatchObject(noPlan);
    expect(NO_PLAN_UPLOAD_MESSAGE).toBe(
      "This organization has no plan yet, so photos cannot be uploaded. " +
        "VTaVision sets it up when your contract starts.",
    );
    expect([await ctx.assetRepo.listByProperty(ctx.orgId, propertyId), ctx.storage.signed]).toEqual([[], []]);
    expect(await refusals()).toEqual([
      [ctx.ownerId, "property", propertyId, { reason: "NO_PLAN", propertyId, operation: "request" }],
    ]);
  });

  it("checks the plan before the size and the Property's 20 places", async () => {
    const oversized = ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 26 * 1024 * 1024,
    });
    await expect(oversized).rejects.toMatchObject(noPlan);
    ctx.plans.subscriptions.set(ctx.orgId, subscriptionFor(ctx.orgId));
    for (let i = 0; i < 20; i += 1) await request();
    ctx.plans.subscriptions.clear();
    await expect(request()).rejects.toMatchObject(noPlan);
  });

  it("issues a link under a plan whose start is still ahead (Q1)", async () => {
    ctx.plans.subscriptions.set(ctx.orgId, subscriptionFor(ctx.orgId, new Date(Date.UTC(2099, 0, 1))));
    expect((await request()).asset.status).toBe("PENDING_UPLOAD");
    expect(await refusals()).toEqual([]);
  });

  it("answers a Property out of reach as not found, before and without the plan", async () => {
    const other = await new OrganizationService(ctx.deps).createOrganization(ctx.ownerId, { name: "Other" });
    await expect(request(other.organization.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await refusals()).toEqual([]);
  });

  for (const status of ["PENDING_UPLOAD", "FAILED"] as const) {
    /** A photo linked under a plan, its bytes stored, and then the plan gone. */
    async function unplanned() {
      ctx.plans.subscriptions.set(ctx.orgId, subscriptionFor(ctx.orgId));
      const { asset } = await request();
      await ctx.storage.putObject(asset.storageKey, jpegBytes());
      if (status === "FAILED") {
        // Failed by the scanner, so its original is kept and it can be completed again (ADR-0211).
        ctx.scanner.verdict = "SCAN_FAILED";
        expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id)).asset.status).toBe("FAILED");
        ctx.scanner.verdict = "CLEAN";
      }
      ctx.plans.subscriptions.clear();
      return { id: asset.id, before: await ctx.assetRepo.findById(ctx.orgId, asset.id) };
    }

    it(`refuses completing a ${status} photo before reading its bytes, then completes it under a plan`, async () => {
      const photo = await unplanned();
      const [reads, scans] = [vi.spyOn(ctx.storage, "getObject"), ctx.scanner.scanned];
      await expect(ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, photo.id)).rejects.toMatchObject(noPlan);
      expect([await ctx.assetRepo.findById(ctx.orgId, photo.id), ctx.scanner.scanned]).toEqual([photo.before, scans]);
      expect(reads).not.toHaveBeenCalled();
      expect(await refusals()).toEqual([
        [ctx.ownerId, "media_asset", photo.id, { reason: "NO_PLAN", propertyId, operation: "complete" }],
      ]);
      ctx.plans.subscriptions.set(ctx.orgId, subscriptionFor(ctx.orgId));
      expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, photo.id)).asset.status).toBe("READY");
    });

    it(`refuses retrying a ${status} photo, signing no link and leaving the row as it was`, async () => {
      const photo = await unplanned();
      const signed = ctx.storage.signed.length;
      await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id)).rejects.toMatchObject(noPlan);
      expect([await ctx.assetRepo.findById(ctx.orgId, photo.id), ctx.storage.signed.length]).toEqual([
        photo.before,
        signed,
      ]);
      expect(await refusals()).toEqual([
        [ctx.ownerId, "media_asset", photo.id, { reason: "NO_PLAN", propertyId, operation: "retry" }],
      ]);
    });
  }
});

describe("tenant isolation for properties and assets", () => {
  it("denies cross-tenant reads and writes for properties and assets", async () => {
    const a = await setup();
    // A second organization owned by a different user.
    const auth = new AuthService(a.deps, { sessionTtlSeconds: 3600 });
    const orgs = new OrganizationService(a.deps);
    const outsider = await auth.register({ email: "x@example.com", name: "X", password: PASSWORD });
    const { organization: otherOrg } = await orgs.createOrganization(outsider.id, { name: "Org Two" });

    const property = await a.properties.create(a.ownerId, {
      organizationId: a.orgId,
      name: "Private listing",
      propertyType: "HOUSE",
      rightsConfirmed: true,
    });
    const { asset } = await a.assets.requestUpload(a.ownerId, {
      organizationId: a.orgId,
      propertyId: property.id,
      originalFilename: "p.jpg",
      declaredSizeBytes: 1000,
    });

    // READ denial: outsider cannot list or read org1 resources.
    await expect(a.properties.list(outsider.id, a.orgId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.properties.get(outsider.id, a.orgId, property.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.assets.list(outsider.id, a.orgId, property.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.assets.createDownloadUrl(outsider.id, a.orgId, asset.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // WRITE denial: outsider cannot update, delete, upload, retry, or delete assets.
    await expect(
      a.properties.update(outsider.id, a.orgId, property.id, { name: "hacked" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.properties.remove(outsider.id, a.orgId, property.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.assets.requestUpload(outsider.id, {
        organizationId: a.orgId,
        propertyId: property.id,
        originalFilename: "x.jpg",
        declaredSizeBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.assets.retryUpload(outsider.id, a.orgId, asset.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      a.assets.requestDeletion(outsider.id, a.orgId, asset.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Even as a legitimate owner of org2, org1's ids are not addressable.
    await expect(
      a.properties.get(outsider.id, otherOrg.id, property.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      a.assets.createDownloadUrl(outsider.id, otherOrg.id, asset.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("denies asset writes to a VIEWER (insufficient role)", async () => {
    const ctx = await setup();
    const auth = new AuthService(ctx.deps, { sessionTtlSeconds: 3600 });
    const members = new MembershipService(ctx.deps, membershipTestOptions());
    const property = await ctx.properties.create(ctx.ownerId, {
      organizationId: ctx.orgId,
      name: "Listing",
      propertyType: "HOUSE",
      rightsConfirmed: true,
    });
    const { token } = await members.invite(ctx.ownerId, {
      organizationId: ctx.orgId,
      email: "r@example.com",
      role: "VIEWER",
    });
    const viewer = await auth.register({ email: "r@example.com", name: "R", password: PASSWORD });
    markEmailVerified(ctx.deps, viewer.id);
    await members.acceptInvitation(viewer.id, token);
    // A VIEWER reaches only the Properties it is responsible for (Phase 6I).
    await ctx.properties.assign(ctx.ownerId, ctx.orgId, property.id, { responsibleUserId: viewer.id });

    // A viewer may read but not write.
    expect((await ctx.properties.list(viewer.id, ctx.orgId)).length).toBe(1);
    await expect(
      ctx.assets.requestUpload(viewer.id, {
        organizationId: ctx.orgId,
        propertyId: property.id,
        originalFilename: "x.jpg",
        declaredSizeBytes: 10,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

/**
 * Each property and asset action checks its own ADR-0052 permission (Phase 6C):
 * a VIEWER reads but changes nothing, and a BILLING member, which holds no
 * Property-content permission, does not even read.
 */
describe("the permission each property and asset action checks", () => {
  async function withMembers() {
    const ctx = await setup();
    const auth = new AuthService(ctx.deps, { sessionTtlSeconds: 3600 });
    const viewer = await auth.register({ email: "viewer@example.com", name: "V", password: PASSWORD });
    const billing = await auth.register({ email: "billing@example.com", name: "B", password: PASSWORD });
    await ctx.deps.repos.memberships.create({ organizationId: ctx.orgId, userId: viewer.id, role: "VIEWER" });
    await ctx.deps.repos.memberships.create({ organizationId: ctx.orgId, userId: billing.id, role: "BILLING" });
    // The VIEWER is its responsible user, so it reaches the Property (Phase 6I).
    const property = await ctx.properties.create(ctx.ownerId, {
      organizationId: ctx.orgId,
      name: "Listing",
      propertyType: "HOUSE",
      rightsConfirmed: true,
      responsibleUserId: viewer.id,
    });
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId: property.id,
      originalFilename: "x.jpg",
      declaredSizeBytes: 2048,
    });
    return { ...ctx, viewerId: viewer.id, billingId: billing.id, propertyId: property.id, assetId: asset.id };
  }

  it("refuses every write to a VIEWER, naming the permission it lacks", async () => {
    const c = await withMembers();
    const refused = (permission: string) => new RegExp(`lacks permission '${permission.replace(".", "\\.")}'`);
    await expect(
      c.properties.create(c.viewerId, {
        organizationId: c.orgId,
        name: "Another",
        propertyType: "HOUSE",
        rightsConfirmed: true,
      }),
    ).rejects.toThrow(refused("property.create"));
    await expect(c.properties.update(c.viewerId, c.orgId, c.propertyId, { name: "Renamed" })).rejects.toThrow(
      refused("property.edit"),
    );
    await expect(c.properties.remove(c.viewerId, c.orgId, c.propertyId)).rejects.toThrow(refused("property.delete"));
    await expect(c.assets.completeUpload(c.viewerId, c.orgId, c.assetId)).rejects.toThrow(refused("asset.upload"));
    await expect(c.assets.retryUpload(c.viewerId, c.orgId, c.assetId)).rejects.toThrow(refused("asset.upload"));
    await expect(c.assets.requestDeletion(c.viewerId, c.orgId, c.assetId)).rejects.toThrow(refused("asset.delete"));
  });

  it("lets a VIEWER read properties and assets", async () => {
    const c = await withMembers();
    expect(await c.properties.list(c.viewerId, c.orgId)).toHaveLength(1);
    expect((await c.properties.get(c.viewerId, c.orgId, c.propertyId)).id).toBe(c.propertyId);
    expect(await c.assets.list(c.viewerId, c.orgId, c.propertyId)).toHaveLength(1);
  });

  it("refuses every read to a BILLING member", async () => {
    const c = await withMembers();
    const refused = /lacks permission 'property\.view'/;
    await expect(c.properties.list(c.billingId, c.orgId)).rejects.toThrow(refused);
    await expect(c.properties.get(c.billingId, c.orgId, c.propertyId)).rejects.toThrow(refused);
    await expect(c.assets.list(c.billingId, c.orgId, c.propertyId)).rejects.toThrow(refused);
    await expect(c.assets.createDownloadUrl(c.billingId, c.orgId, c.assetId)).rejects.toThrow(refused);
  });
});

/**
 * Deletion intent is monotonic, and lifecycle work stops when it loses.
 *
 * These interleave a **real** deletion against a real in-flight operation
 * rather than stubbing a repository to return `null`. The window that matters
 * is `completeUpload`'s: it reads the asset once, then scans, processes an
 * image and writes two storage objects before its final write, and every one of
 * those stages runs on a snapshot taken before them.
 */
describe("deletion-intent monotonicity", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });

  async function pendingAsset() {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2048,
    });
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    return asset;
  }

  it("stops completeUpload before scanning when deletion wins first", async () => {
    const asset = await pendingAsset();
    await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);

    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    // The very first guarded write lost, so nothing downstream ran at all.
    expect(ctx.scanner.scanned).toBe(0);
    expect(ctx.images.processed).toBe(0);
  });

  it("stops completeUpload at a later stage and never reaches READY", async () => {
    const asset = await pendingAsset();
    // Deletion lands *during* image processing — the longest stretch, and the
    // one the pre-4C-3A-1 code would have finished by resurrecting the asset.
    ctx.images.onProcess = async () => {
      await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    };

    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    const after = (await ctx.assetRepo.findById(ctx.orgId, asset.id))!;
    expect(after.status).toBe("DELETION_PENDING");
    expect(after.deletionRequestedAt).not.toBeNull();
    // The resurrection this milestone exists to prevent.
    expect(after.status).not.toBe("READY");
  });

  it("does not mint a fresh upload URL when retryUpload loses the guard", async () => {
    const asset = await pendingAsset();
    await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    const signedBefore = ctx.storage.signed.length;

    await expect(
      ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    // An upload credential for an asset being deleted is worse than a refusal.
    expect(ctx.storage.signed.length).toBe(signedBefore);
    // Nor is its original touched: only a retry that owns the row removes it (ADR-0197).
    expect(ctx.storage.deleted).toEqual([]);
  });

  it("removes a kept original once its retry's write has won, and before it signs (ADR-0197)", async () => {
    const asset = await pendingAsset();
    ctx.scanner.failure = new Error("scanner down");
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id)).asset.status).toBe("FAILED");
    const signedBefore = ctx.storage.signed.length;
    const seen: { status: string | undefined; signed: number }[] = [];
    ctx.storage.failDeleteFor = () => {
      seen.push({ status: ctx.assetRepo.snapshot().get(asset.id)?.status, signed: ctx.storage.signed.length });
      return false;
    };
    await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(seen).toEqual([{ status: "PENDING_UPLOAD", signed: signedBefore }]);
    expect(await ctx.storage.getObject(asset.storageKey)).toBeNull();
    expect(ctx.storage.signed.length).toBe(signedBefore + 1);
  });

  it("deletes nothing and signs nothing when retryUpload passes its status check and loses its write", async () => {
    const asset = await pendingAsset();
    const signedBefore = ctx.storage.signed.length;
    const write = ctx.assetRepo.updateIfCurrent.bind(ctx.assetRepo);
    vi.spyOn(ctx.assetRepo, "updateIfCurrent").mockImplementationOnce(async (row, expected, stamp) => {
      // Another lifecycle winner moves the row between the retry's read and its write.
      await write({ ...row, status: "FAILED", failureReason: "beaten to it" }, expected);
      return write(row, expected, stamp);
    });
    await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
    });
    expect(ctx.storage.deleted).toEqual([]);
    expect(ctx.storage.signed.length).toBe(signedBefore);
    expect(await ctx.storage.getObject(asset.storageKey)).toEqual(jpegBytes());
  });

  it("stores no bytes for a waiting photo whose deletion was requested (ADR-0197)", async () => {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 2048,
    });
    // Both writers set the status with the intent; this row isolates the intent alone.
    await ctx.assetRepo.create({ ...asset, deletionRequestedAt: ctx.deps.clock.now() });
    expect(await ctx.assets.receiveUpload(asset.storageKey, jpegBytes())).toEqual({ kind: "NOT_WAITING" });
    expect(await ctx.storage.getObject(asset.storageKey)).toBeNull();
  });

  it("keeps only the route's cap for a waiting photo with no declared size, from before PT-2a (ADR-0197)", async () => {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes: 1,
    });
    await ctx.assetRepo.create({ ...asset, declaredSizeBytes: null });
    expect(await ctx.assets.receiveUpload(asset.storageKey, jpegBytes())).toEqual({ kind: "STORED" });
    expect(await ctx.storage.getObject(asset.storageKey)).toEqual(jpegBytes());
  });

  it("signs no link when the kept original cannot be removed", async () => {
    const asset = await pendingAsset();
    const signedBefore = ctx.storage.signed.length;
    ctx.storage.failDeleteFor = () => true;
    await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id)).rejects.toThrow();
    expect(ctx.storage.signed.length).toBe(signedBefore);
    expect(await ctx.storage.getObject(asset.storageKey)).toEqual(jpegBytes());
  });

  it("audits every successful deletion request, including a convergent one", async () => {
    // `AssetDeletionRequested` records a successful *invocation*, not the first
    // durable transition. Two API calls means two people asked, and the log
    // says so. An earlier revision suppressed the second entry, which is what
    // made a missing audit unrepairable.
    const asset = await pendingAsset();
    const first = await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    expect(deletionAudits(ctx)).toBe(1);

    const second = await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);

    expect(second.status).toBe("DELETION_PENDING");
    // One durable request — the timestamp is still the winner's — but two
    // audited invocations.
    expect(second.deletionRequestedAt).toEqual(first.deletionRequestedAt);
    expect(deletionAudits(ctx)).toBe(2);
  });

  it("fails the call when its audit write fails, and lets a retry repair it", async () => {
    // The gap review found. The CAS commits, the audit throws, and the call
    // fails — leaving deletion intent durable and unrecorded. What matters is
    // that the *next* call can still write the missing entry.
    const asset = await pendingAsset();
    const audits = ctx.deps.repos.auditLogs;
    const realAppend = audits.append.bind(audits);
    audits.append = () => Promise.reject(new Error("audit unavailable"));

    await expect(
      ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toThrow(/audit unavailable/);

    // Durable and unaudited: the honest intermediate state, not rolled back.
    const afterFailure = (await ctx.assetRepo.findById(ctx.orgId, asset.id))!;
    expect(afterFailure.status).toBe("DELETION_PENDING");
    expect(afterFailure.deletionRequestedAt).not.toBeNull();
    audits.append = realAppend;
    expect(deletionAudits(ctx)).toBe(0);

    // The retry converges on the existing intent and writes the entry that was
    // missing. Under the old suppression branch this returned success and left
    // the count at zero forever.
    const repaired = await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);

    expect(repaired.status).toBe("DELETION_PENDING");
    expect(repaired.deletionRequestedAt).toEqual(afterFailure.deletionRequestedAt);
    expect(deletionAudits(ctx)).toBe(1);
  });

  it("still reports a missing asset as NOT_FOUND", async () => {
    await expect(
      ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, "ast_missing"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("deletes the derivatives it wrote when the final READY write loses", async () => {
    // The compensation. Both objects are already in storage when the guarded
    // write loses, and the durable row names neither — so nothing that walks
    // asset rows could ever find them.
    const asset = await pendingAsset();
    ctx.images.onProcess = async () => {
      await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    };

    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    const derivatives = [...ctx.storage.objects.keys()].filter(
      (k) => k.includes("normalized") || k.includes("thumbnail"),
    );
    expect(derivatives).toEqual([]);
    expect((await ctx.assetRepo.findById(ctx.orgId, asset.id))?.status).toBe("DELETION_PENDING");
    // And no success audit for work that did not succeed.
    expect(auditActions(ctx)).not.toContain("asset.upload_completed");
  });

  it("deletes nothing when the final write loses for a reason other than deletion", async () => {
    // Authority to delete comes from durable deletion intent, not from finding
    // a key unreferenced. The keys are deterministic, so an object that is
    // unreferenced at this instant can be legitimately claimed by a later
    // lifecycle run — and deleting it then would destroy that owner's content.
    const asset = await pendingAsset();
    ctx.images.onProcess = async () => {
      // A competing lifecycle winner that establishes no deletion intent.
      const inFlight = (await ctx.assetRepo.findById(ctx.orgId, asset.id))!;
      await ctx.assetRepo.updateIfCurrent(
        { ...inFlight, status: "FAILED", failureReason: "beaten to it" },
        inFlight.status,
      );
    };

    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    const after = (await ctx.assetRepo.findById(ctx.orgId, asset.id))!;
    expect(after.deletionRequestedAt).toBeNull();
    // Nothing was deleted — not "nothing was missing", nothing was attempted.
    expect(ctx.storage.deleted).toEqual([]);
    expect(auditActions(ctx)).not.toContain("asset.upload_completed");
  });

  it("never deletes a derivative the durable row now references", async () => {
    // Future-proofing, and the reason cleanup re-reads rather than deleting
    // blindly. If another winner has taken ownership of these exact keys —
    // `buildAssetStorageKey` is deterministic, so a concurrent re-process of
    // the same asset produces the same normalized key — removing them would
    // turn a lost race into data loss.
    const asset = await pendingAsset();
    let normalizedKey = "";
    ctx.images.onProcess = async () => {
      const inFlight = (await ctx.assetRepo.findById(ctx.orgId, asset.id))!;
      // The real key builder, so the row references exactly what the service is
      // about to write — the whole point of the guard.
      normalizedKey = buildAssetStorageKey({
        organizationId: ctx.orgId,
        propertyId: inFlight.propertyId,
        assetId: asset.id,
        variant: "normalized",
        extension: "jpg",
      });
      // A completed asset owning that key, which is *then* asked to be deleted.
      // Both parts matter: the deletion intent is what authorizes cleanup at
      // all, and the reference is what must survive it.
      await ctx.assetRepo.updateIfCurrent(
        { ...inFlight, status: "READY", storageKey: normalizedKey, thumbnailKey: null },
        inFlight.status,
      );
      await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    };

    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    // Cleanup was authorized — intent is durable — and it still spared the
    // referenced key while removing the unreferenced thumbnail.
    expect(ctx.storage.objects.has(normalizedKey)).toBe(true);
    expect(ctx.storage.deleted.some((k) => k.includes("thumbnail"))).toBe(true);
    expect(ctx.storage.deleted).not.toContain(normalizedKey);
    const after = (await ctx.assetRepo.findById(ctx.orgId, asset.id))!;
    expect(after.storageKey).toBe(normalizedKey);
    expect(after.deletionRequestedAt).not.toBeNull();
  });

  it("surfaces a sanitized failure when cleanup cannot complete", async () => {
    const asset = await pendingAsset();
    ctx.images.onProcess = async () => {
      await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
    };
    ctx.storage.failDeleteFor = (key) => key.includes("normalized");

    const error = await ctx.assets
      .completeUpload(ctx.ownerId, ctx.orgId, asset.id)
      .then(() => null)
      .catch((e: unknown) => e as { code: string; message: string; details?: unknown });

    expect(error!.code).toBe("INTERNAL_ERROR");
    // Both keys attempted even though the first threw, so one storage error
    // cannot strand the other object.
    expect(ctx.storage.deleted.filter((k) => k.includes("thumbnail"))).toHaveLength(1);
    // No storage key reaches the customer.
    expect(JSON.stringify(error)).not.toContain(asset.id);
    expect(error!.message).not.toContain("normalized");
    expect((await ctx.assetRepo.findById(ctx.orgId, asset.id))?.deletionRequestedAt).not.toBeNull();
  });

  it("removes a property even when one asset is already deletion-pending", async () => {
    const a = await pendingAsset();
    const b = await pendingAsset();
    await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, a.id);

    // A concurrent deletion already moved `a` the way removal wants it to go;
    // refusing removal over that would fail the request for having partly
    // succeeded already.
    await expect(
      ctx.properties.remove(ctx.ownerId, ctx.orgId, propertyId),
    ).resolves.toBeUndefined();

    // Both the status **and** the recorded intent. Status alone would be
    // satisfied by an ordinary lifecycle write, which cannot set
    // `deletionRequestedAt` at all — leaving a row that looks deletion-pending
    // but carries no record that deletion was ever requested, and so no
    // timestamp for a retention window to start from.
    for (const id of [a.id, b.id]) {
      const asset = (await ctx.assetRepo.findById(ctx.orgId, id))!;
      expect(asset.status).toBe("DELETION_PENDING");
      expect(asset.deletionRequestedAt).not.toBeNull();
    }
  });
});

/** Deletion audit entries recorded so far, for duplicate-emission checks. */
function deletionAudits(ctx: Ctx): number {
  return ctx.deps.repos.auditLogs
    .all()
    .filter((entry) => entry.action === "asset.deletion_requested").length;
}

/**
 * The lifecycle fact Phase 4C-3A-2's paid-submission safety rests on.
 *
 * Once a claim commits against a `READY` asset, the provider fetches the
 * normalized object at that key some time later. That is only safe if nothing
 * can put different bytes there in the meantime — and what actually supplies
 * that today is the writer inventory, **not** the SHA-256 digest. The digest
 * lets preflight and the future locked claim *detect* that a source changed; it
 * does nothing to stop bytes changing.
 *
 * The normalized object is written by exactly one production statement, inside
 * `completeUpload`, and both entry points into that pipeline accept only
 * `PENDING_UPLOAD` and `FAILED`. A `READY` asset has no production route back
 * into either. These tests pin that: widening either guard to admit `READY`
 * would re-open in-place replacement of a source a generation may already have
 * been claimed against, and would invalidate the ADR-0029 stability argument
 * silently. Here it fails instead.
 */
describe("a READY asset cannot re-enter the upload pipeline", () => {
  let ctx: Ctx;
  let propertyId: string;

  beforeEach(async () => {
    ctx = await setup();
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Stability",
        propertyType: "HOUSE",
        rightsConfirmed: true,
      })
    ).id;
  });

  async function readyAsset() {
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "stable.jpg",
      declaredSizeBytes: 2048,
    });
    await ctx.storage.putObject(asset.storageKey, jpegBytes());
    const { asset: ready } = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    expect(ready.status).toBe("READY");
    return ready;
  }

  it("refuses completeUpload, without scanning or reprocessing anything", async () => {
    const ready = await readyAsset();
    const normalizedBefore = ctx.storage.objects.get(ready.storageKey);
    const scansBefore = ctx.scanner.scanned;
    const processesBefore = ctx.images.processed;

    await expect(
      ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, ready.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    // Refused at the entry guard, so nothing downstream ran: no scan, no image
    // processing, and above all no second write to the normalized key.
    expect(ctx.scanner.scanned).toBe(scansBefore);
    expect(ctx.images.processed).toBe(processesBefore);
    expect(ctx.storage.objects.get(ready.storageKey)).toBe(normalizedBefore);
  });

  it("refuses retryUpload, and mints no upload credential", async () => {
    const ready = await readyAsset();
    const signedBefore = ctx.storage.signed.length;

    await expect(
      ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, ready.id),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    // An upload URL is a write credential for a storage key. Handing one out
    // for a READY asset is the shape of the failure this guards against, even
    // though the key it targets is the `original` variant rather than the
    // normalized one.
    expect(ctx.storage.signed).toHaveLength(signedBefore);
  });

  it("leaves the durable row READY and pointing at the same source", async () => {
    const ready = await readyAsset();

    await expect(ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, ready.id)).rejects.toThrow();
    await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, ready.id)).rejects.toThrow();

    const after = await ctx.assetRepo.findById(ctx.orgId, ready.id);
    expect(after?.status).toBe("READY");
    expect(after?.storageKey).toBe(ready.storageKey);
    expect(after?.sha256).toBe(ready.sha256);
  });
});

/** All audit actions recorded so far. */
function auditActions(ctx: Ctx): string[] {
  return ctx.deps.repos.auditLogs.all().map((entry) => entry.action);
}

describe("the storage cap at the link, a failed photo's retry and completion, and READY (ADR-0200, 0201)", () => {
  /** Standard's cap: 50 GB, 1 GB = 10^9 bytes (ADR-0198 Decision 2). */
  const CAP = 50_000_000_000;
  const MAX_FILE = 25 * 1024 * 1024;
  const full = { code: "VALIDATION_FAILED", message: STORAGE_FULL_UPLOAD_MESSAGE, details: { reason: "STORAGE_FULL" } };
  let ctx: Ctx;
  let usage: InMemoryStorageUsageReader;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    usage = new InMemoryStorageUsageReader(ctx.assetRepo, ctx.propertyRepo);
    ctx.assetRepo.measureUsageWith(usage);
    propertyId = (
      await ctx.properties.create(ctx.ownerId, {
        organizationId: ctx.orgId,
        name: "Listing",
        propertyType: "APARTMENT",
        rightsConfirmed: true,
      })
    ).id;
  });
  /** Everything the organization has stored besides its photos, as one delivered video. */
  const stored = (bytes: number) =>
    usage.currentVideos.set("vpr_cap", { organizationId: ctx.orgId, propertyId, sizeBytes: bytes });
  const request = (declaredSizeBytes: number) =>
    ctx.assets.requestUpload(ctx.ownerId, {
      organizationId: ctx.orgId,
      propertyId,
      originalFilename: "photo.jpg",
      declaredSizeBytes,
    });
  const refusals = async () =>
    (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId))
      .filter((e) => e.action === "asset.upload_refused")
      .map((e) => [e.actorUserId, e.resourceType, e.resourceId, e.metadata]);
  /** A photo the scanner failed, so it counts nothing (Q7) and keeps its original to be completed (ADR-0211). */
  async function failed(declaredSizeBytes: number): Promise<MediaAsset> {
    const { asset } = await request(declaredSizeBytes);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(declaredSizeBytes));
    ctx.scanner.verdict = "SCAN_FAILED";
    const done = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, asset.id);
    ctx.scanner.verdict = "CLEAN";
    expect(done.asset.status).toBe("FAILED");
    return done.asset;
  }

  it("admits a file up to the cap, and refuses one byte past it, making no row and signing nothing", async () => {
    stored(CAP - 3);
    expect((await request(1)).asset.status).toBe("PENDING_UPLOAD");
    const signed = ctx.storage.signed.length;
    await expect(request(3)).rejects.toMatchObject(full);
    expect(STORAGE_FULL_UPLOAD_MESSAGE).toBe(
      "This photo would take the organization past its storage limit, so it was not uploaded.",
    );
    expect([(await ctx.assetRepo.listByProperty(ctx.orgId, propertyId)).length, ctx.storage.signed.length]).toEqual([
      1,
      signed,
    ]);
    expect((await request(2)).asset.status).toBe("PENDING_UPLOAD");
    // Exactly at the cap now: no file fits.
    await expect(request(1)).rejects.toMatchObject(full);
    expect(await refusals()).toEqual([
      [ctx.ownerId, "property", propertyId, { reason: "STORAGE_FULL", propertyId, declaredSizeBytes: 3 }],
      [ctx.ownerId, "property", propertyId, { reason: "STORAGE_FULL", propertyId, declaredSizeBytes: 1 }],
    ]);
  });

  it("decides two links asked at once one after the other, the second counting the first", async () => {
    stored(CAP - 3_000);
    const results = await Promise.allSettled([request(2_000), request(2_000)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await ctx.assetRepo.listByProperty(ctx.orgId, propertyId)).toHaveLength(1);
  });

  it("refuses a failed photo's retry past the cap, leaving its row, and admits it up to the cap", async () => {
    const photo = await failed(2_048);
    stored(CAP - 2_047);
    const signed = ctx.storage.signed.length;
    await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id)).rejects.toMatchObject(full);
    expect([await ctx.assetRepo.findById(ctx.orgId, photo.id), ctx.storage.signed.length]).toEqual([photo, signed]);
    expect(await refusals()).toEqual([
      [ctx.ownerId, "media_asset", photo.id, { reason: "STORAGE_FULL", propertyId, declaredSizeBytes: 2_048 }],
    ]);
    stored(CAP - 2_048);
    expect((await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id)).asset.status).toBe("PENDING_UPLOAD");
  });

  it("answers the second of two retries of one failed photo as lost, not as full, with room for one", async () => {
    const photo = await failed(2_048);
    stored(CAP - 2_048);
    const results = await Promise.allSettled([
      ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id),
      ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(results[1]).toMatchObject({ reason: { code: "VALIDATION_FAILED", details: undefined } });
    expect(await refusals()).toEqual([]);
  });

  it("admits a failed photo with no declared size by the largest file accepted", async () => {
    const photo = await failed(2_048);
    const before = { ...photo, declaredSizeBytes: null };
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [photo.id, before]]));
    stored(CAP - MAX_FILE + 1);
    await expect(ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id)).rejects.toMatchObject(full);
    expect(await refusals()).toEqual([
      [ctx.ownerId, "media_asset", photo.id, { reason: "STORAGE_FULL", propertyId, declaredSizeBytes: null }],
    ]);
    stored(CAP - MAX_FILE);
    expect((await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, photo.id)).asset.status).toBe("PENDING_UPLOAD");
  });

  it("never refuses a pending photo's retry for space: it already counts", async () => {
    const { asset } = await request(2_048);
    stored(CAP);
    expect((await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, asset.id)).asset.status).toBe("PENDING_UPLOAD");
    expect(await refusals()).toEqual([]);
  });

  it("checks the plan first: with none, the refusal is NO_PLAN, whatever the space", async () => {
    stored(CAP);
    ctx.plans.subscriptions.clear();
    await expect(request(1)).rejects.toMatchObject({ details: { reason: "NO_PLAN" } });
  });

  /** The keys of a photo's three files: the original, then the two derivatives the fake processor writes. */
  const keysOf = (id: string) =>
    (["original", "normalized", "thumbnail"] as const).map((variant) =>
      buildAssetStorageKey({
        organizationId: ctx.orgId,
        propertyId,
        assetId: id,
        variant,
        extension: { original: "bin", normalized: "jpg", thumbnail: "webp" }[variant],
      }),
    );
  const complete = (id: string) => ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id);
  const rejectedEntry = async (id: string) =>
    (await ctx.deps.repos.auditLogs.listByOrganization(ctx.orgId)).find(
      (e) => e.action === "asset.rejected" && e.resourceId === id,
    )?.metadata;

  it("rejects bytes past the declared size before any write, whatever the space, and deletes them (C6)", async () => {
    const pending = (await request(2_048)).asset;
    await ctx.storage.putObject(pending.storageKey, jpegBytes(2_049));
    const photo = await failed(2_048);
    await ctx.storage.putObject(photo.storageKey, jpegBytes(2_049));
    const old = (await request(10)).asset;
    stored(CAP);
    for (const id of [pending.id, photo.id]) {
      const { asset } = await complete(id);
      expect([asset.status, asset.failureReason]).toEqual(["REJECTED", LARGER_THAN_DECLARED_REASON]);
      expect(await ctx.storage.exists(keysOf(id)[0]!)).toBe(false);
      expect(await rejectedEntry(id)).toEqual({ reason: LARGER_THAN_DECLARED_REASON, originalDeleted: true });
    }
    expect(LARGER_THAN_DECLARED_REASON).toBe("The file is larger than the size declared when its upload started");
    expect([ctx.images.processed, await refusals()]).toEqual([0, []]);
    // A row with no declared size, from before PT-2a, meets the 25 MiB limit as before.
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [old.id, { ...old, declaredSizeBytes: null }]]));
    await ctx.storage.putObject(old.storageKey, jpegBytes(MAX_FILE + 1));
    expect((await complete(old.id)).asset.failureReason).toBe("File exceeds the maximum size");
  });

  it("refuses a failed photo's completion past the cap, left FAILED; its READY may fill the cap", async () => {
    const photo = await failed(2_048);
    stored(CAP - 2_047);
    await expect(complete(photo.id)).rejects.toMatchObject(full);
    expect([await ctx.assetRepo.findById(ctx.orgId, photo.id), ctx.images.processed]).toEqual([photo, 0]);
    expect(await ctx.storage.exists(photo.storageKey)).toBe(true);
    expect(await refusals()).toEqual([
      [ctx.ownerId, "media_asset", photo.id, { reason: "STORAGE_FULL", propertyId, declaredSizeBytes: 2_048 }],
    ]);
    // Its final size, 2,048 + 4 + 2, exactly fills what is left.
    stored(CAP - 2_054);
    expect((await complete(photo.id)).asset.status).toBe("READY");
    expect(await usage.usageOf(ctx.orgId)).toBe(CAP);
  });

  it("admits a failed photo's first write exactly at the cap, and then refuses its final size at READY", async () => {
    const photo = await failed(2_048);
    stored(CAP - 2_048);
    const { asset } = await complete(photo.id);
    expect([asset.status, asset.failureReason]).toEqual(["REJECTED", STORAGE_FULL_READY_REASON]);
    expect([ctx.images.processed, await refusals()]).toEqual([1, []]);
  });

  it("admits completing a failed photo with no declared size by its bytes", async () => {
    const photo = await failed(2_048);
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [photo.id, { ...photo, declaredSizeBytes: null }]]));
    stored(CAP - 2_047);
    await expect(complete(photo.id)).rejects.toMatchObject(full);
    expect((await refusals())[0]?.[3]).toEqual({ reason: "STORAGE_FULL", propertyId, declaredSizeBytes: null });
    stored(CAP - 2_054);
    expect((await complete(photo.id)).asset.status).toBe("READY");
  });

  it("admits READY up to the cap without counting the photo's declared size beside its final size", async () => {
    // Usage with its own declared size counted again would be CAP + 2,048.
    stored(CAP - 2_054);
    const { asset } = await request(2_048);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2_048));
    expect((await complete(asset.id)).asset.status).toBe("READY");
    expect(await usage.usageOf(ctx.orgId)).toBe(CAP);
  });

  it("rejects a photo one byte past the cap at READY: no thumbnail key, its files deleted, uncounted", async () => {
    stored(CAP - 2_053);
    const { asset } = await request(2_048);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2_048));
    const { asset: rejected } = await complete(asset.id);
    expect([rejected.status, rejected.thumbnailKey, rejected.failureReason]).toEqual([
      "REJECTED",
      null,
      STORAGE_FULL_READY_REASON,
    ]);
    expect(STORAGE_FULL_READY_REASON).toBe(
      "The processed photo would take the organization past its storage limit, so it was not kept.",
    );
    expect(await ctx.assetRepo.findById(ctx.orgId, asset.id)).toEqual(rejected);
    for (const key of keysOf(asset.id)) expect([key, await ctx.storage.exists(key)]).toEqual([key, false]);
    expect(await rejectedEntry(asset.id)).toEqual({
      reason: STORAGE_FULL_READY_REASON,
      originalDeleted: true,
      code: "STORAGE_FULL",
    });
    expect(auditActions(ctx)).not.toContain("asset.ready");
    expect([await usage.usageOf(ctx.orgId), await refusals(), ctx.logged]).toEqual([CAP - 2_053, [], []]);
  });

  it("answers a READY write whose deletion was requested as the lost race, before any sum", async () => {
    const { asset } = await request(2_048);
    stored(CAP);
    const processing = { ...asset, status: "PROCESSING" as const };
    const doomed = { ...processing, deletionRequestedAt: new Date() };
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [asset.id, doomed]]));
    const ready = { ...processing, status: "READY" as const, originalSizeBytes: 2_048, sizeBytes: 2_048 };
    expect(await ctx.assetRepo.readyWithinCap(ready, doomed.updatedAt, CAP)).toBeNull();
  });

  it("leaves the photo's own row out in the repository's own usage reader too", async () => {
    const repo = new InMemoryMediaAssetRepository(ctx.deps.clock);
    const { asset } = await request(2_048);
    const { updatedAt } = await repo.create({ ...asset, status: "PROCESSING" });
    const sizes = { originalSizeBytes: 2_048, sizeBytes: 2_048, thumbnailSizeBytes: 4 };
    const ready = { ...asset, status: "READY" as const, ...sizes };
    // 2,048 + 2,048 + 4 against a cap one byte short, then exactly at it; counting its declared size, neither fits.
    expect(await repo.readyWithinCap(ready, updatedAt, 4_099)).toBe("STORAGE_FULL");
    expect(await repo.readyWithinCap(ready, updatedAt, 4_100)).toMatchObject({ status: "READY" });
  });

  it("discards a refused photo's derivatives when a deletion wins its rejection, answering the lost race", async () => {
    stored(CAP - 2_053);
    const { asset } = await request(2_048);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2_048));
    const readyWithinCap = ctx.assetRepo.readyWithinCap.bind(ctx.assetRepo);
    ctx.assetRepo.readyWithinCap = async (ready, stamp, cap) => {
      const answer = await readyWithinCap(ready, stamp, cap);
      await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asset.id);
      return answer;
    };
    await expect(complete(asset.id)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      message: "This asset changed or deletion was requested while the operation was in progress",
    });
    const [, normalized, thumbnail] = keysOf(asset.id);
    expect([await ctx.storage.exists(normalized!), await ctx.storage.exists(thumbnail!)]).toEqual([false, false]);
    expect((await ctx.assetRepo.findById(ctx.orgId, asset.id))?.status).toBe("DELETION_PENDING");
    expect(await rejectedEntry(asset.id)).toBeUndefined();
  });

  it("logs a refused photo's derivative it could not delete, and still answers the rejection", async () => {
    stored(CAP - 2_053);
    const { asset } = await request(2_048);
    await ctx.storage.putObject(asset.storageKey, jpegBytes(2_048));
    ctx.storage.failDeleteFor = (key) => key.includes("thumbnail");
    expect((await complete(asset.id)).asset.status).toBe("REJECTED");
    expect(ctx.logged.map((line) => line.fields)).toEqual([{ code: DERIVATIVE_NOT_DELETED, assetId: asset.id }]);
    expect(await ctx.storage.exists(keysOf(asset.id)[1]!)).toBe(false);
  });
});

describe("a lifecycle write checks the row's stamp as well as its status (ADR-0231)", () => {
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup();
    const input = { organizationId: ctx.orgId, name: "Listing", propertyType: "APARTMENT" as const };
    propertyId = (await ctx.properties.create(ctx.ownerId, { ...input, rightsConfirmed: true })).id;
  });

  async function sent(declaredSizeBytes = 2_048, bytes = jpegBytes()): Promise<MediaAsset> {
    const input = { organizationId: ctx.orgId, propertyId, originalFilename: "p.jpg", declaredSizeBytes };
    const { asset } = await ctx.assets.requestUpload(ctx.ownerId, input);
    await ctx.storage.putObject(asset.storageKey, bytes);
    return asset;
  }

  const PENDING = "PENDING_UPLOAD" as const;

  /** Rewrites the row at its own status a second later, as another attempt would: `row`'s stamp is then stale. */
  async function movedOn(row: MediaAsset): Promise<MediaAsset> {
    ctx.deps.clock.advanceSeconds(1);
    const again = await ctx.assetRepo.updateIfCurrent(row, row.status, row.updatedAt);
    if (again === null) throw new Error("setup lost");
    return again;
  }

  it("loses with a stale stamp at the same status, and wins with the current one, in the twin's 3 writes", async () => {
    const pending = await sent();
    const now = await movedOn(pending);
    const next = { ...pending, status: "UPLOADED" as const };
    expect(await ctx.assetRepo.updateIfCurrent(next, PENDING, pending.updatedAt)).toBeNull();
    const failed = await movedOn((await ctx.assetRepo.updateIfCurrent({ ...now, status: "FAILED" }, PENDING))!);
    const retried = { ...failed, status: PENDING };
    expect(await ctx.assetRepo.updateIfCurrentWithinCap(retried, "FAILED", now.updatedAt, 1, 10 ** 9)).toBeNull();
    const back = await ctx.assetRepo.updateIfCurrentWithinCap(retried, "FAILED", failed.updatedAt, 1, 10 ** 9);
    expect(back).toMatchObject({ status: PENDING });
    const { updatedAt } = (await ctx.assetRepo.findById(ctx.orgId, pending.id))!;
    const moved = await ctx.assetRepo.updateIfCurrent({ ...retried, status: "PROCESSING" }, PENDING, updatedAt);
    const processing = await movedOn(moved!);
    const ready = { ...processing, status: "READY" as const, originalSizeBytes: 2_048, thumbnailSizeBytes: 2 };
    expect(await ctx.assetRepo.readyWithinCap(ready, failed.updatedAt, 10 ** 9)).toBeNull();
    expect(await ctx.assetRepo.readyWithinCap(ready, processing.updatedAt, 10 ** 9)).toMatchObject({ status: "READY" });
  });

  it("passes, on every write of the upload path, the stamp of the row as it stands", async () => {
    // A second passes before each write, so each stamp differs: a caller that passed none, or one of its own making,
    // is seen here; one that passed an older one would lose its write and fail the step.
    const seen: boolean[] = [];
    const repo = ctx.assetRepo;
    const check = (id: string, stamp: Date | undefined) => {
      seen.push(stamp !== undefined && repo.snapshot().get(id)?.updatedAt.getTime() === stamp.getTime());
      ctx.deps.clock.advanceSeconds(1);
    };
    const [write, capped, ready] = [repo.updateIfCurrent, repo.updateIfCurrentWithinCap, repo.readyWithinCap];
    repo.updateIfCurrent = (row, status, stamp) => (check(row.id, stamp), write.call(repo, row, status, stamp));
    repo.updateIfCurrentWithinCap = (row, status, stamp, bytes, cap) => (
      check(row.id, stamp), capped.call(repo, row, status, stamp, bytes, cap)
    );
    repo.readyWithinCap = (row, stamp, cap) => (check(row.id, stamp), ready.call(repo, row, stamp, cap));
    const complete = async (id: string) => (await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, id)).asset.status;
    const retry = async (id: string) => (await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, id)).asset.status;

    const outage = await sent();
    ctx.scanner.failure = new Error("scanner down");
    expect(await complete(outage.id)).toBe("FAILED");
    ctx.scanner.failure = undefined;
    expect([await complete(outage.id), await complete((await sent()).id)]).toEqual(["READY", "READY"]);
    const retried = await sent();
    ctx.scanner.failure = new Error("scanner down");
    expect([await complete(retried.id), await retry(retried.id), await retry(retried.id)]).toEqual([
      "FAILED",
      "PENDING_UPLOAD",
      "PENDING_UPLOAD",
    ]);
    ctx.scanner.failure = undefined;
    expect(await complete((await sent(1_000)).id)).toBe("REJECTED");
    ctx.scanner.verdict = "INFECTED";
    expect(await complete((await sent()).id)).toBe("QUARANTINED");
    ctx.scanner.verdict = "CLEAN";
    ctx.images.shouldThrow = true;
    expect(await complete((await sent()).id)).toBe("FAILED");
    ctx.images.shouldThrow = false;
    ctx.images.width = 10;
    expect(await complete((await sent()).id)).toBe("REJECTED");
    ctx.images.width = 12_001;
    expect(await complete((await sent()).id)).toBe("REJECTED");
    ctx.images.width = 1_600;
    expect(await complete((await sent(2_048, new Uint8Array(2_048))).id)).toBe("REJECTED");
    // A row with no declared size, from before PT-2a, meets the size limit after its first write.
    const old = await sent();
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [old.id, { ...old, declaredSizeBytes: null }]]));
    await ctx.storage.putObject(old.storageKey, jpegBytes(25 * 1024 * 1024 + 1));
    expect(await complete(old.id)).toBe("REJECTED");
    // Standard's 50 GB cap, all but this photo's declared size used: its final size is refused at READY.
    ctx.assetRepo.measureUsageWith({ usageOf: () => Promise.resolve(50_000_000_000 - 2_048) });
    const full = await sent();
    expect((await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, full.id)).asset).toMatchObject({
      status: "REJECTED",
      failureReason: STORAGE_FULL_READY_REASON,
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(false);
  });

  it("answers a pending photo's Complete with the refusal when a Retry wrote the row since its read", async () => {
    const pending = await sent();
    const write = ctx.assetRepo.updateIfCurrent.bind(ctx.assetRepo);
    vi.spyOn(ctx.assetRepo, "updateIfCurrent").mockImplementationOnce(async (row, status, stamp) => {
      // The Retry lands between the Complete's read and its first write, a second later.
      ctx.deps.clock.advanceSeconds(1);
      expect((await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, pending.id)).asset.status).toBe(PENDING);
      return write(row, status, stamp);
    });
    await expect(ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, pending.id)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      message: "This asset changed or deletion was requested while the operation was in progress",
    });
    expect([(await ctx.assetRepo.findById(ctx.orgId, pending.id))?.status, ctx.images.processed]).toEqual([
      PENDING,
      0,
    ]);
  });
});

describe("an upload left unfinished is ended by the next upload request (ADR-0232)", () => {
  const AGE = 900;
  let ctx: Ctx;
  let propertyId: string;
  beforeEach(async () => {
    ctx = await setup(AGE);
    propertyId = await newProperty(ctx);
  });

  async function newProperty(on: Ctx): Promise<string> {
    const input = { organizationId: on.orgId, name: "Listing", propertyType: "APARTMENT" as const };
    return (await on.properties.create(on.ownerId, { ...input, rightsConfirmed: true })).id;
  }

  /** A photo whose file was sent, its row put at `status`, as a request that stopped there leaves it. */
  async function leftAt(status: MediaAsset["status"], on = ctx, at = propertyId): Promise<MediaAsset> {
    const input = { organizationId: on.orgId, propertyId: at, originalFilename: "p.jpg", declaredSizeBytes: 2_048 };
    const { asset } = await on.assets.requestUpload(on.ownerId, input);
    await on.storage.putObject(asset.storageKey, jpegBytes());
    const row = { ...asset, status };
    on.assetRepo.restore(new Map([...on.assetRepo.snapshot(), [asset.id, row]]));
    return row;
  }

  const link = (on = ctx) =>
    on.assets.requestUpload(on.ownerId, {
      organizationId: on.orgId,
      propertyId,
      originalFilename: "next.jpg",
      declaredSizeBytes: 2_048,
    });
  const row = async (id: string, on = ctx) => (await on.assetRepo.findById(on.orgId, id))!;
  const ended = async (on = ctx) =>
    (await on.deps.repos.auditLogs.listByOrganization(on.orgId)).filter((a) => a.action === "asset.failed");

  it("ends PENDING_UPLOAD, UPLOADED and SCANNING past the age, original kept, with an entry and a line", async () => {
    const pending = await leftAt("PENDING_UPLOAD");
    const [uploaded, scanning] = [await leftAt("UPLOADED"), await leftAt("SCANNING")];
    const others = [await leftAt("PROCESSING"), await leftAt("READY"), await leftAt("FAILED")];
    ctx.deps.clock.advanceSeconds(AGE + 1);
    const answer = await link();
    expect(answer.asset.status).toBe("PENDING_UPLOAD");
    // Nothing the write ended reaches the response (F10).
    expect(Object.keys(answer).sort()).toEqual(["asset", "upload"]);
    for (const a of [pending, uploaded, scanning]) expect(JSON.stringify(answer)).not.toContain(a.id);
    const after = await Promise.all([pending, uploaded, scanning].map((a) => row(a.id)));
    expect(after.map((a) => [a.status, a.failureReason])).toEqual([
      ["FAILED", UPLOAD_NOT_FINISHED_REASON],
      ["FAILED", SCAN_NOT_COMPLETED_REASON],
      ["FAILED", SCAN_NOT_COMPLETED_REASON],
    ]);
    expect(await Promise.all(after.map((a) => ctx.storage.exists(a.storageKey)))).toEqual([true, true, true]);
    const untouched = await Promise.all(others.map((a) => row(a.id)));
    expect(untouched.map((a) => a.status)).toEqual(["PROCESSING", "READY", "FAILED"]);
    const entries = (await ended()).map(({ actorUserId, resourceId, metadata }) => [actorUserId, resourceId, metadata]);
    expect(entries).toEqual([
      [null, pending.id, { reason: UPLOAD_NOT_FINISHED_REASON, abandonedFrom: "PENDING_UPLOAD" }],
      [null, uploaded.id, { reason: SCAN_NOT_COMPLETED_REASON, abandonedFrom: "UPLOADED" }],
      [null, scanning.id, { reason: SCAN_NOT_COMPLETED_REASON, abandonedFrom: "SCANNING" }],
    ]);
    expect(ctx.warned.map((line) => line.fields)).toEqual(
      [pending, uploaded, scanning].map((a) => ({ code: UPLOAD_ABANDONED, assetId: a.id })),
    );
  });

  it("ends nothing at the age itself, a second time, or where the setting is absent", async () => {
    const scanning = await leftAt("SCANNING");
    ctx.deps.clock.advanceSeconds(AGE);
    await link();
    expect((await row(scanning.id)).status).toBe("SCANNING");
    ctx.deps.clock.advanceSeconds(1);
    await link();
    await link();
    expect([(await row(scanning.id)).status, (await ended()).length]).toEqual(["FAILED", 1]);
    const unset = await setup();
    propertyId = await newProperty(unset);
    const stuck = await leftAt("SCANNING", unset);
    unset.deps.clock.advanceSeconds(10 * AGE);
    await link(unset);
    expect((await row(stuck.id, unset)).status).toBe("SCANNING");
  });

  it("leaves a photo asked to be deleted, a deleted Property's photo and another organization's photo", async () => {
    const asked = await leftAt("UPLOADED");
    await ctx.assets.requestDeletion(ctx.ownerId, ctx.orgId, asked.id);
    // Still SCANNING, but marked for deletion: only the mark leaves it.
    const marked = await leftAt("SCANNING");
    const mark = { ...marked, deletionRequestedAt: ctx.deps.clock.now() };
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [marked.id, mark]]));
    const gone = await newProperty(ctx);
    const kept = await leftAt("SCANNING", ctx, gone);
    await ctx.properties.remove(ctx.ownerId, ctx.orgId, gone);
    // The Property deleted, its photo's request not written, as a delete stopped half-way would leave it.
    ctx.assetRepo.restore(new Map([...ctx.assetRepo.snapshot(), [kept.id, kept]]));
    const other = await setup(AGE);
    const theirs = await leftAt("SCANNING", other, await newProperty(other));
    ctx.deps.clock.advanceSeconds(AGE + 1);
    other.deps.clock.advanceSeconds(AGE + 1);
    await link();
    const left = [row(asked.id), row(marked.id), row(kept.id), row(theirs.id, other)];
    expect((await Promise.all(left)).map((a) => a.status)).toEqual([
      "DELETION_PENDING",
      "SCANNING",
      "SCANNING",
      "SCANNING",
    ]);
  });

  it("runs in Complete and Retry before their read, so a stale photo goes on from FAILED", async () => {
    const scanning = await leftAt("SCANNING");
    const uploaded = await leftAt("UPLOADED");
    ctx.deps.clock.advanceSeconds(AGE + 1);
    // Complete scans the kept original again; Retry gives a new link.
    const completed = await ctx.assets.completeUpload(ctx.ownerId, ctx.orgId, scanning.id);
    expect(completed.asset.status).toBe("READY");
    const retried = await ctx.assets.retryUpload(ctx.ownerId, ctx.orgId, uploaded.id);
    expect(retried.asset.status).toBe("PENDING_UPLOAD");
    expect((await ended()).map((a) => a.resourceId)).toEqual([scanning.id, uploaded.id]);
    // The Complete ended the other photo too; neither response names a photo it did not ask for (F10).
    expect([Object.keys(completed).sort(), Object.keys(retried).sort()]).toEqual([
      ["asset", "duplicateOf"],
      ["asset", "upload"],
    ]);
    expect([JSON.stringify(completed).includes(uploaded.id), JSON.stringify(retried).includes(scanning.id)]).toEqual([
      false,
      false,
    ]);
  });

  it("writes nothing on a list, and an entry that cannot be written ends nothing and fails the request", async () => {
    const scanning = await leftAt("SCANNING");
    ctx.deps.clock.advanceSeconds(AGE + 1);
    await ctx.assets.list(ctx.ownerId, ctx.orgId, propertyId);
    expect((await row(scanning.id)).status).toBe("SCANNING");
    const { auditLogs } = ctx.deps.repos;
    const append = auditLogs.append.bind(auditLogs);
    vi.spyOn(auditLogs, "append").mockImplementation((entry) =>
      entry.action === "asset.failed" ? Promise.reject(new Error("audit down")) : append(entry),
    );
    await expect(link()).rejects.toThrow("audit down");
    const rows = await ctx.assetRepo.listByProperty(ctx.orgId, propertyId);
    expect([rows.map((a) => a.status), ctx.warned]).toEqual([["SCANNING"], []]);
  });

  it("ends nothing in any of the three for a member refused the upload permission, or a non-member", async () => {
    const scanning = await leftAt("SCANNING");
    const auth = new AuthService(ctx.deps, { sessionTtlSeconds: 3600 });
    const viewer = await auth.register({ email: "viewer@example.com", name: "V", password: PASSWORD });
    await ctx.deps.repos.memberships.create({ organizationId: ctx.orgId, userId: viewer.id, role: "VIEWER" });
    ctx.deps.clock.advanceSeconds(AGE + 1);
    const input = { organizationId: ctx.orgId, propertyId, originalFilename: "n.jpg", declaredSizeBytes: 2_048 };
    const refusals: [string, string][] = [
      [viewer.id, "Role VIEWER lacks permission 'asset.upload'"],
      ["usr_stranger", "You do not have access to this organization"],
    ];
    for (const [actor, message] of refusals) {
      const refused = { code: "FORBIDDEN", message };
      await expect(ctx.assets.requestUpload(actor, input)).rejects.toMatchObject(refused);
      await expect(ctx.assets.completeUpload(actor, ctx.orgId, scanning.id)).rejects.toMatchObject(refused);
      await expect(ctx.assets.retryUpload(actor, ctx.orgId, scanning.id)).rejects.toMatchObject(refused);
    }
    expect([(await row(scanning.id)).status, await ended()]).toEqual(["SCANNING", []]);
  });
});
