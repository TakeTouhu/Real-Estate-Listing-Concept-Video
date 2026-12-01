import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCustomerPlanCatalog, STORAGE_FULL } from "@app/domain";
import { createPrismaPropertyRepositories, createStorageUsageReader } from "@app/database";
// From the module, not the package index: only this measurement runs the statement outside the reader
// (ADR-0199 Decision 3).
import { storageUsageStatement } from "../../packages/database/src/storage-usage-reader";

/**
 * The storage usage read on a large organization (PT-3a2, ADR-0199): the measurement that decided the read's index
 * (CTO call C11). Opt-in, since it seeds 600,000 photos: it runs only where `DATABASE_URL` is set and
 * `MEASURE_LARGE_ORGANIZATION=1`, so CI's default `pnpm run test:db` skips it. It prints `EXPLAIN (ANALYZE, BUFFERS)`
 * of the statement the reader runs and the time of ten reads through Prisma; the times are recorded, not asserted
 * (`docs/migration-notes.md`, "PT-3a2"). The figure itself is asserted, against the seed's arithmetic.
 *
 * The seed: one organization of 10,000 Properties (every hundredth `DELETED`) with 20 photos each, at most 20 places
 * per Property (ADR-0173 Decision 1), and one video project per Property holding two delivered jobs; twenty other
 * organizations of 1,000 Properties each, seeded alike. Properties of every organization are written interleaved,
 * each one's photos together, as uploads arrive a Property at a time; keys are as long as the service makes them.
 *
 * PT-3b1 (ADR-0200) adds twenty upload links asked at once of the large organization, each admitted under its lock
 * through Prisma's defaults: no pool size and no transaction limit is set. Each call's time and outcome is printed,
 * a Prisma limit's code included, and recorded, not asserted (`docs/migration-notes.md`, "PT-3b1").
 */
const MEASURE = Boolean(process.env.DATABASE_URL) && process.env.MEASURE_LARGE_ORGANIZATION === "1";

const LARGE = "org_itest_large_0";
const OTHERS = Array.from({ length: 20 }, (_, i) => `org_itest_large_${i + 1}`);
const ORGS = [LARGE, ...OTHERS];
const USER = "usr_itest_large";
const SHA = "b".repeat(64);

// Per live Property: 17 READY and 1 review-REJECTED photo at 900 + 300 + 20 bytes, 1 FAILED at 0, 1 PENDING_UPLOAD
// at its declared 1,000; and its project's newer delivered video at 2,000,000 bytes (the older one is not counted).
const PER_PROPERTY = 18 * 1_220 + 1_000 + 2_000_000;
const EXPECTED = 9_900 * PER_PROPERTY;

const TABLES = [
  "organizations",
  "properties",
  "media_assets",
  "video_projects",
  "generation_jobs",
  "generation_deliverable_versions",
  "generation_deliverable_compositions",
] as const;

const prisma = new PrismaClient();

async function cleanup(): Promise<void> {
  const orgs = Prisma.join(ORGS);
  await prisma.$executeRaw`UPDATE "generation_jobs" j SET "currentDeliverableVersionId" = NULL
    FROM "video_projects" vp WHERE vp."id" = j."videoProjectId" AND vp."organizationId" IN (${orgs})`;
  await prisma.$executeRaw`DELETE FROM "generation_deliverable_compositions" WHERE "id" LIKE 'gdc_itest_large_%'`;
  await prisma.$executeRaw`DELETE FROM "generation_deliverable_versions" WHERE "id" LIKE 'gdv_itest_large_%'`;
  await prisma.$executeRaw`DELETE FROM "generation_jobs" WHERE "id" LIKE 'genjob_itest_large_%'`;
  await prisma.$executeRaw`DELETE FROM "video_projects" WHERE "organizationId" IN (${orgs})`;
  await prisma.$executeRaw`DELETE FROM "media_assets" WHERE "organizationId" IN (${orgs})`;
  // No index of these two is led by `propertyId`: vacuumed, the foreign key checks of the next delete stay cheap.
  for (const table of ["media_assets", "video_projects"]) await prisma.$executeRawUnsafe(`VACUUM "${table}"`);
  await prisma.$executeRaw`DELETE FROM "properties" WHERE "organizationId" IN (${orgs})`;
  await prisma.$executeRaw`DELETE FROM "organizations" WHERE "id" IN (${orgs})`;
}

