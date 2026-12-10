import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What Phase 4C-3B-2H-3B-6A may and may not have changed.
 *
 * The capability is new and real: production source may now contain an atomic
 * validated-delivery transaction and a runner that drives it. What must remain
 * impossible is everything the phase deliberately excluded — so these
 * assertions are the cheap, structural half of that promise, and the database
 * suite is the expensive half.
 *
 * Three claims:
 *
 * 1. **Dormancy, as far as the checks hold it.** The checks read the non-test
 *    sources `productionSources()` lists: `apps/web/src`, `apps/worker/src`
 *    and the database, video-provider, storage and domain packages, and the
 *    environment schema (`packages/shared/src/env.ts`). They do not read
 *    `apps/ops/src`, the rest of `packages/shared` or any other package. In
 *    what they read, outside their own files and the package indexes, only
 *    the two worker assemblies (`DEVELOPMENT_ASSEMBLY` and
 *    `PRODUCTION_ASSEMBLY` below) may construct the runner or its repository,
 *    and they build both by name. Outside this runner's file and the media
 *    validation runner's, only the development pipeline command, on the test
 *    provider only, and the production worker's one pass (ADR-0245) may call
 *    a step's `runOnce`, and no file they read may call the delivery
 *    transaction or its discovery; no production start reaches the pass until
 *    a route exists (ADR-0237). Neither the module nor its repository has a
 *    scheduler of its own. A `VALID` verdict does not automatically deliver
 *    in production yet; turning that on is a separate reviewed decision. The
 *    test titles below are older than the assemblies and the pass; each test
 *    admits this much.
 * 2. **Scope freeze.** Delivery cannot reach recovery, provider submission,
 *    composition, the deliverable, quota, the reservation or money. The only
 *    Job state it names is `SCENES_READY`.
 * 3. **No new durable shape.** No migration, no column, no second delivery
 *    status, no second pointer table, no duplicated media fact.
 */

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
/**
 * The development pipeline's assembly (GS-9b, ADR-0107): it builds the steps
 * for the test provider, is refused in production, and runs nothing itself.
 */
const DEVELOPMENT_ASSEMBLY = "apps/worker/src/development-pipeline/assembly.ts";
/**
 * The development pipeline command (GS-9c, ADR-0108): one of the two production
 * callers of a step's pass; the production worker's one pass, below, is the
 * other. It runs only when a person or a test starts it, only on the test
 * provider, and never in production.
 */
const DEVELOPMENT_COMMAND = "apps/worker/src/development-pipeline/command.ts";
/** The production worker's assembly (ADR-0239): it builds these by name, and runs nothing. */
const PRODUCTION_ASSEMBLY = "apps/worker/src/production/assembly.ts";
/**
 * The production worker's one pass (ADR-0245): it runs this runner's pass and calls no transaction itself. It is
 * reached only after a start the check accepts, which none is until a route exists.
 */
const PRODUCTION_PASS = "apps/worker/src/production/pass.ts";
const PRODUCTION_BUILDS = [
  "new ValidatedSceneDeliveryRunner",
  "ValidatedSceneDeliveryRunner(",
  "createValidatedSceneDeliveryRepository(",
];
const DELIVERY_DIR = __dirname;
const DELIVERY_REPOSITORY = join(
  REPO_ROOT,
  "packages",
  "database",
  "src",
  "validated-scene-delivery-repository.ts",
);

/** Comments stripped, so prose naming a symbol is not mistaken for using it. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

function sourceFiles(dir: string): { name: string; text: string }[] {
  const found: { name: string; text: string }[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "testing") continue;
        walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        if (entry.name.includes(".test.")) continue;
        found.push({
          name: full.slice(REPO_ROOT.length + 1),
          text: code(readFileSync(full, "utf8")),
        });
      }
    }
  };
  walk(dir);
  return found;
}

function productionSources(): { name: string; text: string }[] {
  return [
    join(REPO_ROOT, "apps", "web", "src"),
    join(REPO_ROOT, "apps", "worker", "src"),
    join(REPO_ROOT, "packages", "database", "src"),
    join(REPO_ROOT, "packages", "video-providers", "src"),
    join(REPO_ROOT, "packages", "storage", "src"),
    join(REPO_ROOT, "packages", "domain", "src"),
  ]
    .filter((dir) => existsSync(dir))
    .flatMap(sourceFiles);
}

/** This phase's own production files: the domain module and the SQL repository. */
function deliverySources(): { name: string; text: string }[] {
  return [
    ...sourceFiles(DELIVERY_DIR),
    {
      name: DELIVERY_REPOSITORY.slice(REPO_ROOT.length + 1),
      text: code(readFileSync(DELIVERY_REPOSITORY, "utf8")),
    },
  ];
}

