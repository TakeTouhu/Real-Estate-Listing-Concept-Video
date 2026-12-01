import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssetService,
  AuthService,
  GroupService,
  OrganizationService,
  PropertyService,
  type ObjectStorage,
  type Role,
} from "@app/domain";
import {
  createTestDeps,
  everyOrganizationHasAPlan,
  InMemoryMediaAssetRepository,
  InMemoryPropertyRepository,
  InMemoryStorageUsageReader,
  noLeftoverOriginal,
  type TestDeps,
} from "@app/domain/testing";
import { AppError } from "@app/shared";
import { pathOf } from "./redirect-location";

/**
 * Deleting a photo or a Property from the Property page (PT-3c, ADR-0202): a
 * same-origin form post, signed in, reaches the real services over in-memory
 * repositories, which decide by permission and Property-rooted reach and
 * audit it. Only the signed-in user and the service wiring are stubbed.
 *
 * `near` is the CREATOR's (responsible) and in the MANAGER's group; `far` is
 * neither's. Each holds a photo still waiting for its upload (C18) and a
 * `READY` one.
 */
const PASSWORD = "password-123456";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 2044 }, (_, i) => i % 251)]);
const SITE = { host: "t", origin: "http://t", "content-type": "application/x-www-form-urlencoded" };

const currentUser = vi.hoisted(() => ({ value: null as { user: { id: string } } | null }));
const services = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => Promise.resolve(currentUser.value) }));
vi.mock("@/lib/property", () => ({ getPropertyServices: () => services.value }));

const { POST: deletePhotoRoute } = await import("@/app/api/assets/[assetId]/delete/route");
const { POST: deletePropertyRoute } = await import("@/app/api/properties/[propertyId]/delete/route");
const { deletePhoto, deleteProperty, deletionLanding } = await import("@/lib/property-deletion");

const objects = new Map<string, Uint8Array>();
const storage: ObjectStorage = {
  createSignedUploadUrl: () => Promise.resolve({ url: "upload://signed", expiresAt: new Date(0) }),
  createSignedDownloadUrl: () => Promise.resolve({ url: "download://signed", expiresAt: new Date(0) }),
  putObject: (key, data) => Promise.resolve(void objects.set(key, data)),
  putObjectIfAbsent: (key, data) => Promise.resolve((objects.set(key, data), { kind: "CREATED" as const })),
  getObject: (key) => Promise.resolve(objects.get(key) ?? null),
  readObject: () => Promise.resolve({ kind: "ABSENT" as const }),
  deleteObject: (key) => Promise.resolve(void objects.delete(key)),
  exists: (key) => Promise.resolve(objects.has(key)),
};

type Seeded = { readonly id: string; readonly pending: string; readonly ready: string };
let deps: TestDeps;
let orgId: string;
let ids: Record<Role, string>;
let near: Seeded;
let far: Seeded;
let elsewhere: Seeded & { readonly orgId: string };
let assetRepo: InMemoryMediaAssetRepository;
let propertyRepo: InMemoryPropertyRepository;
let usage: InMemoryStorageUsageReader;

