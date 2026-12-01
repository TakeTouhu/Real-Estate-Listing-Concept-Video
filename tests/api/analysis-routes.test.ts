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
} from "@app/domain";
import {
  createTestDeps,
  InMemoryAssetAnalysisRepository,
  InMemoryMediaAssetRepository,
  InMemoryRateLimitStore,
  InMemoryReviewTransaction,
  StandInProperties,
} from "@app/domain/testing";
import { AppError, RATE_LIMIT_DEFAULTS, type RateLimitSetting } from "@app/shared";

/**
 * Route-level tests. Only session resolution is stubbed; the routes run against
 * a real AnalysisService over in-memory repositories, so authorization and
 * tenant isolation are exercised for real rather than mocked away. The
 * analysis limit runs for real, on an in-memory store made afresh for each
 * test (ADR-0173).
 */
const PASSWORD = "password-123456";
const STORAGE_KEY = "org/o/properties/prp_1/assets/ast_1/normalized.jpg";

const currentUser = vi.hoisted(() => ({ value: null as { user: { id: string } } | null }));
const analysisService = vi.hoisted(() => ({ value: null as unknown }));
const propertyServices = vi.hoisted(() => ({ value: null as unknown }));
const identity = vi.hoisted(() => ({ value: null as unknown }));
const limits = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: () => Promise.resolve(currentUser.value),
}));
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
const warn = vi.fn();
const limitsOf = (settings: Partial<Record<RateLimitSetting, string>>, store = new InMemoryRateLimitStore()) =>
  new WebRateLimits(store, { ...RATE_LIMIT_DEFAULTS, ...settings, SESSION_SECRET: "x".repeat(32) }, { warn });

const { POST: startAnalysis, GET: getAnalysis } = await import(
  "@/app/api/properties/[propertyId]/assets/[assetId]/analysis/route"
);
const { POST: refreshAnalysis } = await import(
  "@/app/api/properties/[propertyId]/assets/[assetId]/analysis/refresh/route"
);
const { GET: listAnalyses } = await import(
  "@/app/api/properties/[propertyId]/analyses/route"
);

class StubProvider implements ImageAnalysisProvider {
  readonly name = "stub";
  calls = 0;
  analyze(_request: AnalysisRequest): Promise<AnalysisResult> {
    this.calls += 1;
    return Promise.resolve({
      roomType: "KITCHEN",
      confidence: 0.8,
      qualityScore: 0.7,
      brightnessScore: 0.5,
      blurScore: 0.2,
      detectedObjects: [{ label: "sink", confidence: 0.9 }],
      safetyFlags: [],
    });
  }
  normalizeError() {
    return {
      kind: "PROVIDER" as const,
      retryable: true,
      code: "e",
      messageSanitized: "Analysis provider failed",
    };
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
  ownerId: string;
  adminId: string;
  viewerId: string;
  billingId: string;
  outsiderId: string;
  orgId: string;
  otherOrgId: string;
  provider: StubProvider;
  assets: InMemoryMediaAssetRepository;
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
    perceptualHash: "ffffffffffffffff",
    status: overrides.status ?? "READY",
    failureReason: null,
    thumbnailKey: null,
    createdBy,
    deletionRequestedAt: null,
    retentionExpiresAt: null,
  });
}