async function seedPhotos(): Promise<void> {
  const orgs = Prisma.join(ORGS);
  await prisma.$executeRaw`INSERT INTO "organizations" ("id", "name", "slug", "updatedAt")
    SELECT o, o, o, now() FROM unnest(ARRAY[${orgs}]::text[]) o`;
  await prisma.$executeRaw`INSERT INTO "properties" ("id", "organizationId", "name", "propertyType", "status",
      "createdBy", "updatedAt")
    SELECT 'prp_' || o || '_' || g, o, 'p' || g, 'APARTMENT',
           (CASE WHEN g % 100 = 0 THEN 'DELETED' ELSE 'ACTIVE' END)::"PropertyStatus", ${USER}, now()
      FROM unnest(ARRAY[${orgs}]::text[]) o
      CROSS JOIN LATERAL generate_series(1, CASE WHEN o = ${LARGE} THEN 10000 ELSE 1000 END) g
     ORDER BY md5(o || g)`;
  await prisma.$executeRaw`INSERT INTO "media_assets" ("id", "organizationId", "propertyId", "storageKey",
      "originalFilename", "createdBy", "updatedAt", "status", "thumbnailKey", "declaredSizeBytes",
      "originalSizeBytes", "sizeBytes", "thumbnailSizeBytes")
    SELECT k.id, p."organizationId", p."id", k.key || 'original.jpg', 'seed.jpg', ${USER}, now(),
           (CASE WHEN i <= 17 THEN 'READY' WHEN i = 18 THEN 'REJECTED' WHEN i = 19 THEN 'FAILED'
                 ELSE 'PENDING_UPLOAD' END)::"MediaAssetStatus",
           CASE WHEN i <= 18 THEN k.key || 'thumbnail.webp' END, 1000, 900, 300, 20
      FROM "properties" p CROSS JOIN generate_series(1, 20) i
     CROSS JOIN LATERAL (SELECT 'ast_' || p."id" || '_' || i AS id) a
     CROSS JOIN LATERAL (SELECT a.id, 'org/' || p."organizationId" || '/properties/' || p."id" || '/assets/' || a.id
                                || '/' AS key) k
     WHERE p."organizationId" IN (${orgs})
     ORDER BY md5(p."id"), i`;
}

async function seedVideos(): Promise<void> {
  const orgs = Prisma.join(ORGS);
  await prisma.$executeRaw`INSERT INTO "video_projects" ("id", "organizationId", "propertyId", "name",
      "durationSeconds", "aspectRatio", "resolution", "createdBy", "updatedAt")
    SELECT 'vpr_' || p."id", p."organizationId", p."id", 'v', 30, '16:9', '720p', ${USER}, now()
      FROM "properties" p WHERE p."organizationId" IN (${orgs}) ORDER BY md5(p."id")`;
  await prisma.$executeRaw`INSERT INTO "generation_jobs" ("id", "videoProjectId", "requestedByUserId", "qualityTier",
      "targetOutputResolution", "targetAspectRatio", "requestedDurationSeconds", "disclosureMode",
      "requiredVideoUnits", "requiredHighQualityUnits", "state", "createdAt", "updatedAt")
    SELECT 'genjob_itest_large_' || vp."id" || '_' || k, vp."id", ${USER}, 'NORMAL', '720p', '16:9', 30,
           'THROUGHOUT', 1, 0, 'DELIVERABLE_READY', timestamp '2026-11-01' + k * interval '1 day', now()
      FROM "video_projects" vp CROSS JOIN generate_series(1, 2) k
     WHERE vp."organizationId" IN (${orgs}) ORDER BY md5(vp."id" || k)`;
  await prisma.$executeRaw`INSERT INTO "generation_deliverable_versions" ("id", "generationJobId", "ordinal",
      "disclosureMode", "inputFingerprint")
    SELECT 'gdv_itest_large_' || j."id", j."id", 1, 'THROUGHOUT', 'sha256:deliverable-input:v2:' || j."id"
      FROM "generation_jobs" j WHERE j."id" LIKE 'genjob_itest_large_%'`;
  await prisma.$executeRaw`INSERT INTO "generation_deliverable_compositions" ("id", "deliverableVersionId", "status",
      "profileKey", "targetWidthPx", "targetHeightPx", "frameRateNumerator", "frameRateDenominator", "videoCodec",
      "pixelFormat", "fitMode", "transitionMode", "audioMode", "encoderPreset", "crf", "outputStorageKey",
      "outputSha256", "outputSizeBytes", "outputVerifiedAt", "updatedAt")
    SELECT 'gdc_itest_large_' || v."generationJobId", v."id", 'OUTPUT_VERIFIED', 'vtavision-compose:v2', 1280, 720,
           30, 1, 'h264', 'yuv420p', 'cover', 'cut', 'none', 'medium', 18, 'org/x/' || v."id", ${SHA},
           CASE WHEN right(v."generationJobId", 2) = '_2' THEN 2000000 ELSE 1000000 END, now(), now()
      FROM "generation_deliverable_versions" v WHERE v."id" LIKE 'gdv_itest_large_%'`;
  await prisma.$executeRaw`UPDATE "generation_jobs" j SET "currentDeliverableVersionId" = 'gdv_itest_large_' || j."id"
    WHERE j."id" LIKE 'genjob_itest_large_%'`;
}

