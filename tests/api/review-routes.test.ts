import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnalysisService,
  authorizeOrganization,
  AuthService,
  OrganizationService,
  type AnalysisRequest,
  type AnalysisResult,
  type ImageAnalysisProvider,
  type MediaAsset,
  type ObjectStorage,
  type SafetyFlag,
} from "@app/domain";
import {
  createTestDeps,
  InMemoryAssetAnalysisRepository,
  InMemoryMediaAssetRepository,
  InMemoryRateLimitStore,
  InMemoryReviewTransaction,
  StandInProperties,
} from "@app/domain/testing";
import { RATE_LIMIT_DEFAULTS, type RateLimitSetting } from "@app/shared";

/**
 * Route tests for the review endpoints. Only session resolution is stubbed; the
 * handlers run against a real AnalysisService over in-memory repositories, so
 * authorization, the duplicate rule and tenant isolation are exercised rather
 * than mocked away. The analysis limit, which counts refreshes, runs for real
 * on an in-memory store made afresh for each test (ADR-0173).
 */
const PASSWORD = "password-123456";
const STORAGE_KEY = "org/o/properties/prp_1/assets/ast_1/normalized.jpg";

const currentUser = vi.hoisted(() => ({ value: null as { user: { id: string } } | null }));
const analysisService = vi.hoisted(() => ({ value: null as unknown }));
const propertyServices = vi.hoisted(() => ({ value: null as unknown }));
const identity = vi.hoisted(() => ({ value: null as unknown }));
const limits = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/auth", () => ({ getCurrentUser: () => Promise.resolve(currentUser.value) }));
vi.mock("@/lib/property", () => ({ getPropertyServices: () => propertyServices.value }));
vi.mock("@/lib/analysis", async () => {
  const actual = await vi.importActual<typeof import("@/lib/analysis")>("@/lib/analysis");
  return { ...actual, getAnalysisService: () => analysisService.value };
});
vi.mock("@/lib/identity", () => ({ getIdentityServices: () => identity.value }));
vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  getRateLimiter: () => limits.value,
}));
const { WebRateLimits } = await import("@/lib/rate-limit");
const limitsOf = (settings: Partial<Record<RateLimitSetting, string>>, store = new InMemoryRateLimitStore()) =>
  new WebRateLimits(
    store,
    { ...RATE_LIMIT_DEFAULTS, ...settings, SESSION_SECRET: "x".repeat(32) },
    { warn: vi.fn() },
  );

const { POST: approve } = await import(
  "@/app/api/properties/[propertyId]/assets/[assetId]/analysis/approve/route"
);
const { POST: reject } = await import(
  "@/app/api/properties/[propertyId]/assets/[assetId]/analysis/reject/route"
);

class StubProvider implements ImageAnalysisProvider {
  readonly name = "stub";
  safetyFlags: SafetyFlag[] = [];
  analyze(_request: AnalysisRequest): Promise<AnalysisResult> {
    return Promise.resolve({
      roomType: "KITCHEN",
      confidence: 0.8,
      qualityScore: 0.7,
      brightnessScore: 0.5,
      blurScore: 0.2,
      detectedObjects: [],
      safetyFlags: this.safetyFlags,
    });
  }
  normalizeError() {
    return { kind: "PROVIDER" as const, retryable: true, code: "e", messageSanitized: "failed" };
  }
}

