import { PrismaClient, type MediaAssetStatus, type PropertyStatus } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createStorageUsageReader } from "@app/database";

/**
 * The storage usage figure (PT-3a, ADR-0198 Decision 1) against live PostgreSQL: which photo statuses count and by
 * which sizes, a deleted Property's content not at all (Q6), and one current video per project (Q8), never another
 * organization's rows, whether reached through `media_assets` or through `video_projects`.
 */
const HAS_DB = Boolean(process.env.DATABASE_URL);

const ORG_A = "org_itest_usage_a";
const ORG_B = "org_itest_usage_b";
const ORGS = [ORG_A, ORG_B];
const USER = "usr_itest_usage";
const SHA = "a".repeat(64);

const prisma = new PrismaClient();
const reader = createStorageUsageReader(prisma);
let seq = 0;

async function cleanup(): Promise<void> {
  const projects = { videoProject: { organizationId: { in: ORGS } } };
  const versions = { deliverableVersion: { generationJob: projects } };
  await prisma.generationJob.updateMany({ where: projects, data: { currentDeliverableVersionId: null } });
  await prisma.generationDeliverableComposition.deleteMany({ where: versions });
  await prisma.generationDeliverableCleanMaster.deleteMany({ where: versions });
  await prisma.generationDeliverableVersion.deleteMany({ where: { generationJob: projects } });
  await prisma.generationJob.deleteMany({ where: projects });
  await prisma.sceneGeneration.deleteMany({ where: projects });
  await prisma.videoProject.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.mediaAsset.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.property.deleteMany({ where: { organizationId: { in: ORGS } } });
  await prisma.organization.deleteMany({ where: { id: { in: ORGS } } });
}

async function property(organizationId: string, status: PropertyStatus = "ACTIVE"): Promise<string> {
  seq += 1;
  const id = `prp_itest_usage_${seq}`;
  await prisma.property.create({
    data: { id, organizationId, name: id, propertyType: "APARTMENT", status, createdBy: USER },
  });
  return id;
}

interface Photo {
  readonly status: MediaAssetStatus;
  readonly thumbnailKey?: string | null;
  readonly declaredSizeBytes?: number | null;
  readonly originalSizeBytes?: number | null;
  readonly sizeBytes?: number | null;
  readonly thumbnailSizeBytes?: number | null;
  readonly deletionRequestedAt?: Date | null;
}

/** A photo of 1,000 declared, 900 original, 300 normalized and 20 thumbnail bytes unless told otherwise. */
async function photo(organizationId: string, propertyId: string, facts: Photo): Promise<void> {
  seq += 1;
  const id = `ast_itest_usage_${seq}`;
  await prisma.mediaAsset.create({
    data: {
      id,
      organizationId,
      propertyId,
      storageKey: `org/${organizationId}/${id}`,
      originalFilename: "seed.jpg",
      createdBy: USER,
      declaredSizeBytes: 1_000,
      originalSizeBytes: 900,
      sizeBytes: 300,
      thumbnailSizeBytes: 20,
      thumbnailKey: null,
      ...facts,
    },
  });
}

async function project(organizationId: string, propertyId: string): Promise<string> {
  seq += 1;
  const id = `vpr_itest_usage_${seq}`;
  await prisma.videoProject.create({
    data: {
      id,
      organizationId,
      propertyId,
      name: id,
      durationSeconds: 30,
      aspectRatio: "16:9",
      targetOutputResolution: "720p",
      createdBy: USER,
    },
  });
  return id;
}

/** A job made at `createdAt` with one composed version per size; the last is current when `delivered`. */
async function job(videoProjectId: string, createdAt: Date, sizes: number[], delivered = true): Promise<string[]> {
  seq += 1;
  const id = `genjob_itest_usage_${seq}`;
  await prisma.generationJob.create({
    data: {
      id,
      videoProjectId,
      requestedByUserId: USER,
      qualityTier: "NORMAL",
      targetOutputResolution: "720p",
      targetAspectRatio: "16:9",
      requestedDurationSeconds: 30,
      disclosureMode: "THROUGHOUT",
      requiredVideoUnits: 1,
      requiredHighQualityUnits: 0,
      state: "DELIVERABLE_READY",
      createdAt,
    },
  });
  const versions: string[] = [];
  for (const [index, outputSizeBytes] of sizes.entries()) {
    const version = `${id}_v${index + 1}`;
    await prisma.generationDeliverableVersion.create({
      data: {
        id: version,
        generationJobId: id,
        ordinal: index + 1,
        disclosureMode: "THROUGHOUT",
        inputFingerprint: `sha256:deliverable-input:v2:${version}`,
      },
    });
    await prisma.generationDeliverableComposition.create({
      data: {
        id: `gdc_${version}`,
        deliverableVersionId: version,
        status: "OUTPUT_VERIFIED",
        profileKey: "vtavision-compose:v2",
        targetWidthPx: 1280,
        targetHeightPx: 720,
        frameRateNumerator: 30,
        frameRateDenominator: 1,
        videoCodec: "h264",
        pixelFormat: "yuv420p",
        fitMode: "cover",
        transitionMode: "cut",
        audioMode: "none",
        encoderPreset: "medium",
        crf: 18,
        outputStorageKey: `org/x/${version}`,
        outputSha256: SHA,
        outputSizeBytes: BigInt(outputSizeBytes),
        outputVerifiedAt: createdAt,
      },
    });
    versions.push(version);
  }
  const current = versions.at(-1);
  if (delivered && current !== undefined) {
    await prisma.generationJob.update({ where: { id }, data: { currentDeliverableVersionId: current } });
  }
  return versions;
}

const usage = (organizationId: string) => reader.usageOf(organizationId);

