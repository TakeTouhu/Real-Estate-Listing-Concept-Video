import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What Phase 4C-3B-2H-3B-6B may and may not have changed.
 *
 * The capability is real: production source may now contain a bounded automatic
 * media-failure recovery policy, a same-route pricing planner, a recovery
 * admission repository and a runner. What must remain impossible is the thing
 * the cap exists to prevent — money being spent without anyone deciding to.
 *
 * Four claims:
 *
 * 1. **Dormancy.** Nothing constructs the runner, schedules it, or calls it.
 * 2. **No paid boundary.** Nothing in this module can reach a provider, an HTTP
 *    client, a paid-submission authorization or a credential.
 * 3. **Scope freeze.** Recovery cannot mutate quota, the reservation,
 *    composition or the deliverable.
 * 4. **No new durable shape.** No migration, no column.
 *
 * Checks are architectural where that is stronger than a filename: what a
 * module *imports* and what symbols it *names* survive a rename, a moved file
 * and a copy-paste into a new location.
 */

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const RECOVERY_DIR = __dirname;
/**
 * The development pipeline's assembly (GS-9b, ADR-0106, ADR-0107): it builds
 * the steps for the test provider, is refused in production, and runs nothing
 * itself.
 */
const DEVELOPMENT_ASSEMBLY = "apps/worker/src/development-pipeline/assembly.ts";
/**
 * The development pipeline command (GS-9c, ADR-0108): one of the two production
 * callers of a step's pass; the production worker's one pass, below, is the
 * other. It runs only when a person or a test starts it, only on the test
 * provider, and never in production.
 */
const DEVELOPMENT_COMMAND = "apps/worker/src/development-pipeline/command.ts";
/**
 * The production worker's one pass (ADR-0245): it runs the passes of the eight provider-neutral steps, never this
 * recovery, which its assembly does not build; it is reached only after a start the check accepts, which none is
 * until a route exists.
 */
const PRODUCTION_PASS = "apps/worker/src/production/pass.ts";
const RECOVERY_REPOSITORY = join(
  REPO_ROOT,
  "packages",
  "database",
  "src",
  "media-recovery-repository.ts",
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
        if (entry.name === "testing" || entry.name === "node_modules") continue;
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
    join(REPO_ROOT, "packages", "shared", "src"),
  ]
    .filter((dir) => existsSync(dir))
    .flatMap(sourceFiles);
}

/** This phase's own production files: the domain module and the SQL repository. */
function recoverySources(): { name: string; text: string }[] {
  return [
    ...sourceFiles(RECOVERY_DIR),
    {
      name: RECOVERY_REPOSITORY.slice(REPO_ROOT.length + 1),
      text: code(readFileSync(RECOVERY_REPOSITORY, "utf8")),
    },
  ];
}

// ---------------------------------------------------------------------------