class MapStorage implements ObjectStorage {
  readonly objects = new Map<string, Uint8Array>();
  createSignedUploadUrl() {
    return Promise.resolve({ url: "u", expiresAt: new Date() });
  }
  createSignedDownloadUrl() {
    return Promise.resolve({ url: "d", expiresAt: new Date() });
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
  readObject() {
    // Nothing these tests serve is read as a stream.
    return Promise.resolve({ kind: "ABSENT" as const });
  }
  deleteObject(key: string) {
    this.objects.delete(key);
    return Promise.resolve();
  }
  exists(key: string) {
    return Promise.resolve(this.objects.has(key));
  }
}

interface Ctx {
  deps: ReturnType<typeof createTestDeps>;
  assets: InMemoryMediaAssetRepository;
  analyses: InMemoryAssetAnalysisRepository;
  storage: MapStorage;
  provider: StubProvider;
  service: AnalysisService;
  ownerId: string;
  creatorId: string;
  viewerId: string;
  outsiderId: string;
  orgId: string;
  otherOrgId: string;
}
let ctx: Ctx;

function seed(
  assets: InMemoryMediaAssetRepository,
  organizationId: string,
  createdBy: string,
  overrides: Partial<MediaAsset> = {},
): Promise<MediaAsset> {
  return assets.create({
    id: overrides.id ?? "ast_1",
    organizationId,
    propertyId: overrides.propertyId ?? "prp_1",
    storageKey: overrides.storageKey ?? STORAGE_KEY,
    originalFilename: "photo.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 2048,
    declaredSizeBytes: null,
    originalSizeBytes: null,
    thumbnailSizeBytes: null,
    width: 1600,
    height: 1200,
    sha256: "a".repeat(64),
    perceptualHash:
      overrides.perceptualHash === undefined ? "ffffffffffffffff" : overrides.perceptualHash,
    status: overrides.status ?? "READY",
    failureReason: null,
    thumbnailKey: null,
    createdBy,
    deletionRequestedAt: null,
    retentionExpiresAt: null,
  });
}

const params = (assetId = "ast_1", propertyId = "prp_1") => ({
  params: Promise.resolve({ propertyId, assetId }),
});
/** Posted as the app's pages post: with no `APP_BASE_URL` here, the host is compared (ADR-0174). */
const SITE = { host: "t", origin: "http://t" };
const req = (body: unknown, headers: Record<string, string> = SITE) =>
  new Request("http://t/api/review", { method: "POST", headers, body: JSON.stringify(body) });
async function jsonOf(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}
const review = (body: Record<string, unknown>) => body.review as Record<string, unknown>;

/** Analyze an asset so it is SUCCEEDED and reviewable. */
async function analyzed(assetId: string, overrides: Partial<MediaAsset> = {}): Promise<void> {
  const asset = await seed(ctx.assets, ctx.orgId, ctx.ownerId, {
    id: assetId,
    storageKey: `key/${assetId}`,
    ...overrides,
  });
  await ctx.storage.putObject(asset.storageKey, new Uint8Array([1, 2, 3, 4]));
  await ctx.service.analyzeAsset(ctx.ownerId, ctx.orgId, asset.id);
}

beforeEach(async () => {
  const deps = createTestDeps();
  identity.value = { deps };
  limits.value = limitsOf({});
  const auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
  const orgs = new OrganizationService(deps);
  const owner = await auth.register({ email: "o@e.com", password: PASSWORD, name: "Owner" });
  const creator = await auth.register({ email: "c@e.com", password: PASSWORD, name: "Creator" });
  const viewer = await auth.register({ email: "v@e.com", password: PASSWORD, name: "Viewer" });
  const outsider = await auth.register({ email: "x@e.com", password: PASSWORD, name: "Out" });
  const { organization: org } = await orgs.createOrganization(owner.id, { name: "Acme" });
  const { organization: other } = await orgs.createOrganization(owner.id, { name: "Other" });
  await deps.repos.memberships.create({
    organizationId: org.id,
    userId: creator.id,
    role: "CREATOR",
  });
  await deps.repos.memberships.create({
    organizationId: org.id,
    userId: viewer.id,
    role: "VIEWER",
  });

  const analyses = new InMemoryAssetAnalysisRepository(deps.clock);
  const assets = new InMemoryMediaAssetRepository(deps.clock);
  const storage = new MapStorage();
  const provider = new StubProvider();
  // The CREATOR reaches the fixture's Property as its responsible user (ADR-0064).
  const properties = new StandInProperties();
  properties.assign("prp_1", { responsibleUserId: creator.id });
  const service = new AnalysisService({
    identity: deps,
    properties,
    assets,
    analyses,
    storage,
    provider,
    reviewTx: new InMemoryReviewTransaction(analyses, assets),
    clock: deps.clock,
    ids: deps.ids,
  });

  ctx = {
    deps,
    assets,
    analyses,
    storage,
    provider,
    service,
    ownerId: owner.id,
    creatorId: creator.id,
    viewerId: viewer.id,
    outsiderId: outsider.id,
    orgId: org.id,
    otherOrgId: other.id,
  };
  analysisService.value = service;
  // Mirrors AssetService.list: organization membership is authorized, then the
  // property's assets are read organization-scoped. That is exactly what
  // requireAssetInProperty depends on.
  propertyServices.value = {
    assets: {
      async list(userId: string, organizationId: string, propertyId: string) {
        await authorizeOrganization(deps, userId, organizationId);
        return assets.listByProperty(organizationId, propertyId);
      },
    },
  };
  currentUser.value = { user: { id: owner.id } };
  await analyzed("ast_1", { perceptualHash: "0000000000000001" });
});

describe("POST /analysis/approve", () => {
  it("records the approval and returns the nested review object", async () => {
    const res = await approve(req({ organizationId: ctx.orgId, reason: "Looks good" }), params());
    expect(res.status).toBe(200);

    const body = await jsonOf(res);
    expect(review(body).status).toBe("APPROVED");
    expect(review(body).note).toBe("Looks good");
    expect(review(body).reviewedBy).toBe(ctx.ownerId);
    expect(review(body).reviewedAt).toEqual(expect.any(String));
    // Required assertion: the revision travels with the decision.
    expect(review(body).analysisRevision).toBe(1);
    // Review fields are nested, never top-level.
    expect(body.reviewStatus).toBeUndefined();
    expect(body.reviewedBy).toBeUndefined();
    expect(body.analysisRevision).toBeUndefined();
  });

  it("reports the revision after a refresh", async () => {
    await ctx.service.analyzeAsset(ctx.ownerId, ctx.orgId, "ast_1", { refresh: true });
    const res = await approve(req({ organizationId: ctx.orgId }), params());
    expect(review(await jsonOf(res)).analysisRevision).toBe(2);
  });

  it("returns 422 for a blocking finding", async () => {
    ctx.provider.safetyFlags = [
      { code: "PERSON_DETECTED", severity: "BLOCKING", message: "person" },
    ];
    await analyzed("ast_blocked", { perceptualHash: "0000000000000002" });
    expect((await approve(req({ organizationId: ctx.orgId }), params("ast_blocked"))).status).toBe(
      422,
    );
  });

  it("returns 422 when the revision was already reviewed", async () => {
    await approve(req({ organizationId: ctx.orgId }), params());
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(422);
  });

  it("approves each of two look-alike photos on its own", async () => {
    await analyzed("ast_twin_a", { perceptualHash: "ffffffffffffffff" });
    await analyzed("ast_twin_b", { perceptualHash: "ffffffffffffffff" });

    const first = await approve(req({ organizationId: ctx.orgId }), params("ast_twin_a"));
    const second = await approve(req({ organizationId: ctx.orgId }), params("ast_twin_b"));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(review(await jsonOf(second)).status).toBe("APPROVED");
  });

  it("approves a photo whose look-alike in another Property is already approved", async () => {
    await analyzed("ast_twin_a", { perceptualHash: "ffffffffffffffff" });
    await analyzed("ast_elsewhere", { perceptualHash: "ffffffffffffffff", propertyId: "prp_2" });
    await approve(req({ organizationId: ctx.orgId }), params("ast_elsewhere", "prp_2"));

    expect((await approve(req({ organizationId: ctx.orgId }), params("ast_twin_a"))).status).toBe(
      200,
    );
  });

  it("ignores a primaryAssetId an older client still sends", async () => {
    await analyzed("ast_twin_a", { perceptualHash: "ffffffffffffffff" });
    await analyzed("ast_twin_b", { perceptualHash: "ffffffffffffffff" });
    const res = await approve(
      req({ organizationId: ctx.orgId, primaryAssetId: "ast_twin_b" }),
      params("ast_twin_a"),
    );
    expect(res.status).toBe(200);
  });

  it("does not return the internal duplicate group", async () => {
    await analyzed("ast_twin_a", { perceptualHash: "ffffffffffffffff" });
    await analyzed("ast_twin_b", { perceptualHash: "ffffffffffffffff" });
    // The group still exists internally; only the response leaves it out.
    expect((await ctx.analyses.findByAssetId(ctx.orgId, "ast_twin_b"))?.duplicateGroup).toBe(
      "dup_ast_twin_a",
    );
    const body = await jsonOf(await approve(req({ organizationId: ctx.orgId }), params("ast_twin_b")));
    expect(body.duplicateGroup).toBeUndefined();
  });
});

describe("POST /analysis/reject", () => {
  it("records the rejection and returns the nested review object", async () => {
    const res = await reject(req({ organizationId: ctx.orgId, reason: "Too blurry" }), params());
    expect(res.status).toBe(200);

    const body = await jsonOf(res);
    expect(review(body).status).toBe("REJECTED");
    expect(review(body).note).toBe("Too blurry");
    expect(review(body).reviewedBy).toBe(ctx.ownerId);
    // Required assertion: the revision travels with the decision.
    expect(review(body).analysisRevision).toBe(1);
  });

  it("returns 422 when the reason is missing or blank", async () => {
    expect((await reject(req({ organizationId: ctx.orgId }), params())).status).toBe(422);
    expect((await reject(req({ organizationId: ctx.orgId, reason: "  " }), params())).status).toBe(
      422,
    );
  });
});

describe("authentication, authorization and tenant isolation", () => {
  it("returns 401 on both routes when unauthenticated", async () => {
    currentUser.value = null;
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(401);
    expect(
      (await reject(req({ organizationId: ctx.orgId, reason: "no" }), params())).status,
    ).toBe(401);
  });

  it("returns 403 for a VIEWER, who may read analyses but not review them", async () => {
    currentUser.value = { user: { id: ctx.viewerId } };
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(403);
    expect(
      (await reject(req({ organizationId: ctx.orgId, reason: "no" }), params())).status,
    ).toBe(403);
  });

  it("returns 403 for a non-member", async () => {
    currentUser.value = { user: { id: ctx.outsiderId } };
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(403);
  });

  it("returns 404 for an unknown asset and for another organization's asset", async () => {
    expect((await approve(req({ organizationId: ctx.orgId }), params("ast_nope"))).status).toBe(404);
    // Owner belongs to both organizations, but ast_1 is scoped to the first.
    expect((await approve(req({ organizationId: ctx.otherOrgId }), params())).status).toBe(404);
  });

  it("returns 422 for a malformed body, never a 500", async () => {
    expect((await approve(req({}), params())).status).toBe(422);
    expect((await approve(req({ organizationId: "" }), params())).status).toBe(422);
    const bad = new Request("http://t/a", { method: "POST", headers: SITE, body: "{not json" });
    expect((await approve(bad, params())).status).toBe(422);
    expect(
      (await approve(req({ organizationId: ctx.orgId, reason: 42 }), params())).status,
    ).toBe(422);
  });
});

describe("response hygiene", () => {
  it("exposes only the reviewer id and no internal identifiers", async () => {
    const res = await approve(req({ organizationId: ctx.orgId, reason: "ok" }), params());
    const body = await jsonOf(res);
    const raw = JSON.stringify(body);

    expect(review(body).reviewedBy).toBe(ctx.ownerId);
    // The reviewer id is not expanded into user details.
    expect(raw).not.toContain("o@e.com");
    expect(raw).not.toContain("Owner");
    expect(raw).not.toContain(STORAGE_KEY);
    expect(raw).not.toContain(ctx.orgId);
    expect(raw).not.toContain("stub");
  });
});

const { POST: refresh } = await import(
  "@/app/api/properties/[propertyId]/assets/[assetId]/analysis/refresh/route"
);
const { POST: correct } = await import(
  "@/app/api/properties/[propertyId]/assets/[assetId]/analysis/correction/route"
);

/** Read the current analysis straight from the service, bypassing HTTP. */
async function stored(assetId = "ast_1") {
  return ctx.service.getForAsset(ctx.ownerId, ctx.orgId, assetId);
}

describe("the analysis limit (ADR-0173)", () => {
  it("counts a refresh, and never a review decision or a correction", async () => {
    limits.value = limitsOf({ RATE_LIMIT_ANALYSIS: "1/3600" });
    const refreshes = vi.spyOn(ctx.service, "analyzeAsset");
    expect((await correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), params())).status).toBe(200);
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(200);
    expect((await refresh(req({ organizationId: ctx.orgId }), params())).status).toBe(200);
    expect((await reject(req({ organizationId: ctx.orgId, reason: "blurry" }), params())).status).toBe(200);
    const refused = await refresh(req({ organizationId: ctx.orgId }), params());
    expect([refused.status, ((await jsonOf(refused)).error as Record<string, unknown>).message]).toEqual([
      429,
      "Too many analysis requests. Try again in 60 minutes.",
    ]);
    expect(refreshes).toHaveBeenCalledTimes(1);
  });
});