/** Response bodies are asserted field-by-field; typed loosely on purpose. */
async function jsonOf(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

const params = (assetId = "ast_1", propertyId = "prp_1") => ({
  params: Promise.resolve({ propertyId, assetId }),
});
/** Posted as the app's pages post: with no `APP_BASE_URL` here, the host is compared (ADR-0174). */
const SITE = { host: "t", origin: "http://t" };
const postReq = (organizationId: unknown, headers: Record<string, string> = SITE) =>
  new Request("http://t/api/analysis", {
    method: "POST",
    headers,
    body: JSON.stringify({ organizationId }),
  });
const getReq = (organizationId: string) =>
  new Request(`http://t/api/analysis?organizationId=${encodeURIComponent(organizationId)}`);

beforeEach(async () => {
  const deps = createTestDeps();
  identity.value = { deps };
  limits.value = limitsOf({});
  warn.mockReset();
  const auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
  const orgs = new OrganizationService(deps);
  const owner = await auth.register({ email: "o@e.com", password: PASSWORD, name: "Owner" });
  const admin = await auth.register({ email: "a@e.com", password: PASSWORD, name: "Admin" });
  const viewer = await auth.register({ email: "v@e.com", password: PASSWORD, name: "Viewer" });
  const billing = await auth.register({ email: "b@e.com", password: PASSWORD, name: "Billing" });
  const outsider = await auth.register({ email: "x@e.com", password: PASSWORD, name: "Out" });
  const { organization: org } = await orgs.createOrganization(owner.id, { name: "Acme" });
  const { organization: other } = await orgs.createOrganization(owner.id, { name: "Other" });
  await deps.repos.memberships.create({ organizationId: org.id, userId: admin.id, role: "ADMIN" });
  await deps.repos.memberships.create({
    organizationId: org.id,
    userId: viewer.id,
    role: "VIEWER",
  });
  await deps.repos.memberships.create({
    organizationId: org.id,
    userId: billing.id,
    role: "BILLING",
  });

  const assets = new InMemoryMediaAssetRepository(deps.clock);
  const storage = new MapStorage();
  const provider = new StubProvider();
  const asset = await seed(assets, org.id, owner.id);
  await storage.putObject(asset.storageKey, new Uint8Array([1, 2, 3, 4]));
  await seed(assets, other.id, owner.id, {
    id: "ast_foreign",
    storageKey: "key/foreign",
    propertyId: "prp_foreign",
  });

  const analyses = new InMemoryAssetAnalysisRepository(deps.clock);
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
  // The VIEWER reaches the fixture's Property as its responsible user (ADR-0064).
  const properties = new StandInProperties();
  properties.assign("prp_1", { responsibleUserId: viewer.id });
  analysisService.value = new AnalysisService({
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
  currentUser.value = { user: { id: owner.id } };
  ctx = {
    ownerId: owner.id,
    adminId: admin.id,
    viewerId: viewer.id,
    billingId: billing.id,
    outsiderId: outsider.id,
    orgId: org.id,
    otherOrgId: other.id,
    provider,
    assets,
  };
});

describe("POST /analysis", () => {
  it("returns the analysis and is idempotent on re-request", async () => {
    const first = await startAnalysis(postReq(ctx.orgId), params());
    expect(first.status).toBe(200);
    const body = await jsonOf(first);
    expect(body.status).toBe("SUCCEEDED");
    expect(body.roomType).toBe("KITCHEN");
    expect(body.suggestedOrder).toBe(5);
    expect(body.lowConfidence).toBe(false);

    const second = await startAnalysis(postReq(ctx.orgId), params());
    expect(second.status).toBe(200);
    expect(ctx.provider.calls).toBe(1);
  });

  it("rejects an asset that is not READY", async () => {
    await seed(ctx.assets, ctx.orgId, ctx.ownerId, {
      id: "ast_pending",
      storageKey: "key/pending",
      status: "PENDING_UPLOAD",
    });
    const res = await startAnalysis(postReq(ctx.orgId), params("ast_pending"));
    expect(res.status).toBe(422);
  });

  it("returns 404 for an unknown asset", async () => {
    expect((await startAnalysis(postReq(ctx.orgId), params("ast_nope"))).status).toBe(404);
  });

  it("returns 422 when organizationId is missing or malformed", async () => {
    expect((await startAnalysis(postReq(undefined), params())).status).toBe(422);
    expect((await startAnalysis(postReq(""), params())).status).toBe(422);
    const bad = new Request("http://t/a", { method: "POST", headers: SITE, body: "{not json" });
    expect((await startAnalysis(bad, params())).status).toBe(422);
  });
});

describe("POST /analysis/refresh", () => {
  it("recomputes, calling the provider again", async () => {
    await startAnalysis(postReq(ctx.orgId), params());
    const res = await refreshAnalysis(postReq(ctx.orgId), params());
    expect(res.status).toBe(200);
    expect((await jsonOf(res)).status).toBe("SUCCEEDED");
    expect(ctx.provider.calls).toBe(2);
  });

  it("denies a VIEWER", async () => {
    currentUser.value = { user: { id: ctx.viewerId } };
    expect((await refreshAnalysis(postReq(ctx.orgId), params())).status).toBe(403);
  });
});

describe("GET routes", () => {
  it("returns one analysis and lists a property's analyses", async () => {
    await startAnalysis(postReq(ctx.orgId), params());

    const one = await getAnalysis(getReq(ctx.orgId), params());
    expect(one.status).toBe(200);
    expect((await jsonOf(one)).assetId).toBe("ast_1");

    const many = await listAnalyses(getReq(ctx.orgId), params());
    expect(many.status).toBe(200);
    expect((await jsonOf(many)).analyses).toHaveLength(1);
  });

  it("returns 404 when the asset has no analysis", async () => {
    expect((await getAnalysis(getReq(ctx.orgId), params())).status).toBe(404);
  });

  it("lets a VIEWER read", async () => {
    await startAnalysis(postReq(ctx.orgId), params());
    currentUser.value = { user: { id: ctx.viewerId } };
    expect((await getAnalysis(getReq(ctx.orgId), params())).status).toBe(200);
    expect((await listAnalyses(getReq(ctx.orgId), params())).status).toBe(200);
  });

  it("refuses a BILLING member, who holds no Property-content permission", async () => {
    await startAnalysis(postReq(ctx.orgId), params());
    currentUser.value = { user: { id: ctx.billingId } };
    expect((await getAnalysis(getReq(ctx.orgId), params())).status).toBe(403);
    expect((await listAnalyses(getReq(ctx.orgId), params())).status).toBe(403);
  });
});

describe("authentication and tenant isolation", () => {
  it("returns 401 on every route when unauthenticated", async () => {
    currentUser.value = null;
    expect((await startAnalysis(postReq(ctx.orgId), params())).status).toBe(401);
    expect((await refreshAnalysis(postReq(ctx.orgId), params())).status).toBe(401);
    expect((await getAnalysis(getReq(ctx.orgId), params())).status).toBe(401);
    expect((await listAnalyses(getReq(ctx.orgId), params())).status).toBe(401);
  });

  it("denies a non-member on every route", async () => {
    currentUser.value = { user: { id: ctx.outsiderId } };
    expect((await startAnalysis(postReq(ctx.orgId), params())).status).toBe(403);
    expect((await refreshAnalysis(postReq(ctx.orgId), params())).status).toBe(403);
    expect((await getAnalysis(getReq(ctx.orgId), params())).status).toBe(403);
    expect((await listAnalyses(getReq(ctx.orgId), params())).status).toBe(403);
  });

  it("hides another organization's asset from a member of both", async () => {
    // The owner belongs to both orgs, but ast_foreign is scoped to the other.
    const res = await startAnalysis(postReq(ctx.orgId), params("ast_foreign"));
    expect(res.status).toBe(404);

    const list = await listAnalyses(getReq(ctx.orgId), params("ast_1", "prp_foreign"));
    expect((await jsonOf(list)).analyses).toEqual([]);
  });
});

describe("response hygiene", () => {
  it("never exposes storage keys, organization ids, or the provider name", async () => {
    const res = await startAnalysis(postReq(ctx.orgId), params());
    const body = await jsonOf(res);
    const raw = JSON.stringify(body);
    expect(raw).not.toContain(STORAGE_KEY);
    expect(raw).not.toContain("normalized.jpg");
    expect(raw).not.toContain(ctx.orgId);
    expect(raw).not.toContain("stub");
    // Since Phase 3B-2 the DTO carries a nested `review` object, so the reviewer
    // id is deliberately present. What must stay out is any expansion of it into
    // user details, and any unreviewed analysis must report null rather than a
    // placeholder identity.
    const review = body.review as Record<string, unknown>;
    expect(review.status).toBe("UNREVIEWED");
    expect(review.reviewedBy).toBeNull();
    expect(raw).not.toContain("@example.com");
  });
});

describe("the analysis routes' limit per account (ADR-0173)", () => {
  const analyses = () => vi.spyOn(analysisService.value as AnalysisService, "analyzeAsset");
  /** A response as a member sees it, without the per-request id. */
  async function seen(res: Response): Promise<{ status: number; body: unknown }> {
    const body = (await res.json()) as { error?: { requestId?: string } };
    if (body.error) delete body.error.requestId;
    return { status: res.status, body };
  }

  it("counts analyses and refreshes together, and refuses the next with the JSON answer, calling nothing", async () => {
    limits.value = limitsOf({ RATE_LIMIT_ANALYSIS: "2/3600" });
    expect((await startAnalysis(postReq(ctx.orgId), params())).status).toBe(200);
    expect((await refreshAnalysis(postReq(ctx.orgId), params())).status).toBe(200);
    const calls = analyses();
    for (const call of [refreshAnalysis, startAnalysis]) {
      const refused = await call(postReq(ctx.orgId), params());
      expect([refused.status, refused.headers.get("retry-after"), refused.headers.get("cache-control")]).toEqual([
        429,
        "3600",
        "no-store",
      ]);
      expect(await seen(refused)).toEqual({
        status: 429,
        body: {
          error: {
            code: "RATE_LIMITED",
            message: "Too many analysis requests. Try again in 60 minutes.",
            details: { retryAfterSeconds: 3600 },
          },
        },
      });
    }
    // Reading an analysis is not counted; the account's count holds in its other organization too.
    expect((await getAnalysis(getReq(ctx.orgId), params())).status).toBe(200);
    expect((await listAnalyses(getReq(ctx.orgId), params())).status).toBe(200);
    expect((await startAnalysis(postReq(ctx.otherOrgId), params("ast_foreign", "prp_foreign"))).status).toBe(429);
    expect(calls).not.toHaveBeenCalled();
    expect(ctx.provider.calls).toBe(2);
    expect(warn.mock.calls).toEqual([
      ["An attempt was refused by a rate limit", { code: "RATE_LIMITED", action: "ANALYSIS", dimension: "user" }],
      ["An attempt was refused by a rate limit", { code: "RATE_LIMITED", action: "ANALYSIS", dimension: "user" }],
      ["An attempt was refused by a rate limit", { code: "RATE_LIMITED", action: "ANALYSIS", dimension: "user" }],
    ]);
    // Another member of the same organization has a count of their own: no key holds the organization.
    currentUser.value = { user: { id: ctx.adminId } };
    expect((await refreshAnalysis(postReq(ctx.orgId), params())).status).toBe(200);
    expect(ctx.provider.calls).toBe(3);
  });

  it("counts only after the session and the body are checked, a photo that is not found included", async () => {
    limits.value = limitsOf({ RATE_LIMIT_ANALYSIS: "1/3600" });
    for (const call of [startAnalysis, refreshAnalysis]) {
      expect((await call(postReq(undefined), params())).status).toBe(422);
      const unreadable = new Request("http://t/a", { method: "POST", headers: SITE, body: "{" });
      expect((await call(unreadable, params())).status).toBe(422);
    }
    currentUser.value = null;
    expect((await startAnalysis(postReq(ctx.orgId), params())).status).toBe(401);
    currentUser.value = { user: { id: ctx.ownerId } };
    for (const call of [startAnalysis, refreshAnalysis]) {
      limits.value = limitsOf({ RATE_LIMIT_ANALYSIS: "1/3600" });
      expect((await call(postReq(ctx.orgId), params("ast_nope"))).status).toBe(404);
      expect((await call(postReq(ctx.orgId), params())).status).toBe(429);
    }
    expect(ctx.provider.calls).toBe(0);
  });

  it("fails closed with the route's own 500, never the limiter's text, and analyzes nothing", async () => {
    const broken = new InMemoryRateLimitStore();
    broken.hit = () => Promise.reject(new AppError("INTERNAL_ERROR", "The rate-limit hit returned no row"));
    const calls = analyses();
    for (const value of [limitsOf({}, broken), undefined]) {
      limits.value = value;
      for (const call of [startAnalysis, refreshAnalysis]) {
        expect(await seen(await call(postReq(ctx.orgId), params()))).toEqual({
          status: 500,
          body: { error: { code: "INTERNAL_ERROR", message: "Unexpected error", details: {} } },
        });
      }
    }
    expect(calls).not.toHaveBeenCalled();
    expect(ctx.provider.calls).toBe(0);
  });
});

describe("the origin check (ADR-0174)", () => {
  it.each([
    ["no origin", { host: "t" }],
    ["another site", { host: "t", origin: "https://evil.example.net" }],
  ])("refuses a post from %s before reading, counting or analyzing anything, signed in or not", async (_, headers) => {
    const store = new InMemoryRateLimitStore();
    const hits = vi.spyOn(store, "hit");
    limits.value = limitsOf({}, store);
    const calls = vi.spyOn(analysisService.value as AnalysisService, "analyzeAsset");
    const routes = [
      [startAnalysis, "A photo must be analyzed from this site"],
      [refreshAnalysis, "A photo's analysis must be refreshed from this site"],
    ] as const;
    for (const user of [{ user: { id: ctx.ownerId } }, null]) {
      currentUser.value = user;
      for (const [call, message] of routes) {
        const request = postReq(ctx.orgId, headers);
        const res = await call(request, params());
        expect([res.status, (await jsonOf(res)).error]).toMatchObject([403, { code: "FORBIDDEN", message }]);
        expect(request.bodyUsed).toBe(false);
      }
    }
    expect(hits).not.toHaveBeenCalled();
    expect(calls).not.toHaveBeenCalled();
    expect(ctx.provider.calls).toBe(0);
  });
});