// One step per hook, each within the configured hook timeout.
beforeAll(async () => {
  if (MEASURE) await cleanup();
});
beforeAll(async () => {
  if (MEASURE) await seedPhotos();
});
beforeAll(async () => {
  if (MEASURE) await seedVideos();
});
beforeAll(async () => {
  // Statistics and the visibility map as autovacuum would leave them on a table this size.
  if (MEASURE) for (const table of TABLES) await prisma.$executeRawUnsafe(`VACUUM (ANALYZE) "${table}"`);
});

afterAll(async () => {
  if (MEASURE) await cleanup();
  await prisma.$disconnect();
});

describe.skipIf(!MEASURE)("the storage usage read on a large organization (measured, PT-3a2)", () => {
  it("reads the figure the seed adds up to, and prints the plan and the time", async () => {
    const plan = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>(
      Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${storageUsageStatement(LARGE)}`,
    );
    console.log(plan.map((row) => row["QUERY PLAN"]).join("\n"));

    const reader = createStorageUsageReader(prisma);
    const times: string[] = [];
    for (let run = 0; run < 10; run += 1) {
      const start = performance.now();
      expect(await reader.usageOf(LARGE)).toBe(EXPECTED);
      times.push((performance.now() - start).toFixed(1));
    }
    console.log(`usageOf(${LARGE}), ten reads through Prisma, ms: ${times.join(", ")}`);
    expect(await reader.usageOf(OTHERS[0]!)).toBe(990 * PER_PROPERTY);
  });
});

describe.skipIf(!MEASURE)("twenty upload links of the large organization admitted at once (measured, PT-3b1)", () => {
  it("prints each call's time and outcome under Prisma's default pool and transaction limits", async () => {
    const assets = createPrismaPropertyRepositories(prisma).assets;
    const cap = createCustomerPlanCatalog().find("standard")?.includedStorageBytes ?? 0;
    const link = async (i: number): Promise<string> => {
      const id = `ast_itest_large_link_${i}`;
      const propertyId = `prp_${LARGE}_${i}`;
      const start = performance.now();
      try {
        const written = await assets.createWithinCap(
          {
            id,
            organizationId: LARGE,
            propertyId,
            storageKey: `org/${LARGE}/properties/${propertyId}/assets/${id}/original.bin`,
            originalFilename: "link.jpg",
            mimeType: null,
            sizeBytes: null,
            declaredSizeBytes: 1_000,
            originalSizeBytes: null,
            thumbnailSizeBytes: null,
            width: null,
            height: null,
            sha256: null,
            perceptualHash: null,
            status: "PENDING_UPLOAD",
            failureReason: null,
            thumbnailKey: null,
            createdBy: USER,
            deletionRequestedAt: null,
            retentionExpiresAt: null,
          },
          cap,
        );
        return `${(performance.now() - start).toFixed(0)} ${written === STORAGE_FULL ? STORAGE_FULL : "WRITTEN"}`;
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        return `${(performance.now() - start).toFixed(0)} ${typeof code === "string" ? code : "ERROR"}`;
      }
    };
    const start = performance.now();
    const outcomes = await Promise.all(Array.from({ length: 20 }, (_, i) => link(i + 1)));
    console.log(`twenty links at once, ms and outcome: ${outcomes.join(", ")}`);
    console.log(`twenty links at once, all settled in ${(performance.now() - start).toFixed(0)} ms`);
  });
});