describe("POST /analysis/correction — JSON state translation", () => {
  beforeEach(async () => {
    await analyzed("ast_1");
    currentUser.value = { user: { id: ctx.ownerId } };
  });

  it("sets a room override and leaves the analyzer's classification alone", async () => {
    const res = await correct(req({ organizationId: ctx.orgId, roomType: "BALCONY" }), params());
    const body = await jsonOf(res);

    expect(res.status).toBe(200);
    expect(body.roomTypeOverride).toBe("BALCONY");
    expect(body.roomType).toBe("KITCHEN");
    expect(body.effectiveRoomType).toBe("BALCONY");
    expect(body.corrected).toBe(true);
  });

  it("sets an order priority", async () => {
    const res = await correct(req({ organizationId: ctx.orgId, order: 3 }), params());
    expect((await jsonOf(res)).orderOverride).toBe(3);
  });

  it("leaves an override unchanged when its key is omitted", async () => {
    await correct(req({ organizationId: ctx.orgId, roomType: "STUDY", order: 4 }), params());
    const res = await correct(req({ organizationId: ctx.orgId, order: 9 }), params());
    const body = await jsonOf(res);

    // An omitted key must not be read as `undefined` and turned into a clear.
    expect(body.roomTypeOverride).toBe("STUDY");
    expect(body.orderOverride).toBe(9);
  });

  it("clears an override with an explicit null, and only that one", async () => {
    await correct(req({ organizationId: ctx.orgId, roomType: "STUDY", order: 4 }), params());
    const res = await correct(req({ organizationId: ctx.orgId, roomType: null }), params());
    const body = await jsonOf(res);

    expect(body.roomTypeOverride).toBeNull();
    expect(body.orderOverride).toBe(4);
    // The effective room falls back to the analyzer's once the override is gone.
    expect(body.effectiveRoomType).toBe("KITCHEN");
    expect(body.corrected).toBe(true);
  });

  it("clears the order priority with an explicit null", async () => {
    await correct(req({ organizationId: ctx.orgId, order: 4 }), params());
    const res = await correct(req({ organizationId: ctx.orgId, order: null }), params());
    const body = await jsonOf(res);

    expect(body.orderOverride).toBeNull();
    expect(body.corrected).toBe(false);
  });

  it("changes both fields in one request", async () => {
    const res = await correct(
      req({ organizationId: ctx.orgId, roomType: "ENTRANCE", order: 1 }),
      params(),
    );
    const body = await jsonOf(res);
    expect(body.roomTypeOverride).toBe("ENTRANCE");
    expect(body.orderOverride).toBe(1);
  });

  it("returns 422 when neither field is supplied", async () => {
    const res = await correct(req({ organizationId: ctx.orgId }), params());
    expect(res.status).toBe(422);
    expect((await stored()).roomTypeOverride).toBeNull();
  });

  it("returns 200 and writes nothing when the request restates stored values", async () => {
    await correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), params());
    const before = await stored();

    const res = await correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), params());
    expect(res.status).toBe(200);
    expect((await stored()).updatedAt).toEqual(before.updatedAt);
  });
});