beforeEach(async () => {
  if (!HAS_DB) return;
  await cleanup();
  for (const id of ORGS) await prisma.organization.create({ data: { id, name: id, slug: id } });
});

afterAll(async () => {
  if (HAS_DB) await cleanup();
  await prisma.$disconnect();
});

describe.skipIf(!HAS_DB)("an organization's storage usage, in PostgreSQL", () => {
  it.each([
    ["READY", null, 1_220],
    ["REJECTED", "thumb", 1_220], // rejected in analysis review, until Owner call 2(a)
    ["REJECTED", null, 0], // refused at upload (Q7, Q17)
    ["PENDING_UPLOAD", null, 1_000],
    ["UPLOADED", null, 1_000],
    ["SCANNING", null, 1_000],
    ["PROCESSING", null, 1_000],
    ["QUARANTINED", null, 0],
    ["FAILED", null, 0], // until Owner call 2(b)
    ["DELETED", "thumb", 0],
  ] as const)("counts a %s photo (thumbnail key %s) as %i bytes", async (status, thumbnailKey, bytes) => {
    await photo(ORG_A, await property(ORG_A), { status, thumbnailKey });
    expect(await usage(ORG_A)).toBe(bytes);
  });

  it("counts nothing of a photo whose deletion is requested, or of a deleted Property's (Q6)", async () => {
    const live = await property(ORG_A);
    await photo(ORG_A, live, { status: "DELETION_PENDING", deletionRequestedAt: new Date() });
    await photo(ORG_A, live, { status: "READY", deletionRequestedAt: new Date() });
    // A delete loop that stopped after marking the Property: its photos are still READY (CTO call C8).
    await photo(ORG_A, await property(ORG_A, "DELETED"), { status: "READY" });
    expect(await usage(ORG_A)).toBe(0);
    await photo(ORG_A, await property(ORG_A, "ARCHIVED"), { status: "READY" });
    expect(await usage(ORG_A)).toBe(1_220);
  });

  it("counts a photo from before the sizes were kept by its normalized size only (Q12)", async () => {
    const prop = await property(ORG_A);
    await photo(ORG_A, prop, { status: "READY", originalSizeBytes: null, thumbnailSizeBytes: null });
    await photo(ORG_A, prop, { status: "PENDING_UPLOAD", declaredSizeBytes: null, sizeBytes: null });
    expect(await usage(ORG_A)).toBe(300);
  });

  it("counts one video per project: the newest delivered job's current version only (Q8)", async () => {
    const prop = await property(ORG_A);
    const vp = await project(ORG_A, prop);
    await job(vp, new Date("2026-11-01T00:00:00Z"), [5_000]);
    // The newer job's first version is an old version now (ADR-0052 Decision 17).
    const [, current] = await job(vp, new Date("2026-11-02T00:00:00Z"), [6_000, 7_000]);
    // A later job that has delivered nothing does not displace it.
    await job(vp, new Date("2026-11-03T00:00:00Z"), [8_000], false);
    await prisma.generationDeliverableCleanMaster.create({
      data: {
        id: "gcm_itest_usage",
        deliverableVersionId: current!,
        storageKey: `org/${ORG_A}/internal/clean-masters/${current!}`,
        sha256: SHA,
        sizeBytes: 900_000n,
        verifiedAt: new Date(),
      },
    });
    await prisma.sceneGeneration.create({
      data: {
        id: "sg_itest_usage",
        videoProjectId: vp,
        sourceStoryboardSceneId: "sbs_itest_usage",
        assetId: "ast_itest_usage",
        sourceAnalysisRevision: 1,
        requestHash: "sha256:itest-usage",
        providerName: "fake",
        providerModelId: "fake",
        state: "SUCCEEDED",
        outputStorageKey: `org/${ORG_A}/scene`,
        outputSha256: SHA,
        outputSizeBytes: 800_000n,
        outputVerifiedAt: new Date(),
      },
    });
    await job(await project(ORG_A, prop), new Date("2026-11-01T00:00:00Z"), [100]);
    expect(await usage(ORG_A)).toBe(7_000 + 100);

    await prisma.property.update({ where: { id: prop }, data: { status: "DELETED" } });
    expect(await usage(ORG_A)).toBe(0);
  });

  it("never counts another organization's photos or videos", async () => {
    const propA = await property(ORG_A);
    const propB = await property(ORG_B);
    await photo(ORG_A, propA, { status: "READY" });
    await photo(ORG_B, propB, { status: "READY", sizeBytes: 50_000 });
    await job(await project(ORG_A, propA), new Date("2026-11-01T00:00:00Z"), [3_000]);
    await job(await project(ORG_B, propB), new Date("2026-11-01T00:00:00Z"), [40_000]);
    expect(await usage(ORG_A)).toBe(1_220 + 3_000);
    expect(await usage(ORG_B)).toBe(50_920 + 40_000);
    expect(await usage("org_itest_usage_none")).toBe(0);
  });

  it("counts a row filed under another organization than its Property's for neither organization", async () => {
    // The foreign keys are on `propertyId` alone, so a misfiled row can exist; the join's organization match drops it.
    const propA = await property(ORG_A);
    await photo(ORG_B, propA, { status: "READY" });
    await job(await project(ORG_B, propA), new Date("2026-11-01T00:00:00Z"), [3_000]);
    expect(await usage(ORG_A)).toBe(0);
    expect(await usage(ORG_B)).toBe(0);
  });

  it("keeps a sum past 2^31 exact (CTO call C9)", async () => {
    const prop = await property(ORG_A);
    for (let i = 0; i < 3; i += 1) await job(await project(ORG_A, prop), new Date(), [1_500_000_000]);
    expect(await usage(ORG_A)).toBe(4_500_000_000);
  });
});