const repositoryCode = (): string => code(readFileSync(DELIVERY_REPOSITORY, "utf8"));

// ---------------------------------------------------------------------------

describe("the capability exists but nothing runs it", () => {
  it("constructs the delivery runner nowhere in production", () => {
    for (const { name, text } of productionSources()) {
      if (name.endsWith("scene-delivery/runner.ts")) continue;
      if (name.endsWith("scene-delivery/index.ts")) continue;
      if (name.endsWith("packages/domain/src/index.ts")) continue;
      if (name === DEVELOPMENT_ASSEMBLY) continue;
      for (const banned of [
        "new ValidatedSceneDeliveryRunner",
        "ValidatedSceneDeliveryRunner(",
      ]) {
        if (name === PRODUCTION_ASSEMBLY && PRODUCTION_BUILDS.includes(banned)) continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("constructs the delivery repository nowhere in production", () => {
    for (const { name, text } of productionSources()) {
      if (name.endsWith("packages/database/src/validated-scene-delivery-repository.ts")) continue;
      if (name.endsWith("packages/database/src/index.ts")) continue;
      if (name === DEVELOPMENT_ASSEMBLY) continue;
      const banned = "createValidatedSceneDeliveryRepository(";
      if (name === PRODUCTION_ASSEMBLY && PRODUCTION_BUILDS.includes(banned)) continue;
      expect(`${name}: ${text.includes(banned)}`).toBe(`${name}: false`);
    }
  });

  it("calls runOnce nowhere in production", () => {
    for (const { name, text } of productionSources()) {
      if (name.endsWith("scene-delivery/runner.ts")) continue;
      if (name.endsWith("media-validation-lifecycle/runner.ts")) continue;
      for (const banned of [".runOnce(", ".deliverValidatedScene(", ".findValidatedDeliveryCandidates("]) {
        // The pipeline command and the production pass run each step's pass and call no transaction themselves.
        if (name === DEVELOPMENT_COMMAND && banned === ".runOnce(") continue;
        if (name === PRODUCTION_PASS && banned === ".runOnce(") continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("has no scheduler, cron, interval, subprocess, network or credential read", () => {
    for (const { name, text } of deliverySources()) {
      for (const banned of [
        "setInterval",
        "setTimeout",
        "cron",
        "schedule(",
        "node:child_process",
        "execFile",
        "fetch(",
        "S3Client",
        "process.env",
        "FAL_KEY",
        "WAVESPEED_API_KEY",
        "AWS_ACCESS_KEY_ID",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("introduces no credential into the environment schema", () => {
    const env = code(readFileSync(join(REPO_ROOT, "packages", "shared", "src", "env.ts"), "utf8"));
    for (const banned of [
      "FAL_KEY",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "S3_BUCKET",
      "FFPROBE_PATH",
    ]) {
      expect(`${banned}: ${env.includes(banned)}`).toBe(`${banned}: false`);
    }
  });
});

// ---------------------------------------------------------------------------

describe("delivery cannot reach recovery, composition, the deliverable or money", () => {
  it("names none of the excluded vocabulary", () => {
    for (const { name, text } of deliverySources()) {
      for (const banned of [
        // Recovery and provider work: a different failure and cost domain.
        "SYSTEM_RECOVERY",
        "INVALID_MEDIA",
        "INTEGRITY_MISMATCH",
        "RETRYABLE",
        "providerPredictionId",
        "submissionCertainty",
        "pricingContractKey",
        // Composition, the deliverable and everything past SCENES_READY.
        "COMPOSITION_PENDING",
        "COMPOSING",
        "DELIVERABLE_VALIDATING",
        "DELIVERABLE_READY",
        "GenerationDeliverable",
        "ffmpeg",
        "upscale",
        // Money. Quota CONSUME belongs to Transaction G, RELEASE to recovery,
        // and settlement to neither.
        "reservation",
        "Reservation",
        "quota",
        "Quota",
        "CONSUME",
        "RELEASE",
        "settle",
        "entitlement",
        "stripe",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("names SCENES_READY as the only Job state it advances to", () => {
    const repo = repositoryCode();
    expect(repo.includes("SCENES_READY")).toBe(true);
    for (const beyond of [
      "COMPOSITION_PENDING",
      "COMPOSING",
      "DELIVERABLE_VALIDATING",
      "DELIVERABLE_READY",
      "FAILED_TERMINAL",
      "CANCELLED",
    ]) {
      expect(`${beyond}: ${repo.includes(beyond)}`).toBe(`${beyond}: false`);
    }
  });

  it("creates no row of any kind and writes no attempt", () => {
    const repo = repositoryCode();
    // Every write is an `updateMany` compare-and-set. The only row this
    // transaction creates is the transition event, and that goes through the
    // single existing event writer rather than a second one here.
    for (const banned of [
      "sceneGeneration.create",
      "sceneGeneration.update",
      "sceneGenerationRequest.create",
      "generationScene.create",
      "generationJob.create",
      "generationTransitionEvent.create",
      "managedOutputMediaValidation.update",
      "managedOutputMediaValidation.create",
      "INSERT INTO",
      // A raw update of a quoted table. `FOR UPDATE OF` is the lock clause and
      // is not followed by a quoted identifier, so it does not match.
      'UPDATE "',
      "DELETE FROM",
    ]) {
      expect(`${banned}: ${repo.includes(banned)}`).toBe(`${banned}: false`);
    }
    expect(repo.includes("appendGenerationEvent")).toBe(true);
  });

  it("re-reads authority under its own locks instead of trusting the listing", () => {
    const repo = repositoryCode();
    // The Job is locked first, and the readiness decision happens under it.
    expect(repo.includes("FOR UPDATE OF j, s, r, a")).toBe(true);
    // Latest-attempt authority is the durable ordinal, never a timestamp.
    expect(repo.includes("attemptOrdinal")).toBe(true);
    expect(repo.includes("maxAttemptOrdinal")).toBe(true);
    for (const banned of ['ORDER BY a."createdAt"', 'a."createdAt" DESC', 'MAX(sib."createdAt")']) {
      expect(`${banned}: ${repo.includes(banned)}`).toBe(`${banned}: false`);
    }
  });

  it("keeps the domain free of storage and database imports", () => {
    for (const { name, text } of sourceFiles(DELIVERY_DIR)) {
      for (const banned of ["@app/storage", "@app/database", "@prisma/client", "$transaction"]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("offers no boundary method that takes a callback", () => {
    // Structural: nothing external can be smuggled into Transaction F if no
    // port method accepts something to run inside it.
    const ports = code(readFileSync(join(DELIVERY_DIR, "ports.ts"), "utf8"));
    for (const banned of ["=> Promise<", "callback", "withDelivery", "runInTransaction"]) {
      expect(`${banned}: ${ports.includes(banned)}`).toBe(`${banned}: false`);
    }
  });
});

// ---------------------------------------------------------------------------

describe("no new durable shape", () => {
  it("adds no migration", () => {
    const migrations = join(REPO_ROOT, "packages", "database", "prisma", "migrations");
    const dirs = readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    // Pinned to the newest migration, so an unreviewed one still trips this.
    // Migration 12 belongs to Phase 4C-3B-2H-3B-5; this phase needed no schema
    // change, because `deliveredAt`, `currentDeliveredRequestId` and
    // `stateVersion` already existed.
    // Updated by Phase 4C-3B-2H-3B-6C, which is authorized to add migration 13
    // for the durable media-failure resolution work table, and again by Phase 5A
    // for migration 14 -- the deliverable composition plan -- and again by Phase
    // 5B for migration 15, the durable composition execution work table. The pin
    // moving is the tripwire working: an unreviewed migration still trips every
    // one of these.
    // Advanced again by Phase 6A, which is authorized to add migration 17 for
    // the Unit entitlement ledger.
    // And by Phase 6B, which is authorized to add migration 18 for the
    // organization subscription, and by Phase 6C, which is authorized to add
    // migration 19 for the role templates. And by Phase 6D, which is authorized
    // to add migration 20 for individual permission grants, by Phase 6F, which
    // is authorized to add migration 21 for groups, by Phase 6G, which is
    // authorized to add migration 22 for group permissions, and by Phase 6H,
    // which is authorized to add migration 23 for Property assignment. And by
    // the near-duplicate rule removal (ADR-0063), which is authorized to add
    // migration 24 to drop the duplicate-approval index, by MFA-1
    // (ADR-0065), which is authorized to add migration 25 for MFA, and by
    // MFA-4, which is authorized to add migration 26 for the organization's
    // MFA requirement, by UP-2 (ADR-0067), which is authorized to add
    // migration 27 for Unit purchases, by UP-5 (ADR-0070), which is
    // authorized to add migration 28 for cancelling one, by DS-3 (ADR-0073),
    // which is authorized to add migration 29 to freeze the disclosure mode,
    // by DS-4 (ADR-0074), which is authorized to add migration 30 for the
    // Clean Master record, by DS-5b-2a (ADR-0077), which is authorized to
    // add migration 31 for two Clean Master block codes, by GS-4b
    // (ADR-0087), which is authorized to add migration 32 for the start key,
    // by AT-3a (ADR-0128), which is authorized to add migration 33 for email
    // verification links, and by AT-6a (ADR-0135), which is authorized to add
    // migration 34 for one pending invitation per address, and by RD-7b
    // (ADR-0169), which is authorized to add migration 35 for abuse-limit counters,
    // and by PT-2a (ADR-0195), which is authorized to add migration 36 for the
    // sizes a photo keeps, and by PT-3a2 (ADR-0199), which is authorized to add
    // migration 37 for the storage usage read's index, and by PT-9d1 (ADR-0208),
    // which is authorized to add migration 38 for the Enterprise agreed amount,
    // and by PT-16a (ADR-0243), which is authorized to add migration 39 for
    // the work-defects table.
    expect(dirs.at(-1)).toBe("00000000000039_work_defects");
    // "6a" here means Phase 4C-3B-2H-3B-6A. The top-level Phase 6A's ledger
    // migration shares the substring and is the one authorized exception.
    expect(
      dirs.filter(
        (dir) =>
          (dir.includes("6a") && dir !== "00000000000017_phase6a_unit_entitlement_ledger") ||
          dir.includes("delivery"),
      ),
    ).toEqual([]);
  });

  it("adds no delivery column, status or second pointer to the schema", () => {
    const schema = readFileSync(
      join(REPO_ROOT, "packages", "database", "prisma", "schema.prisma"),
      "utf8",
    );
    for (const banned of [
      "deliveryAppliedAt",
      "processedAt",
      "deliveredVersion",
      "DeliveryStatus",
      "SceneDeliveryStatus",
      "model SceneDelivery",
      "deliveredRequestHistory",
      "mediaDurationMs",
      "deliveredSha256",
    ]) {
      expect(`${banned}: ${schema.includes(banned)}`).toBe(`${banned}: false`);
    }
    // The fields delivery actually uses were already there.
    for (const required of ["deliveredAt", "currentDeliveredRequestId", "stateVersion"]) {
      expect(`${required}: ${schema.includes(required)}`).toBe(`${required}: true`);
    }
  });

  it("keeps the request and scene state vocabularies closed", () => {
    const schema = readFileSync(
      join(REPO_ROOT, "packages", "database", "prisma", "schema.prisma"),
      "utf8",
    );
    for (const invented of [
      "DELIVERING",
      "DELIVERY_PENDING",
      "MEDIA_VALIDATED",
      "READY_PENDING",
      "SCENES_DELIVERED",
    ]) {
      expect(`${invented}: ${schema.includes(invented)}`).toBe(`${invented}: false`);
    }
  });
});