describe("POST /analysis/correction — representable malformed values", () => {
  beforeEach(async () => {
    await analyzed("ast_1");
    currentUser.value = { user: { id: ctx.ownerId } };
  });

  it("returns 422 for an unknown room without echoing what was submitted", async () => {
    const planted = "PENTHOUSE-JACUZZI-<script>";
    const res = await correct(
      req({ organizationId: ctx.orgId, roomType: planted }),
      params(),
    );

    expect(res.status).toBe(422);
    expect(JSON.stringify(await jsonOf(res))).not.toContain("PENTHOUSE");
  });

  it.each([
    ["zero", 0],
    ["a negative", -2],
    ["a fraction", 2.5],
    ["a string", "3"],
    ["an object", { value: 3 }],
    ["an array", [3]],
  ])("returns 422 for %s as an order priority", async (_label, order) => {
    const res = await correct(req({ organizationId: ctx.orgId, order }), params());

    expect(res.status).toBe(422);
    expect((await stored()).orderOverride).toBeNull();
  });

  it("returns 422 for a malformed body, never a 500", async () => {
    const res = await correct(
      new Request("http://t/c", { method: "POST", headers: SITE, body: "not json" }),
      params(),
    );
    expect(res.status).toBe(422);
  });
});

describe("POST /analysis/correction — lifecycle, authorization and tenancy", () => {
  it("returns 401 when unauthenticated", async () => {
    await analyzed("ast_1");
    currentUser.value = null;
    const res = await correct(req({ organizationId: ctx.orgId, order: 1 }), params());
    expect(res.status).toBe(401);
  });

  it("allows a CREATOR and refuses a VIEWER", async () => {
    await analyzed("ast_1");
    currentUser.value = { user: { id: ctx.viewerId } };
    expect(
      (await correct(req({ organizationId: ctx.orgId, roomType: "BALCONY" }), params())).status,
    ).toBe(403);

    // `analysis.review` belongs to every content-working template since Phase 6C.
    currentUser.value = { user: { id: ctx.creatorId } };
    expect(
      (await correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), params())).status,
    ).toBe(200);
  });

  it("returns 422 once the revision has been decided", async () => {
    await analyzed("ast_1");
    currentUser.value = { user: { id: ctx.ownerId } };
    await approve(req({ organizationId: ctx.orgId }), params());

    const res = await correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), params());
    expect(res.status).toBe(422);
  });

  it("returns 404 for an asset that has never been analyzed", async () => {
    const asset = await seed(ctx.assets, ctx.orgId, ctx.ownerId, { id: "ast_fresh" });
    await ctx.storage.putObject(asset.storageKey, new Uint8Array([1]));
    currentUser.value = { user: { id: ctx.ownerId } };

    // The asset is under the right property, so route integrity passes; the
    // domain then finds no analysis row at all.
    const res = await correct(req({ organizationId: ctx.orgId, order: 1 }), params("ast_fresh"));
    expect(res.status).toBe(404);
  });

  it("returns 422 for an analysis that is not SUCCEEDED", async () => {
    await analyzed("ast_1");
    const current = await ctx.analyses.findByAssetId(ctx.orgId, "ast_1");
    await ctx.analyses.update({ ...current!, status: "PENDING" });
    currentUser.value = { user: { id: ctx.ownerId } };

    const res = await correct(req({ organizationId: ctx.orgId, order: 1 }), params());
    expect(res.status).toBe(422);
  });

  it("returns 404 for an unknown asset and for another organization's asset", async () => {
    await analyzed("ast_1");
    currentUser.value = { user: { id: ctx.ownerId } };

    expect(
      (await correct(req({ organizationId: ctx.orgId, order: 1 }), params("ast_missing"))).status,
    ).toBe(404);
    expect(
      (await correct(req({ organizationId: ctx.otherOrgId, order: 1 }), params())).status,
    ).toBe(404);
  });
});