describe("the capability exists but nothing runs it", () => {
  it("constructs the recovery runner nowhere in production", () => {
    for (const { name, text } of productionSources()) {
      if (name.endsWith("media-recovery/runner.ts")) continue;
      if (name.endsWith("media-recovery/index.ts")) continue;
      if (name.endsWith("packages/domain/src/index.ts")) continue;
      for (const banned of [
        "new AutomaticMediaFailureRecoveryRunner",
        "AutomaticMediaFailureRecoveryRunner(",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("constructs the recovery planner and repository nowhere in production", () => {
    for (const { name, text } of productionSources()) {
      if (name.endsWith("media-recovery/planner.ts")) continue;
      if (name.endsWith("media-recovery/index.ts")) continue;
      if (name.endsWith("packages/domain/src/index.ts")) continue;
      if (name.endsWith("packages/database/src/media-recovery-repository.ts")) continue;
      if (name.endsWith("packages/database/src/index.ts")) continue;
      // The assembly builds both for the failure resolution it builds.
      if (name === DEVELOPMENT_ASSEMBLY) continue;
      for (const banned of [
        "new AutomaticMediaRecoveryPricingPlanner",
        "createAutomaticMediaRecoveryRepository(",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("has the assembly hand the planner and the repository on, and call neither", () => {
    const assembly = productionSources().find(({ name }) => name === DEVELOPMENT_ASSEMBLY);
    expect(assembly).toBeDefined();
    for (const banned of [".plan(", ".admitAutomaticMediaRecovery(", ".findAutomaticMediaRecoveryCandidates("]) {
      expect(`${banned}: ${assembly?.text.includes(banned)}`).toBe(`${banned}: false`);
    }
  });

  it("invokes no recovery entry point anywhere in production", () => {
    for (const { name, text } of productionSources()) {
      // Phase 4C-3B-2H-3B-6C removed this phase's own runner: the durable
      // resolution coordinator is now the single authority that may invoke
      // recovery admission, and it is itself proved dormant by
      // `media-failure-resolution/dormancy.test.ts`. Skipping it here is the
      // same exemption the other runners already carry — what this test bans is
      // a production *caller* of a runner, not a runner's own internals.
      if (name.endsWith("media-failure-resolution/runner.ts")) continue;
      for (const banned of [
        ".runOnce(",
        ".admitAutomaticMediaRecovery(",
        ".findAutomaticMediaRecoveryCandidates(",
      ]) {
        // The scene-delivery and media-validation runners define their own
        // `runOnce`; what is banned here is a production *caller* of any of
        // them, which is the property that keeps all three unscheduled.
        if (name.endsWith("scene-delivery/runner.ts")) continue;
        if (name.endsWith("media-validation-lifecycle/runner.ts")) continue;
        // The pipeline command runs each step's pass and admits no recovery itself.
        if (name === DEVELOPMENT_COMMAND && banned === ".runOnce(") continue;
        if (name === PRODUCTION_PASS && banned === ".runOnce(") continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("has no scheduler, cron, interval, queue consumer or startup hook", () => {
    for (const { name, text } of recoverySources()) {
      for (const banned of [
        "setInterval",
        "setTimeout",
        "setImmediate",
        "cron",
        "schedule(",
        "queueMicrotask",
        "process.on",
        "node:child_process",
        "execFile",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("is reachable from no application entry point", () => {
    // Architectural rather than filename-based: whatever an entry point is
    // called, it must not import this module's identifiers.
    for (const dir of [join(REPO_ROOT, "apps", "web", "src"), join(REPO_ROOT, "apps", "worker", "src")]) {
      if (!existsSync(dir)) continue;
      for (const { name, text } of sourceFiles(dir)) {
        for (const banned of [
          "media-recovery",
          "AutomaticMediaFailureRecoveryRunner",
          "AutomaticMediaRecoveryPricingPlanner",
          "createAutomaticMediaRecoveryRepository",
        ]) {
          const built = ["AutomaticMediaRecoveryPricingPlanner", "createAutomaticMediaRecoveryRepository"];
          if (name === DEVELOPMENT_ASSEMBLY && built.includes(banned)) continue;
          expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------

describe("the paid provider boundary stays closed", () => {
  it("imports no provider, storage or HTTP capability", () => {
    for (const { name, text } of recoverySources()) {
      for (const banned of [
        "@app/video-providers",
        "@app/storage",
        "@app/ai-providers",
        "fetch(",
        "XMLHttpRequest",
        "axios",
        "undici",
        "node:http",
        "node:https",
        "S3Client",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("invokes no paid-submission authorization", () => {
    for (const { name, text } of recoverySources()) {
      for (const banned of [
        "armProviderBoundary",
        "PaidSubmissionAuthorization",
        "withCostAdmission",
        "paid-submission",
        "submit(",
        "VideoGenerationProvider",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("implements no production exchange-rate source", () => {
    // `FxRateSource` is a port. A production *implementation* of it would be
    // the network integration this phase must not add, so no production file
    // outside the port's own declaration may claim to be one.
    for (const { name, text } of productionSources()) {
      if (name.endsWith("media-recovery/ports.ts")) continue;
      for (const banned of ["implements FxRateSource", ": FxRateSource =", "FxRateSource {"]) {
        // The test route's fixed rate, which the assembly hands the launch
        // planner: this one line, once, and no other source.
        if (name === DEVELOPMENT_ASSEMBLY && banned === ": FxRateSource =") {
          expect(text.split(banned)).toHaveLength(2);
          expect(text).toContain("const fx: FxRateSource = { current: () => Promise.resolve(kit.fx) };");
          continue;
        }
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
      "FX_API_KEY",
      "FX_API_URL",
      "FX_RATE_URL",
    ]) {
      expect(`${banned}: ${env.includes(banned)}`).toBe(`${banned}: false`);
    }
    // `WAVESPEED_API_KEY` is deliberately absent from that list: it has been in
    // the environment schema since the provider was specified, long before this
    // phase, and removing it is not this phase's decision. What matters here is
    // that recovery cannot reach it — asserted below.
    expect(env.includes("WAVESPEED_API_KEY")).toBe(true);
  });

  it("names no credential anywhere in the recovery module", () => {
    for (const { name, text } of recoverySources()) {
      for (const banned of [
        "WAVESPEED_API_KEY",
        "FAL_KEY",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "apiKey",
        "Authorization",
        "Bearer",
        "process.env",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });
});

// ---------------------------------------------------------------------------

describe("recovery cannot reach quota, the reservation, composition or the deliverable", () => {
  it("names none of the excluded vocabulary", () => {
    for (const { name, text } of recoverySources()) {
      for (const banned of [
        // Money.
        "generationReservation",
        "GenerationReservation",
        "RESERVED->",
        "CONSUMED",
        "RELEASED",
        "RECONCILIATION_HOLD",
        "quota",
        "Quota",
        "settle",
        "stripe",
        // Composition, the deliverable and everything past SCENES_READY.
        "COMPOSITION_PENDING",
        "COMPOSING",
        "DELIVERABLE_VALIDATING",
        "DELIVERABLE_READY",
        "SCENES_READY",
        "ffmpeg",
        "upscale",
        // Customer regeneration.
        "userRegenerationOrdinal",
        "usedUserRegenerationCount",
        "admitUserRegeneration",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("writes no row of its own and mutates no customer-facing aggregate", () => {
    const repo = code(readFileSync(RECOVERY_REPOSITORY, "utf8"));
    // Every row this phase creates is created by the shared admission helper.
    for (const banned of [
      "sceneGeneration.create",
      "sceneGeneration.update",
      "sceneGenerationRequest.create",
      "sceneGenerationRequest.update",
      "generationScene.update",
      "generationJob.update",
      "generationReservation.update",
      "generationPricingSnapshot.create",
      "managedOutputMediaValidation.update",
      "INSERT INTO",
      'UPDATE "',
      "DELETE FROM",
    ]) {
      expect(`${banned}: ${repo.includes(banned)}`).toBe(`${banned}: false`);
    }
    expect(repo.includes("admitAttemptWithin")).toBe(true);
  });

  it("takes the declared five-row lock chain, Job first and validation last", () => {
    const repo = code(readFileSync(RECOVERY_REPOSITORY, "utf8"));
    expect(repo.includes("FOR UPDATE OF j, s, r, a")).toBe(true);
    expect(repo.includes("lockSourceValidation")).toBe(true);
    const chainLock = repo.indexOf("lockRecoveryChainForTenant(");
    const validationLock = repo.indexOf("await lockSourceValidation(");
    const authorityRead = repo.indexOf("readRecoveryContext(");
    expect(chainLock).toBeGreaterThan(-1);
    expect(validationLock).toBeGreaterThan(chainLock);
    expect(authorityRead).toBeGreaterThan(validationLock);
  });

  it("keeps the domain free of storage and database imports", () => {
    for (const { name, text } of sourceFiles(RECOVERY_DIR)) {
      for (const banned of ["@app/database", "@prisma/client", "$transaction", "$queryRaw"]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("offers no boundary method that takes a callback", () => {
    const ports = code(readFileSync(join(RECOVERY_DIR, "ports.ts"), "utf8"));
    for (const banned of ["=> Promise<", "callback", "withPlan", "runInTransaction"]) {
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
    // Migration 12 belongs to Phase 4C-3B-2H-3B-5. This phase needed no schema
    // change: the existence of the newer SYSTEM_RECOVERY attempt is itself the
    // durable idempotency marker.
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
    // "6b" here means Phase 4C-3B-2H-3B-6B. The top-level Phase 6B's subscription
    // migration shares the substring and is the one authorized exception.
    expect(
      dirs.filter(
        (dir) => (dir.includes("6b") && dir !== "00000000000018_phase6b_organization_subscriptions") || dir.includes("recovery"),
      ),
    ).toEqual([]);
  });

  it("adds no recovery bookkeeping column to the schema", () => {
    const schema = readFileSync(
      join(REPO_ROOT, "packages", "database", "prisma", "schema.prisma"),
      "utf8",
    );
    for (const banned of [
      "recoveryHandledAt",
      "recoverySourceValidationId",
      "mediaRecoveryStatus",
      "recoveryCounter",
      "retryCount",
      "automaticRecoveryCount",
    ]) {
      expect(`${banned}: ${schema.includes(banned)}`).toBe(`${banned}: false`);
    }
    // The facts recovery actually relies on were already there.
    for (const required of ["attemptKind", "attemptOrdinal", "GenerationAttemptKind"]) {
      expect(`${required}: ${schema.includes(required)}`).toBe(`${required}: true`);
    }
  });
});