beforeEach(async () => {
  objects.clear();
  deps = createTestDeps();
  const auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
  const register = async (name: string) =>
    (await auth.register({ email: `${name}@example.com`, name, password: PASSWORD })).id;
  ids = { OWNER: await register("owner") } as Record<Role, string>;
  const organizations = new OrganizationService(deps);
  ({ organization: { id: orgId } } = await organizations.createOrganization(ids.OWNER, { name: "Kanda" }));
  for (const role of ["ADMIN", "MANAGER", "CREATOR", "VIEWER", "BILLING"] as const) {
    ids[role] = await register(role.toLowerCase());
    await deps.repos.memberships.create({ organizationId: orgId, userId: ids[role], role });
  }
  const groups = new GroupService(deps);
  const east = (await groups.create(ids.OWNER, orgId, "East")).id;
  await groups.addMember(ids.OWNER, orgId, east, ids.MANAGER);

  assetRepo = new InMemoryMediaAssetRepository(deps.clock);
  propertyRepo = new InMemoryPropertyRepository(deps.clock, deps.repos, assetRepo);
  usage = new InMemoryStorageUsageReader(assetRepo, propertyRepo);
  assetRepo.measureUsageWith(usage);
  const properties = new PropertyService({
    identity: deps,
    properties: propertyRepo,
    clock: deps.clock,
    ids: deps.ids,
  });
  const assets = new AssetService({
    identity: deps,
    properties: propertyRepo,
    assets: assetRepo,
    storage,
    scanner: { scan: () => Promise.resolve({ verdict: "CLEAN" as const }) },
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
    clock: deps.clock,
    ids: deps.ids,
    subscriptions: everyOrganizationHasAPlan(),
    log: noLeftoverOriginal,
  });
  services.value = { properties, assets };

  const seed = async (owner: string, organizationId: string, choice: object): Promise<Seeded> => {
    const { id } = await properties.create(owner, {
      organizationId,
      name: "Harbor View",
      propertyType: "HOUSE",
      rightsConfirmed: true,
      ...choice,
    });
    const upload = async () =>
      (
        await assets.requestUpload(owner, {
          organizationId,
          propertyId: id,
          originalFilename: "a.jpg",
          declaredSizeBytes: JPEG.length,
        })
      ).asset;
    const pending = (await upload()).id;
    const ready = await upload();
    await storage.putObject(ready.storageKey, JPEG);
    await assets.completeUpload(owner, organizationId, ready.id);
    return { id, pending, ready: ready.id };
  };
  near = await seed(ids.OWNER, orgId, { responsibleUserId: ids.CREATOR, groupId: east });
  far = await seed(ids.OWNER, orgId, {});
  const outsider = await register("outsider");
  const { organization } = await organizations.createOrganization(outsider, { name: "Elsewhere" });
  elsewhere = { ...(await seed(outsider, organization.id, {})), orgId: organization.id };
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

/** The two services the routes call, to see whether a route asked them at all. */
const wired = () => services.value as { assets: AssetService; properties: PropertyService };

const as = (role: Role) => {
  currentUser.value = { user: { id: ids[role] } };
};

const form = (fields: Record<string, string>, headers: Record<string, string> = SITE) =>
  new Request("http://t/api", { method: "POST", headers, body: new URLSearchParams(fields).toString() });

const photoPost = (assetId: string, organizationId = orgId, headers: Record<string, string> = SITE) =>
  deletePhotoRoute(form({ organizationId, propertyId: near.id }, headers), {
    params: Promise.resolve({ assetId }),
  });
const propertyPost = (propertyId: string, organizationId = orgId, headers: Record<string, string> = SITE) =>
  deletePropertyRoute(form({ organizationId }, headers), { params: Promise.resolve({ propertyId }) });

/** Where a 303 lands, as `path?query`. */
function landing(response: Response): string {
  expect(response.status).toBe(303);
  const url = pathOf(response);
  return `${url.pathname}${url.search}`;
}

const status = async (assetId: string, organizationId = orgId) =>
  (await assetRepo.findById(organizationId, assetId))?.status;
const propertyStatus = async (id: string, organizationId = orgId) =>
  (await propertyRepo.findById(organizationId, id))?.status;
const audited = (action: string) =>
  deps.repos.auditLogs
    .all()
    .filter((entry) => entry.action === action)
    .map(({ actorUserId, resourceId, organizationId }) => [actorUserId, resourceId, organizationId]);

/** The organization's usage, and the bytes `photos` count in it. */
async function counted(photos: readonly string[]): Promise<{ before: number; freed: number }> {
  const before = await usage.usageOf(orgId);
  let freed = 0;
  for (const photo of photos) freed += before - (await usage.usageOf(orgId, photo));
  return { before, freed };
}

const DELETED_PHOTO = () => `/properties/${near.id}?notice=photo-deleted`;
const GONE = "/?error=Property+not+found";

describe("POST /api/assets/{id}/delete", () => {
  it.each(["OWNER", "ADMIN", "MANAGER", "CREATOR"] as const)(
    "lets a %s delete a photo it reaches, in any status, and audits each",
    async (role) => {
      as(role);
      for (const photo of [near.pending, near.ready]) {
        expect(landing(await photoPost(photo))).toBe(DELETED_PHOTO());
        expect(await status(photo)).toBe("DELETION_PENDING");
      }
      expect(audited("asset.deletion_requested")).toEqual([
        [ids[role], near.pending, orgId],
        [ids[role], near.ready, orgId],
      ]);
    },
  );

  it.each([
    ["OWNER", DELETED_PHOTO],
    ["ADMIN", DELETED_PHOTO],
    ["MANAGER", () => `/properties/${near.id}?error=photo-gone`],
    ["CREATOR", () => `/properties/${near.id}?error=photo-gone`],
  ] as const)("answers a %s for a photo of a Property outside its reach by its scope", async (role, expected) => {
    as(role);
    expect(landing(await photoPost(far.ready))).toBe(expected());
    const reaches = role === "OWNER" || role === "ADMIN";
    expect(await status(far.ready)).toBe(reaches ? "DELETION_PENDING" : "READY");
    expect(audited("asset.deletion_requested")).toHaveLength(reaches ? 1 : 0);
  });

  it.each(["VIEWER", "BILLING"] as const)("refuses a %s, whose role may delete no photo", async (role) => {
    as(role);
    expect(landing(await photoPost(near.ready))).toBe(`/properties/${near.id}?error=may-not-delete-photo`);
    expect(await status(near.ready)).toBe("READY");
    expect(audited("asset.deletion_requested")).toEqual([]);
  });

  it("answers a second deletion as the first, auditing each request", async () => {
    as("OWNER");
    expect(landing(await photoPost(near.ready))).toBe(DELETED_PHOTO());
    expect(landing(await photoPost(near.ready))).toBe(DELETED_PHOTO());
    expect(await status(near.ready)).toBe("DELETION_PENDING");
    expect(audited("asset.deletion_requested")).toHaveLength(2);
  });

  it("stops counting the photo toward the organization's storage (ADR-0198)", async () => {
    as("OWNER");
    const { before, freed } = await counted([near.ready, near.pending]);
    expect(freed).toBeGreaterThan(2 * JPEG.length);
    await photoPost(near.ready);
    await photoPost(near.pending);
    expect(await usage.usageOf(orgId)).toBe(before - freed);
  });

  it("finds no other organization's photo, missing photo or over-long id, changing nothing", async () => {
    as("OWNER");
    const tooLong = "x".repeat(65);
    for (const photo of [elsewhere.ready, "ast_missing", tooLong]) {
      expect(landing(await photoPost(photo))).toBe(`/properties/${near.id}?error=photo-gone`);
    }
    // Naming the other organization, where the poster is no member, is refused before any photo is read.
    expect(landing(await photoPost(elsewhere.ready, elsewhere.orgId))).toBe(
      `/properties/${near.id}?error=may-not-delete-photo`,
    );
    expect(await status(elsewhere.ready, elsewhere.orgId)).toBe("READY");
    expect(audited("asset.deletion_requested")).toEqual([]);
  });

  it("asks no service for an id longer than 64 characters", async () => {
    as("OWNER");
    const asked = vi.spyOn(wired().assets, "requestDeletion");
    expect(landing(await photoPost("x".repeat(65)))).toBe(`/properties/${near.id}?error=photo-gone`);
    expect(landing(await photoPost(near.ready, "x".repeat(65)))).toBe(`/properties/${near.id}?error=photo-gone`);
    expect(asked).not.toHaveBeenCalled();
  });

  it("lands a deletion that succeeded on the dashboard, with no error, when the form names no usable Property", () => {
    for (const propertyId of ["", "x".repeat(65)]) {
      expect(deletionLanding(propertyId, { notice: "photo-deleted" })).toBe("/");
      expect(deletionLanding(propertyId, { error: "photo-gone" })).toBe(GONE);
    }
  });

  it.each([
    ["no origin", { host: "t" }],
    ["another site", { host: "t", origin: "https://evil.example.net" }],
  ])("refuses a post from %s before reading anything", async (_what, headers) => {
    as("OWNER");
    expect((await photoPost(near.ready, orgId, headers)).status).toBe(403);
    expect(await status(near.ready)).toBe("READY");
  });

  it("sends a signed-out visitor to sign in, changing nothing", async () => {
    currentUser.value = null;
    expect(landing(await photoPost(near.ready))).toBe("/login");
    expect(await status(near.ready)).toBe("READY");
  });

  it("logs a failure by its code alone, and says to check the page", async () => {
    vi.spyOn(assetRepo, "requestDeletion").mockRejectedValue(new Error("lost owner@example.com"));
    const logged: unknown[] = [];
    const outcome = await deletePhoto(ids.OWNER, orgId, near.ready, {
      error: (message, fields) => logged.push({ message, fields }),
    });
    expect(outcome).toEqual({ error: "delete-photo-failed" });
    expect(logged).toEqual([{ message: "A photo could not be deleted", fields: { code: "UNEXPECTED" } }]);
  });
});

describe("POST /api/properties/{id}/delete", () => {
  it.each(["OWNER", "ADMIN", "MANAGER", "CREATOR"] as const)(
    "lets a %s delete a Property it reaches, with its photos, audited once",
    async (role) => {
      as(role);
      expect(landing(await propertyPost(near.id))).toBe("/?deleted=property");
      expect(await propertyStatus(near.id)).toBe("DELETED");
      expect([await status(near.pending), await status(near.ready)]).toEqual(["DELETION_PENDING", "DELETION_PENDING"]);
      expect(audited("property.deleted")).toEqual([[ids[role], near.id, orgId]]);
      // Asked again, it is gone, with no second entry.
      expect(landing(await propertyPost(near.id))).toBe(GONE);
      expect(audited("property.deleted")).toHaveLength(1);
    },
  );

  it.each(["MANAGER", "CREATOR"] as const)("finds no Property outside a %s's reach", async (role) => {
    as(role);
    expect(landing(await propertyPost(far.id))).toBe(GONE);
    expect(await propertyStatus(far.id)).toBe("ACTIVE");
    expect(audited("property.deleted")).toEqual([]);
  });

  it.each(["VIEWER", "BILLING"] as const)("refuses a %s, whose role may delete no Property", async (role) => {
    as(role);
    expect(landing(await propertyPost(near.id))).toBe(`/properties/${near.id}?error=may-not-delete-property`);
    expect(await propertyStatus(near.id)).toBe("ACTIVE");
  });

  it("finds no other organization's Property, nor a missing one, changing nothing", async () => {
    as("OWNER");
    for (const id of [elsewhere.id, "prp_missing", "x".repeat(65)]) {
      expect(landing(await propertyPost(id))).toBe(GONE);
    }
    expect(landing(await propertyPost(elsewhere.id, elsewhere.orgId))).toBe(
      `/properties/${elsewhere.id}?error=may-not-delete-property`,
    );
    expect(await propertyStatus(elsewhere.id, elsewhere.orgId)).toBe("ACTIVE");
    expect(audited("property.deleted")).toEqual([]);
  });

  it("stops counting the Property's photos toward the organization's storage (ADR-0198)", async () => {
    as("ADMIN");
    const { before, freed } = await counted([near.ready, near.pending]);
    await propertyPost(near.id);
    expect(await usage.usageOf(orgId)).toBe(before - freed);
  });

  it.each([
    ["no origin", { host: "t" }],
    ["another site", { host: "t", origin: "https://evil.example.net" }],
  ])("refuses a post from %s before reading anything", async (_what, headers) => {
    as("OWNER");
    expect((await propertyPost(near.id, orgId, headers)).status).toBe(403);
    expect(await propertyStatus(near.id)).toBe("ACTIVE");
  });

  it("asks no service for an id longer than 64 characters", async () => {
    as("OWNER");
    const asked = vi.spyOn(wired().properties, "remove");
    expect(landing(await propertyPost("x".repeat(65)))).toBe(GONE);
    expect(landing(await propertyPost(near.id, "x".repeat(65)))).toBe(GONE);
    expect(asked).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign in, and logs a failure by its code alone", async () => {
    currentUser.value = null;
    expect(landing(await propertyPost(near.id))).toBe("/login");
    as("OWNER");
    vi.spyOn(propertyRepo, "markDeletedWithPhotos").mockRejectedValue(
      new AppError("INTERNAL_ERROR", "Lost owner@example.com"),
    );
    expect(landing(await propertyPost(near.id))).toBe(`/properties/${near.id}?error=delete-property-failed`);
    expect(await propertyStatus(near.id)).toBe("ACTIVE");
    const logged: unknown[] = [];
    const outcome = await deleteProperty(ids.OWNER, orgId, near.id, {
      error: (message, fields) => logged.push({ message, fields }),
    });
    expect(outcome).toEqual({ error: "delete-property-failed" });
    expect(logged).toEqual([{ message: "A Property could not be deleted", fields: { code: "INTERNAL_ERROR" } }]);
  });
});