describe("response hygiene — correction fields", () => {
  it("returns the correction state and no internal identifiers", async () => {
    await analyzed("ast_1");
    currentUser.value = { user: { id: ctx.ownerId } };
    const res = await correct(
      req({ organizationId: ctx.orgId, roomType: "STUDY", order: 2 }),
      params(),
    );
    const body = await jsonOf(res);
    const raw = JSON.stringify(body);

    expect(body.roomType).toBe("KITCHEN");
    expect(body.roomTypeOverride).toBe("STUDY");
    expect(body.effectiveRoomType).toBe("STUDY");
    expect(body.orderOverride).toBe(2);
    expect(body.corrected).toBe(true);

    for (const internal of [
      "correctedBy",
      "correctedAt",
      "compositionFingerprint",
      "organizationId",
      "storageKey",
      "normalized.jpg",
      "sha256",
      "stub",
    ]) {
      expect(raw).not.toContain(internal);
    }
  });
});

describe("nested property/asset route integrity", () => {
  /**
   * The URL names a property; the analysis services only ever knew the asset.
   * A same-organization asset filed under a different property must not be
   * actionable through a hand-built path — the defect class Phase 3C-6b hit on
   * the storyboard page.
   */
  beforeEach(async () => {
    await analyzed("ast_1");
    await analyzed("ast_elsewhere", { propertyId: "prp_2", perceptualHash: null });
    currentUser.value = { user: { id: ctx.ownerId } };
  });

  const wrongProperty = () => params("ast_elsewhere", "prp_1");

  it("acts on an asset that really belongs to the URL property", async () => {
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(200);
  });

  it.each([
    ["approve", (p: ReturnType<typeof params>) => approve(req({ organizationId: ctx.orgId }), p)],
    [
      "reject",
      (p: ReturnType<typeof params>) =>
        reject(req({ organizationId: ctx.orgId, reason: "blurry" }), p),
    ],
    ["refresh", (p: ReturnType<typeof params>) => refresh(req({ organizationId: ctx.orgId }), p)],
    [
      "correction",
      (p: ReturnType<typeof params>) =>
        correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), p),
    ],
  ])("rejects a same-organization asset under another property on %s", async (_name, call) => {
    const res = await call(wrongProperty());
    expect(res.status).toBe(404);

    // And the action did not happen.
    const untouched = await stored("ast_elsewhere");
    expect(untouched.reviewStatus).toBe("UNREVIEWED");
    expect(untouched.roomTypeOverride).toBeNull();
  });

  it.each([
    ["approve", (p: ReturnType<typeof params>) => approve(req({ organizationId: ctx.orgId }), p)],
    [
      "reject",
      (p: ReturnType<typeof params>) =>
        reject(req({ organizationId: ctx.orgId, reason: "blurry" }), p),
    ],
    ["refresh", (p: ReturnType<typeof params>) => refresh(req({ organizationId: ctx.orgId }), p)],
    [
      "correction",
      (p: ReturnType<typeof params>) =>
        correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), p),
    ],
  ])("returns the same 404 for a genuinely unknown asset on %s", async (_name, call) => {
    // Identical outcome to the mismatch above, so neither discloses the other.
    expect((await call(params("ast_missing"))).status).toBe(404);
  });

  it("does not flatten an unrelated domain failure into 404", async () => {
    // A VIEWER on a correctly-addressed asset is a permission problem, and must
    // stay a 403 rather than being hidden behind the route-integrity check.
    currentUser.value = { user: { id: ctx.viewerId } };
    expect((await approve(req({ organizationId: ctx.orgId }), params())).status).toBe(403);
    expect(
      (await correct(req({ organizationId: ctx.orgId, roomType: "STUDY" }), params())).status,
    ).toBe(403);
  });
});

describe("the origin check (ADR-0174)", () => {
  it.each([
    ["no origin", { host: "t" }],
    ["another site", { host: "t", origin: "https://evil.example.net" }],
  ])("refuses a post from %s before reading, counting or auditing anything, signed in or not", async (_, headers) => {
    await analyzed("ast_1");
    const store = new InMemoryRateLimitStore();
    const hits = vi.spyOn(store, "hit");
    limits.value = limitsOf({}, store);
    const before = [await stored(), ctx.deps.repos.auditLogs.all().length];
    const calls = vi.spyOn(ctx.service, "analyzeAsset");
    const routes = [
      [refresh, { organizationId: ctx.orgId }, "refreshed"],
      [approve, { organizationId: ctx.orgId }, "approved"],
      [reject, { organizationId: ctx.orgId, reason: "blurry" }, "rejected"],
      [correct, { organizationId: ctx.orgId, roomType: "STUDY" }, "corrected"],
    ] as const;
    for (const user of [{ user: { id: ctx.ownerId } }, null]) {
      currentUser.value = user;
      for (const [call, body, done] of routes) {
        const message = `A photo's analysis must be ${done} from this site`;
        const request = req(body, headers);
        const res = await call(request, params());
        expect([res.status, (await jsonOf(res)).error]).toMatchObject([403, { code: "FORBIDDEN", message }]);
        expect(request.bodyUsed).toBe(false);
      }
    }
    expect(hits).not.toHaveBeenCalled();
    expect(calls).not.toHaveBeenCalled();
    expect([await stored(), ctx.deps.repos.auditLogs.all().length]).toEqual(before);
  });
});
